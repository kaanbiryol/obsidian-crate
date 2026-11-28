import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, readlink, realpath, rename, unlink } from 'node:fs/promises';
import { uptime as osUptime } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

/** The owner of a data directory lock (`server.lock`).
 * @typedef {{ pid: number, startedAt: string }} ServerLock */

// Every command owns the complete data directory. Never run two workerd
// processes against the same SQLite files, including administrative commands.
/** A lock is left over from an earlier boot only when it predates this boot and its
 * process is gone. Both are required: a clock corrected after boot can make a live
 * server's lock look old, and a reused process ID keeps a stale one. Every
 * process from before a restart has exited, so no workerd can still use the data.
 * @param {string} text
 * @param {{ now?: number, uptime?: number, isRunning?: (pid: number) => boolean }} [options] */
export function isLockFromEarlierBoot(text, { now = Date.now(), uptime = osUptime(), isRunning = pidIsRunning } = {}) {
	/** @type {ServerLock} */
	let lock;
	try { lock = JSON.parse(text); } catch { return false; }
	const startedAt = Date.parse(lock?.startedAt);
	return Number.isSafeInteger(lock?.pid) && Number.isFinite(startedAt)
		&& startedAt < now - uptime * 1000 && !isRunning(lock.pid);
}

/** @param {number} pid */
function pidIsRunning(pid) {
	try { process.kill(pid, 0); return true; }
	catch (error) { return error.code !== 'ESRCH'; }
}

/** Every running process, or null where processes cannot be listed.
 * @returns {Promise<{ pid: number, ppid: number, name: string }[] | null>} */
async function listProcesses() {
	/** @type {{ pid: number, ppid: number, name: string }[]} */
	let processes;
	try {
		if (process.platform === 'linux') {
			processes = [];
			for (const entry of await readdir('/proc')) {
				if (!/^\d+$/.test(entry)) continue;
				// `pid (comm) state ppid ...`; comm may contain spaces and parentheses.
				const stat = await readFile(`/proc/${entry}/stat`, 'utf8').catch(() => null);
				const match = stat && /^(\d+) \((.*)\) \S+ (\d+)/s.exec(stat);
				if (match) processes.push({ pid: Number(match[1]), name: match[2], ppid: Number(match[3]) });
			}
		} else if (process.platform === 'darwin') {
			const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid=,comm=']);
			processes = stdout.split('\n').flatMap(line => {
				const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
				return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), name: basename(match[3].trim()) }] : [];
			});
		} else return null;
	} catch { return null; }
	return processes;
}

/** Whether a process has files open under `directory`, or null when that cannot be read.
 * @param {number} pid @param {string} directory @returns {Promise<boolean | null>} */
async function processUsesDirectory(pid, directory) {
	const inside = (/** @type {string} */ path) => path === directory || path.startsWith(`${directory}/`);
	try {
		if (process.platform === 'linux') {
			const fds = await readdir(`/proc/${pid}/fd`);
			const paths = await Promise.all(fds.map(fd => readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')));
			return paths.some(inside);
		}
		if (process.platform === 'darwin') {
			// lsof exits 1 when it lists nothing for a running process.
			/** @type {string} */
			const stdout = await promisify(execFile)('lsof', ['-w', '-Fn', '-p', String(pid)]).then(result => result.stdout, error => {
				if (error.code === 1 && typeof error.stdout === 'string') return error.stdout;
				throw error;
			});
			return stdout.split('\n').some(line => line.startsWith('n') && inside(line.slice(1)));
		}
	} catch { /* Unreadable: the caller assumes it may use the directory. */ }
	return null;
}

/** Running workerd processes that lost their parent, or null where processes cannot be
 * listed. A force-quit server leaves its workerd running on the same files, adopted by
 * init or a subreaper. Workerd whose parent is a live Node process belongs to another
 * server or tool that still runs, never to the dead lock holder. With `dataDir`, only
 * workerd with files open in its storage counts, so another server's leftover runtime
 * never blocks this one; one whose files cannot be read still counts.
 * @param {string} [dataDir] @returns {Promise<number[] | null>} */
async function otherWorkerdProcesses(dataDir) {
	const processes = await listProcesses();
	if (!processes) return null;
	const names = new Map(processes.map(entry => [entry.pid, entry.name]));
	const orphans = processes.filter(entry => entry.name === 'workerd' && names.get(entry.ppid) !== 'node').map(entry => entry.pid);
	if (dataDir === undefined || !orphans.length) return orphans;
	const storage = join(await realpath(dataDir).catch(() => resolve(dataDir)), 'resources');
	const uses = await Promise.all(orphans.map(pid => processUsesDirectory(pid, storage)));
	return orphans.filter((_, index) => uses[index] !== false);
}

/** The workerd processes a server started on its data directory (`workerd.json`), so a
 * start after a force-quit can stop the ones it left running there.
 * @typedef {{ serverPid: number, workerd: number[] }} WorkerdRecord */
export const WORKERD_RECORD = 'workerd.json';

/** Records this process's workerd children. Miniflare starts a new one on each restart.
 * @param {string} dataDir */
export async function recordWorkerd(dataDir) {
	const processes = await listProcesses();
	if (!processes) return;
	const workerd = processes.filter(entry => entry.name === 'workerd' && entry.ppid === process.pid).map(entry => entry.pid);
	await writePrivateJson(join(dataDir, WORKERD_RECORD), { serverPid: process.pid, workerd });
}

/** @param {string} dataDir @returns {Promise<WorkerdRecord | null>} */
async function readWorkerdRecord(dataDir) {
	try {
		const record = JSON.parse(await readFile(join(dataDir, WORKERD_RECORD), 'utf8'));
		return Number.isSafeInteger(record?.serverPid) && Array.isArray(record.workerd) ? record : null;
	} catch { return null; }
}

/** Asks processes to stop, then kills those that keep running.
 * @param {number[]} pids @returns {Promise<boolean>} True once all have exited. */
async function stopProcesses(pids) {
	/** @param {NodeJS.Signals} signal */
	const send = signal => { for (const pid of pids) { try { process.kill(pid, signal); } catch { /* already gone */ } } };
	/** @param {number} ms */
	const exited = async ms => {
		for (const deadline = Date.now() + ms; pids.some(pidIsRunning);) {
			if (Date.now() > deadline) return false;
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		return true;
	};
	send('SIGTERM');
	if (await exited(10_000)) return true;
	send('SIGKILL');
	return exited(5_000);
}

/** Without a reboot, a lock is stale once its process is gone and no workerd it may
 * have started is still running. Workerd the dead server recorded as its own is
 * stopped first. Throws while any other may still use the data.
 * @param {string} text
 * @param {{ isRunning?: (pid: number) => boolean, listWorkerd?: () => Promise<number[] | null>,
 * 	record?: WorkerdRecord | null, stop?: (pids: number[]) => Promise<boolean> }} [options] */
export async function isAbandonedLock(text, { isRunning = pidIsRunning, listWorkerd = otherWorkerdProcesses, record = null, stop = stopProcesses } = {}) {
	/** @type {ServerLock} */
	let lock;
	try { lock = JSON.parse(text); } catch { return false; }
	if (!Number.isSafeInteger(lock?.pid) || isRunning(lock.pid)) return false;
	let workerd = await listWorkerd();
	if (workerd === null) return false;
	// Only workerd that lost its parent and that the dead lock holder recorded is stopped.
	const owned = record?.serverPid === lock.pid ? workerd.filter(pid => record.workerd.includes(pid)) : [];
	if (owned.length) {
		if (!await stop(owned)) throw new Error(`Data directory is locked by a Crate server that was force-quit, and its workerd did not stop (PID ${owned.join(', ')}). Stop it with: kill -9 ${owned.join(' ')}. Then start Crate again.`);
		console.warn(`Stopped workerd left running by a force-quit Crate server (PID ${owned.join(', ')}).`);
		workerd = workerd.filter(pid => !owned.includes(pid));
	}
	if (workerd.length) {
		throw new Error(`Data directory is locked by a Crate server that was force-quit, and workerd it may have started is still running without it (PID ${workerd.join(', ')}). Stop it with: kill ${workerd.join(' ')}. Then start Crate again.`);
	}
	return true;
}

/** @param {string} dataDir @param {Parameters<typeof isAbandonedLock>[1]} [options]
 * @returns {Promise<() => Promise<void>>} Releases the lock. */
export async function lockLocalData(dataDir, options) {
	await mkdir(dataDir, { recursive: true, mode: 0o700 });
	const path = join(dataDir, 'server.lock');
	const locked = () => new Error(`Data directory is locked. Stop its Crate server first. After a crash, verify no Crate/workerd process uses this directory before removing ${path}.`);
	/** @type {import('node:fs/promises').FileHandle | undefined} */
	let handle;
	for (let attempt = 0; !handle; attempt++) {
		try { handle = await open(path, 'wx', 0o600); }
		catch (error) {
			if (error.code !== 'EEXIST') throw error;
			const previous = await readFile(path, 'utf8').catch(() => '');
			if (attempt === 0 && (isLockFromEarlierBoot(previous) || await isAbandonedLock(previous, { record: await readWorkerdRecord(dataDir), listWorkerd: () => otherWorkerdProcesses(dataDir), ...options }))) {
				if (!await removeStaleLock(path, previous)) throw locked();
				continue;
			}
			throw locked();
		}
	}
	const lock = `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`;
	await handle.writeFile(lock);
	await handle.close();
	// Another start may have taken the lock over after a crash; only our own is removed.
	return async () => { if (await readFile(path, 'utf8').catch(() => null) === lock) await unlink(path); };
}

/** Removes the stale lock that was checked, not one another start wrote after removing it first.
 * Moving it aside is atomic, so only one start can take each lock file.
 * @param {string} path @param {string} previous @returns {Promise<boolean>} False when another start owns the lock. */
async function removeStaleLock(path, previous) {
	const claimed = `${path}.stale-${randomUUID()}`;
	try { await rename(path, claimed); }
	catch (error) { if (error.code === 'ENOENT') return true; throw error; }
	try {
		if (await readFile(claimed, 'utf8') === previous) return true;
		await link(claimed, path).catch(() => {});
		return false;
	} finally { await unlink(claimed).catch(() => {}); }
}

/** Writes JSON readable only by the owner, replacing the file atomically.
 * @param {string} path @param {unknown} value */
export async function writePrivateJson(path, value) {
	const temporary = `${path}.tmp`;
	const file = await open(temporary, 'w', 0o600);
	try { await file.writeFile(`${JSON.stringify(value, null, 2)}\n`); await file.sync(); }
	finally { await file.close(); }
	await rename(temporary, path);
}
