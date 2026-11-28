import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { chmod, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { readLastBackup } from './local-server-backup.mjs';
import { startBackups } from './local-server-backup-schedule.mjs';
import { createAlerts } from './local-server-alerts.mjs';
import { createHostStatus } from './local-server-host-status.mjs';
import { installKind } from './local-server-install.mjs';
import { listLocalDevices, revokeLocalDevice } from './local-server-devices.mjs';
import { readSmallJson, sendJson } from './local-server-http.mjs';

// sun_path holds 104 bytes on macOS (108 on Linux), including the terminating NUL.
const socketPathLimit = 103;

/** Administration stays on a private local socket and additionally requires a
 * random secret stored in the owner's private data directory. Never proxied.
 * @param {object} options
 * @param {string} options.dataDir
 * @param {Pick<import('./local-server-pairing.mjs').LocalPairing, 'issue'>} options.pairing
 * @param {string} options.origin
 * @param {import('./local-server-runtime.mjs').LocalRuntime} options.runtime */
export async function startLocalControl({ dataDir, pairing, origin, runtime }) {
	const file = join(dataDir, 'control.json');
	const id = randomBytes(16).toString('hex');
	// Scheduled temp cleanup can delete a long-running server's socket, so prefer the
	// data directory and use the temp directory only when that path is too long.
	const inData = join(dataDir, 'control.sock');
	const socket = process.platform === 'win32' ? `\\\\.\\pipe\\crate-${id}`
		: Buffer.byteLength(inData) <= socketPathLimit ? inData : join(tmpdir(), `crate-${id}.sock`);
	// The caller holds the data directory lock, so a socket already there was left by a crash.
	if (socket === inData) await unlink(socket).catch(error => { if (error.code !== 'ENOENT') throw error; });
	const secret = randomBytes(32).toString('hex');
	const alerts = createAlerts({ dataDir, send: kind => runtime.alert(kind) });
	/** @type {ReturnType<typeof createHostStatus>} */
	let host;
	const backups = startBackups({ dataDir, runtime, onChange: automaticFailure => {
		void host.refresh();
		if (automaticFailure) void alerts.notify('backup-failed');
	} });
	host = createHostStatus({ runtime, dataDir, install: installKind(), public: origin.startsWith('https://'),
		autoBackup: () => backups.status(), onDisk: bytes => alerts.disk(bytes) });
	void host.refresh();
	// Hourly, so devices see current disk space and a low disk raises its alert.
	const heartbeat = setInterval(() => { void host.refresh(); }, 60 * 60_000);
	heartbeat.unref();
	/** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
	const withRuntime = async task => {
		const release = await runtime.request();
		if (!release) throw new Error('Crate is finishing a backup. Try again shortly.');
		try { return await task(); } finally { release(); }
	};
	const server = createServer(async (request, response) => {
		if (request.headers.authorization !== `Bearer ${secret}`) { sendJson(response, 403, { error: 'Not authorized' }); return; }
		if (request.method === 'GET' && request.url === '/devices') {
			try { sendJson(response, 200, { devices: await withRuntime(() => listLocalDevices(runtime.db)) }); }
			catch { sendJson(response, 500, { error: 'Could not list devices.' }); }
			return;
		}
		if (request.method === 'GET' && request.url === '/status') {
			sendJson(response, 200, { origin, uptimeSeconds: Math.round(process.uptime()), crashes: runtime.crashes,
				lastBackup: await readLastBackup(dataDir), autoBackup: await backups.status() });
			return;
		}
		if (request.method === 'POST' && request.url === '/revoke') {
			try {
				const { id } = await readSmallJson(request);
				sendJson(response, 200, { revoked: await withRuntime(() => revokeLocalDevice(runtime, id)) });
			} catch (error) { sendJson(response, 400, { error: error.message }); }
			return;
		}
		if (request.method === 'POST' && request.url === '/backup') {
			try {
				const { output } = await readSmallJson(request, 8192);
				if (typeof output !== 'string' || !isAbsolute(output)) throw new Error('Provide an absolute backup path.');
				sendJson(response, 200, await backups.run(output));
			} catch (error) { sendJson(response, error.code === 'EBUSY' ? 409 : 400, { error: error.message }); }
			return;
		}
		if (request.method === 'POST' && request.url === '/auto-backup') {
			void backups.check();
			sendJson(response, 200, { checking: true });
			return;
		}
		if (request.method !== 'POST' || request.url !== '/pair') { sendJson(response, 404, { error: 'Not found' }); return; }
		try {
			const { name } = await readSmallJson(request);
			sendJson(response, 200, { ...pairing.issue(name), origin });
		} catch { sendJson(response, 400, { error: 'Could not create a pairing code. Check the device name or wait for pending codes to expire.' }); }
	});
	server.requestTimeout = 5000;
	await /** @type {Promise<void>} */ (new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); }));
	try {
		if (process.platform !== 'win32') await chmod(socket, 0o600);
		await writeFile(file, JSON.stringify({ socket, secret }), { mode: 0o600 });
		await chmod(file, 0o600);
	} catch (error) { server.close(); clearInterval(heartbeat); await alerts.close(); await backups.close(); throw error; }
	return {
		/** The public address became reachable, or stopped being reachable. @param {boolean} ready */
		onReadiness(ready) {
			void host.refresh({ publicAccess: ready ? 'ready' : 'waiting' });
			alerts.publicAccess(ready);
		},
		async close() {
			clearInterval(heartbeat);
			await alerts.close();
			// A running backup holds the runtime paused; it finishes before storage closes.
			await backups.close();
			await host.settled();
			server.closeAllConnections();
			await new Promise(resolve => server.close(resolve));
			await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
		},
	};
}

/** The running server's control socket and secret (`control.json`).
 * @typedef {{ socket: string, secret: string }} LocalControlFile */

/** Sends one request to the running server's private control socket. Rejects with
 * code ENOENT when no server is running for this data directory.
 * @param {string} dataDir @param {string} method @param {string} path @param {unknown} [body]
 * @param {number} [timeout] Milliseconds to wait for the server.
 * @returns {Promise<any>} The parsed JSON response. */
export async function requestLocalControl(dataDir, method, path, body, timeout = 5000) {
	/** @type {LocalControlFile} */
	const { socket, secret } = JSON.parse(await readFile(join(dataDir, 'control.json'), 'utf8'));
	return new Promise((resolve, reject) => {
		const request = httpRequest({ socketPath: socket, path, method,
			headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, timeout,
		}, async response => {
			try {
				const result = await readSmallJson(response, 1024 * 1024);
				if (response.statusCode !== 200) throw new Error(result.error);
				resolve(result);
			} catch (error) { reject(error); }
		});
		request.on('error', reject);
		request.on('timeout', () => request.destroy(new Error('Local administration timed out.')));
		request.end(body === undefined ? undefined : JSON.stringify(body));
	});
}

/** @param {string} dataDir @param {string | undefined} name
 * @returns {Promise<{ code: string, expiresAt: number, origin: string }>} */
export async function requestLocalPairing(dataDir, name) {
	try { return await requestLocalControl(dataDir, 'POST', '/pair', { name }); }
	catch { throw new Error('Could not create a pairing code. Keep Crate running, check the data directory and device name, then try again.'); }
}
