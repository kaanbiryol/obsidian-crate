import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, open, readdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { openLocalRuntime, normalizeLocalOrigin } from '../src/local-server-runtime.mjs';
import { issueLocalDevice, revokeLocalDevice } from '../src/local-server-devices.mjs';
import { isAbandonedLock, isLockFromEarlierBoot, lockLocalData } from '../src/local-server-lock.mjs';
import { deploymentFingerprint } from '../src/deployment-fingerprint.mjs';
import { listenLocalServer } from '../src/local-server-http.mjs';
import { createPairing } from '../src/local-server-pairing.mjs';

test('local origin requires HTTPS except on the server computer', () => {
	assert.equal(normalizeLocalOrigin('http://localhost:8787/'), 'http://localhost:8787');
	assert.equal(normalizeLocalOrigin('https://crate.example.com'), 'https://crate.example.com');
	for (const value of ['http://192.168.1.2:8787', 'https://user:pass@example.com', 'https://example.com/path', 'https://example.com?token=x']) {
		assert.throws(() => normalizeLocalOrigin(value));
	}
});

test('a lock is reclaimed only when it predates this boot and its process is gone', async () => {
	const now = Date.parse('2026-11-05T12:00:00Z'), uptime = 3600;
	const lock = (startedAt, pid = 4242) => JSON.stringify({ pid, startedAt });
	const options = running => ({ now, uptime, isRunning: () => running });
	assert.equal(isLockFromEarlierBoot(lock('2026-11-05T10:00:00Z'), options(false)), true);
	// A running process keeps its lock, even when a corrected clock makes it look old.
	assert.equal(isLockFromEarlierBoot(lock('2026-11-05T10:00:00Z'), options(true)), false);
	// A crash during this boot may have left workerd running: keep the lock.
	assert.equal(isLockFromEarlierBoot(lock('2026-11-05T11:30:00Z'), options(false)), false);
	for (const text of ['', 'null', '{"pid":"1","startedAt":"2026-11-05T10:00:00Z"}', '{"pid":1,"startedAt":"soon"}']) {
		assert.equal(isLockFromEarlierBoot(text, options(false)), false);
	}
});

test('starting after a reboot replaces a lock left by the previous boot', async t => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-lock-'));
	t.after(() => rm(dataDir, { recursive: true, force: true }));
	const path = join(dataDir, 'server.lock');
	const exited = spawn(process.execPath, ['-e', '']);
	await once(exited, 'exit');
	await writeFile(path, JSON.stringify({ pid: exited.pid, startedAt: '2000-01-01T00:00:00Z' }));
	const unlock = await lockLocalData(dataDir);
	assert.equal(JSON.parse(await readFile(path, 'utf8')).pid, process.pid);
	await assert.rejects(lockLocalData(dataDir), /locked/);
	await unlock();
	await writeFile(path, JSON.stringify({ pid: exited.pid, startedAt: new Date().toISOString() }));
	// Without a reboot, a force-quit server may have left workerd running on the data.
	await assert.rejects(lockLocalData(dataDir, { listWorkerd: async () => [4243] }), /force-quit.*kill 4243/);
	await assert.rejects(lockLocalData(dataDir, { listWorkerd: async () => null }), /locked/);
	const reclaimed = await lockLocalData(dataDir, { listWorkerd: async () => [] });
	assert.equal(JSON.parse(await readFile(path, 'utf8')).pid, process.pid);
	await reclaimed();
});

test('two starts that find the same stale lock leave exactly one owner', async t => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-lock-race-'));
	t.after(() => rm(dataDir, { recursive: true, force: true }));
	const path = join(dataDir, 'server.lock');
	const exited = spawn(process.execPath, ['-e', '']);
	await once(exited, 'exit');
	await writeFile(path, JSON.stringify({ pid: exited.pid, startedAt: new Date().toISOString() }));
	const slow = ms => ({ listWorkerd: async () => { await delay(ms); return []; } });
	const results = await Promise.allSettled([lockLocalData(dataDir, slow(10)), lockLocalData(dataDir, slow(40))]);
	const owners = results.filter(result => result.status === 'fulfilled');
	assert.equal(owners.length, 1);
	assert.match(String(results.find(result => result.status === 'rejected')?.reason), /locked/);
	// The loser's failed takeover leaves the owner's lock in place.
	assert.equal(JSON.parse(await readFile(path, 'utf8')).pid, process.pid);
	assert.deepEqual((await readdir(dataDir)).sort(), ['server.lock']);
	await owners[0].value();
	assert.deepEqual(await readdir(dataDir), []);
});

test('releasing a lock leaves a lock another start took over in place', async t => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-unlock-'));
	t.after(() => rm(dataDir, { recursive: true, force: true }));
	const unlock = await lockLocalData(dataDir);
	const other = JSON.stringify({ pid: 1, startedAt: new Date().toISOString() });
	await writeFile(join(dataDir, 'server.lock'), other);
	await unlock();
	assert.equal(await readFile(join(dataDir, 'server.lock'), 'utf8'), other);
});

test('without a reboot, a lock is abandoned only when its process is gone and no workerd is left without a parent', async () => {
	const lock = JSON.stringify({ pid: 4242, startedAt: new Date().toISOString() });
	const options = (running, workerd) => ({ isRunning: () => running, listWorkerd: async () => workerd });
	assert.equal(await isAbandonedLock(lock, options(false, [])), true);
	assert.equal(await isAbandonedLock(lock, options(true, [])), false);
	// Processes cannot be listed on this platform: keep the lock.
	assert.equal(await isAbandonedLock(lock, options(false, null)), false);
	await assert.rejects(isAbandonedLock(lock, options(false, [7, 8])), /PID 7, 8.*kill 7 8/);
	for (const text of ['', 'null', '{"pid":"1"}']) assert.equal(await isAbandonedLock(text, options(false, [])), false);
});

test('a start stops only the orphaned workerd that the dead lock holder recorded', async () => {
	const lock = JSON.stringify({ pid: 4242, startedAt: new Date().toISOString() });
	/** @type {number[][]} */
	let stopped = [];
	const options = (workerd, record, stops = true) => ({ isRunning: () => false, listWorkerd: async () => workerd, record,
		stop: async (/** @type {number[]} */ pids) => { stopped.push(pids); return stops; } });
	// Recorded and orphaned: stopped, then the lock is abandoned.
	assert.equal(await isAbandonedLock(lock, options([7, 8], { serverPid: 4242, workerd: [7, 8, 99] })), true);
	assert.deepEqual(stopped, [[7, 8]]);
	// An orphan the dead server did not record may use other data: refuse and stop nothing.
	stopped = [];
	await assert.rejects(isAbandonedLock(lock, options([7, 9], { serverPid: 4242, workerd: [7] })), /PID 9.*kill 9/);
	assert.deepEqual(stopped, [[7]]);
	// A record from another server process (an earlier run, or another start) is ignored.
	stopped = [];
	await assert.rejects(isAbandonedLock(lock, options([7], { serverPid: 1, workerd: [7] })), /PID 7.*kill 7/);
	await assert.rejects(isAbandonedLock(lock, options([7], null)), /PID 7.*kill 7/);
	assert.deepEqual(stopped, []);
	// A recorded workerd that will not exit keeps the lock and says how to force it.
	await assert.rejects(isAbandonedLock(lock, options([7], { serverPid: 4242, workerd: [7] }, false)), /did not stop \(PID 7\).*kill -9 7/);
});

test('damaged metadata and missing storage cannot silently create a fresh server', { timeout: 20_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-damage-'));
	try {
		const runtime = await openLocalRuntime({ dataDir, administrative: true });
		await runtime.close();
		const metadataPath = join(dataDir, 'server.json');
		const metadata = await readFile(metadataPath, 'utf8');
		await writeFile(metadataPath, 'null');
		await assert.rejects(openLocalRuntime({ dataDir }), /different Crate server version/);
		// An upgrade reads the same metadata before it backs anything up.
		const backup = `${dataDir}-upgrade-backup`;
		await assert.rejects(openLocalRuntime({ dataDir, administrative: true, upgradeBackup: backup }), /different Crate server version/);
		assert.equal(await stat(backup).catch(() => null), null);
		await rm(metadataPath);
		await assert.rejects(openLocalRuntime({ dataDir }), /without server.json/);
		await writeFile(metadataPath, metadata);
		await rm(join(dataDir, 'resources'), { recursive: true });
		await assert.rejects(openLocalRuntime({ dataDir }), /database is missing/);
	} finally { await rm(dataDir, { recursive: true, force: true }); }
});

test('CLI initializes a device offline and releases the directory on SIGTERM', { timeout: 30_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-cli-'));
	let child;
	try {
		const cli = new URL('../../../scripts/local-server.mjs', import.meta.url).pathname;
		const { stdout } = await promisify(execFile)(process.execPath, [cli, 'add-device', '--name', 'CLI test', '--data-dir', dataDir]);
		const token = /Access token \(shown once\): ([a-f0-9]{64})/.exec(stdout)?.[1];
		assert.ok(token, 'CLI must issue a private per-device credential');
		const socket = createServer();
		await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
		const port = socket.address().port;
		await new Promise(resolve => socket.close(resolve));
		child = spawn(process.execPath, [cli, 'start', '--data-dir', dataDir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
		const exited = once(child, 'exit');
		let output = '';
		let errors = '';
		child.stdout.on('data', chunk => { output += chunk; });
		child.stderr.on('data', chunk => { errors += chunk; });
		const deadline = Date.now() + 10_000;
		while (!output.includes('Press Ctrl+C')) {
			assert.equal(child.exitCode, null, errors);
			assert.ok(Date.now() < deadline, `CLI startup timed out: ${errors}`);
			await delay(50);
		}
		assert.ok(!output.includes(token), 'Startup must not print existing credentials');
		const response = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: `Bearer ${token}` } });
		assert.equal(response.status, 200);
		await response.text();
		child.kill('SIGTERM');
		const [code] = await exited;
		assert.equal(code, 0, errors);
		const reopened = await openLocalRuntime({ dataDir, administrative: true });
		try { assert.equal((await reopened.db.prepare('SELECT COUNT(*) AS count FROM auth_tokens').first()).count, 1); }
		finally { await reopened.close(); }
	} finally {
		if (child?.exitCode === null) child.kill('SIGKILL');
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('host CLI lists and revokes devices while running and while stopped', { timeout: 40_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-devices-'));
	let child;
	try {
		const cli = new URL('../../../scripts/local-server.mjs', import.meta.url).pathname;
		const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args, '--data-dir', dataDir]);
		await assert.rejects(run('devices'), /No Crate server data/);
		const credential = async name => {
			const { stdout } = await run('add-device', '--name', name);
			return { id: /Token ID: (\S+)/.exec(stdout)[1], token: /Access token \(shown once\): ([a-f0-9]{64})/.exec(stdout)[1] };
		};
		const lost = await credential('Lost phone');
		const kept = await credential('Mac');
		const socket = createServer();
		await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
		const port = socket.address().port;
		await new Promise(resolve => socket.close(resolve));
		child = spawn(process.execPath, [cli, 'start', '--data-dir', dataDir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
		const exited = once(child, 'exit');
		let output = '';
		let errors = '';
		child.stdout.on('data', chunk => { output += chunk; });
		child.stderr.on('data', chunk => { errors += chunk; });
		const deadline = Date.now() + 10_000;
		while (!output.includes('Press Ctrl+C')) {
			assert.equal(child.exitCode, null, errors);
			assert.ok(Date.now() < deadline, `CLI startup timed out: ${errors}`);
			await delay(50);
		}
		const health = async token => (await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: `Bearer ${token}` } })).status;
		const listed = (await run('devices')).stdout;
		assert.match(listed, new RegExp(`${lost.id}  Lost phone`));
		assert.match(listed, new RegExp(`${kept.id}  Mac`));
		assert.ok(!listed.includes(lost.token), 'Listing must not print credentials');
		assert.match((await run('revoke', '--id', lost.id)).stdout, /Device revoked/);
		assert.equal(await health(lost.token), 401);
		assert.equal(await health(kept.token), 200);
		child.kill('SIGTERM');
		assert.equal((await exited)[0], 0, errors);
		const offline = (await run('devices')).stdout;
		assert.ok(!offline.includes(lost.id) && offline.includes(kept.id));
		await assert.rejects(run('revoke', '--id', lost.id), /No device has that token ID/);
	} finally {
		if (child?.exitCode === null) child.kill('SIGKILL');
		await rm(dataDir, { recursive: true, force: true });
	}
});

// A running server revokes through the coordinator lock; a stopped one has no Worker to race.
for (const administrative of [true, false]) test(`revoking a device ${administrative ? 'while stopped' : 'while running'} also removes its push subscriptions and the shortcut credentials it issued`, { timeout: 20_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-revoke-'));
	const runtime = await openLocalRuntime({ dataDir, administrative });
	try {
		const { db } = runtime;
		const issuer = await issueLocalDevice(db, 'Phone');
		const other = await issueLocalDevice(db, 'Mac');
		await db.batch([
			db.prepare("INSERT INTO auth_tokens (id, token_hash, device_id, scope) VALUES ('capture', ?, ?, 'reading_capture')").bind('c'.repeat(64), issuer.id),
			db.prepare("INSERT INTO push_subscriptions (owner_token_id, id, endpoint, p256dh, auth) VALUES (?, 'push', 'https://push.example', 'key', 'auth')").bind(issuer.id),
		]);
		assert.equal(await revokeLocalDevice(runtime, issuer.id), true);
		assert.deepEqual((await db.prepare('SELECT id FROM auth_tokens').all()).results.map(row => row.id), [other.id]);
		assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM push_subscriptions').first()).count, 0);
		assert.equal(await revokeLocalDevice(runtime, issuer.id), false);
	} finally {
		await runtime.close();
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('upgrade leaves interrupts to the CLI, so its ordered cleanup still runs', { timeout: 30_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-upgrade-signals-'));
	const output = `${dataDir}-backup`;
	const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
	const count = () => Math.max(...signals.map(signal => process.listenerCount(signal)));
	try {
		await (await openLocalRuntime({ dataDir, administrative: true, handleSignals: false })).close();
		const { upgrade } = await import('../src/commands/data.mjs');
		// Miniflare's own handlers exit synchronously, skipping the drain and unlock.
		const baseline = count();
		let most = baseline;
		const sampler = setInterval(() => { most = Math.max(most, count()); }, 1);
		try { await upgrade(/** @type {never} */ ({ dataDir, values: { output } })); }
		finally { clearInterval(sampler); }
		assert.equal(most, baseline);
		assert.ok(await stat(join(output, 'backup.json')));
		assert.equal(await stat(join(dataDir, 'server.lock')).catch(() => null), null);
	} finally {
		await rm(dataDir, { recursive: true, force: true });
		await rm(output, { recursive: true, force: true });
	}
});

test('interrupting CLI during storage startup still releases its lock', { timeout: 20_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-interrupt-'));
	const child = spawn(process.execPath, [new URL('../../../scripts/local-server.mjs', import.meta.url).pathname, 'start', '--data-dir', dataDir], { stdio: ['ignore', 'pipe', 'pipe'] });
	const exited = once(child, 'exit');
	let output = '';
	let errors = '';
	child.stdout.on('data', chunk => { output += chunk; });
	child.stderr.on('data', chunk => { errors += chunk; });
	try {
		const deadline = Date.now() + 10_000;
		while (!(await stat(join(dataDir, 'server.lock')).catch(() => null))) {
			assert.equal(child.exitCode, null, errors);
			assert.ok(Date.now() < deadline, errors);
			await delay(2);
		}
		assert.ok(!output.includes('Press Ctrl+C'), 'Interrupt while startup owns the lock, before serving');
		child.kill('SIGTERM');
		assert.equal((await exited)[0], 0, errors);
		assert.equal(await stat(join(dataDir, 'server.lock')).catch(() => null), null);
	} finally {
		if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('an encryption reset voids pairing codes issued before it', { timeout: 20_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-test-'));
	const runtime = await openLocalRuntime({ dataDir });
	try {
		const pairing = createPairing({ db: runtime.db });
		const before = pairing.issue('Phone');
		await runtime.db.prepare("INSERT INTO server_state(id, reset_generation) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET reset_generation = excluded.reset_generation")
			.bind(randomUUID()).run();
		assert.equal(await pairing.exchange(before.code), null);
		const after = pairing.issue('Phone');
		assert.ok(await pairing.exchange(after.code));
		const { count } = await runtime.db.prepare("SELECT COUNT(*) AS count FROM auth_tokens WHERE scope = 'vault'").first();
		assert.equal(count, 1);
	} finally {
		await runtime.close();
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('real HTTP sync, credentials, receipts and durable alarms survive a local server restart', { timeout: 60_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-test-'));
	let runtime;
	let server;
	const start = async () => {
		runtime = await openLocalRuntime({ dataDir });
		server = await listenLocalServer(runtime, { port: 0 });
		return `http://127.0.0.1:${server.address().port}`;
	};
	const stop = async () => {
		if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		server = null;
		await runtime?.close();
		runtime = null;
	};
	try {
		let origin = await start();
		await assert.rejects(openLocalRuntime({ dataDir }), /locked/);
		const first = await issueLocalDevice(runtime.db, 'Mac');
		const second = await issueLocalDevice(runtime.db, 'Phone');
		const info = await (await fetch(`${origin}/.well-known/crate`)).json();
		// The plugin embeds the same fingerprint of the self-hosted build.
		const [workerBundle, schema, release] = await Promise.all(['.generated/cloudflare/worker-self-hosted.mjs', 'src/cloudflare/schema.sql', 'src/cloudflare/server-release.json']
			.map(path => readFile(new URL(`../../../${path}`, import.meta.url))));
		assert.equal(info.deploymentFingerprint, deploymentFingerprint({ worker: workerBundle, schema, release: JSON.parse(release) }));
		const headers = { Authorization: `Bearer ${first.token}`, 'X-Crate-Protocol': String(info.protocol.current) };
		assert.equal((await fetch(`${origin}/health`)).status, 401);
		assert.equal((await fetch(`${origin}/health`, { headers })).status, 200);
		assert.equal((await fetch(`${origin}/health`, { headers: { ...headers, 'MF-Route-Override': 'unknown-worker' } })).status, 200);
		for (const path of ['/cdn-cgi/local/platform-proxy', '/cdn-cgi/local/r2/s3', '/__cf_local/stream', '/%63dn-cgi/local/explorer']) {
			assert.equal((await fetch(`${origin}${path}`)).status, 404);
		}
		assert.equal((await fetch(`${origin}/notifications`)).status, 200);
		const row = await runtime.db.prepare('SELECT token_hash FROM auth_tokens WHERE id = ?').bind(first.id).first();
		assert.equal(row.token_hash, createHash('sha256').update(first.token).digest('hex'));
		await runtime.db.prepare("INSERT INTO server_state(id, import_token, import_state) VALUES (1, 'test', 'complete') ON CONFLICT(id) DO UPDATE SET import_token = excluded.import_token, import_state = excluded.import_state").run();
		const operation = `e1_${String(info.reminderOperationDay).padStart(8, '0')}_${randomUUID()}`;
		const upload = () => fetch(`${origin}/sync/upload?path=hello.txt`, { method: 'PUT', headers: {
			...headers, 'Content-Type': 'text/plain', 'X-Crate-Expected-Hash': 'absent', 'X-Crate-Upload-Operation': operation,
		}, body: 'persistent local bytes' });
		let response = await upload();
		assert.equal(response.status, 200, await response.clone().text());
		const written = await response.json();
		// A failed transaction must not leave a partially registered device.
		await assert.rejects(runtime.db.batch([
			runtime.db.prepare("UPDATE auth_tokens SET device_name = 'wrong' WHERE id = ?").bind(first.id),
			runtime.db.prepare('INSERT INTO crate_schema (id, version, created_version) VALUES (2, 1, 1)'),
		]));
		assert.equal((await runtime.db.prepare('SELECT device_name FROM auth_tokens WHERE id = ?').bind(first.id).first()).device_name, 'Mac');

		// Persist a schedule with verified authority and arm the real dispatcher. With no
		// push recipients it completes locally when its alarm wakes after restart.
		const due = new Date(Date.now() + 3000).toISOString();
		const parserSource = await readFile(new URL('../../../src/cloudflare/worker/reminders/cache/types.ts', import.meta.url), 'utf8');
		const parserVersion = Number(/REMINDER_CACHE_PARSER_VERSION = (\d+)/.exec(parserSource)[1]);
		const file = await runtime.db.prepare("SELECT storage_key FROM files WHERE path = 'hello.txt'").first();
		await runtime.db.prepare("INSERT INTO notification_policy (id, folder_path, timezone, revision, enabled) VALUES (1, 'Reminders', 'UTC', 'policy', 1)").run();
		await runtime.db.prepare("INSERT INTO reminder_source_state (file_path, file_revision, parser_version, verified) VALUES ('hello.txt', ?, ?, 1)")
			.bind(file.storage_key, parserVersion).run();
		await runtime.db.prepare(`INSERT INTO reminder_projections (reminder_id, file_path, notification_token, due_datetime, content, due_at)
			VALUES ('restart-alarm', 'hello.txt', 'job', ?, 'Restart test', ?)`).bind(due, Date.parse(due)).run();
		const alarms = await runtime.mf.getDurableObjectNamespace('REMINDER_ALARMS');
		const dispatcher = alarms.get(alarms.idFromName('__crate__/notification-dispatch'));
		response = await dispatcher.fetch('https://do/arm-dispatcher', { method: 'POST', body: '{}' });
		assert.equal(response.status, 204, await response.clone().text());
		await response.text();
		await stop();
		await delay(3100);
		origin = await start();
		assert.equal((await fetch(`${origin}/health`, { headers })).status, 200);
		response = await fetch(`${origin}/sync/download?path=hello.txt`, { headers: { Authorization: `Bearer ${second.token}` } });
		assert.equal(response.status, 200);
		assert.equal(await response.text(), 'persistent local bytes');
		response = await upload();
		assert.equal(response.status, 200, await response.clone().text());
		assert.deepEqual(await response.json(), written);
		assert.equal((await runtime.db.prepare('SELECT COUNT(*) AS count FROM changelog').first()).count, 1);
		const deadline = Date.now() + 10_000;
		while (!await runtime.db.prepare("SELECT reminder_id FROM reminder_projections WHERE reminder_id = 'restart-alarm' AND delivered_due IS NOT NULL").first()) {
			assert.ok(Date.now() < deadline, 'Persisted alarm did not wake after restart');
			await delay(100);
		}
		response = await fetch(`${origin}/auth/tokens`, { method: 'DELETE', headers, body: JSON.stringify({ id: second.id }) });
		assert.equal(response.status, 200, await response.clone().text());
		await response.text();
		assert.equal((await fetch(`${origin}/health`, { headers: { Authorization: `Bearer ${second.token}` } })).status, 401);
		// The same server serves real PWA assets and exchanges scoped sessions.
		response = await fetch(`${origin}/notifications/app.js`);
		assert.equal(response.status, 200);
		assert.ok((await response.text()).length > 1000);
		response = await fetch(`${origin}/notifications/reminders-enrollment-token`, {
			method: 'POST', headers, body: JSON.stringify({ folderPath: 'Reminders' }),
		});
		assert.equal(response.status, 200, await response.clone().text());
		const enrollment = await response.json();
		response = await fetch(`${origin}/notifications/reminders-exchange`, {
			method: 'POST', headers: { 'X-Crate-Protocol': String(info.protocol.current) },
			body: JSON.stringify({ token: enrollment.browserToken }),
		});
		assert.equal(response.status, 200, await response.clone().text());
		const web = await response.json();
		const webHeaders = { Authorization: `Bearer ${web.authToken}` };
		assert.equal((await fetch(`${origin}/health`, { headers: webHeaders })).status, 200);
		assert.equal((await fetch(`${origin}/sync/manifest`, { headers: webHeaders })).status, 403);
		assert.equal((await fetch(`${origin}/reminders/list?folderPath=Private`, { headers: webHeaders })).status, 403);
		await runtime.db.prepare('UPDATE crate_schema SET version = 999 WHERE id = 1').run();
		await stop();
		await assert.rejects(openLocalRuntime({ dataDir }), /Unsupported local database schema/);
		assert.equal(JSON.parse(await readFile(join(dataDir, 'server.json'), 'utf8')).format, 1);
	} finally {
		await stop();
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('a verified device uploads past the anonymous per-minute admission limit', { timeout: 40_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-admission-'));
	let runtime;
	let server;
	try {
		runtime = await openLocalRuntime({ dataDir });
		server = await listenLocalServer(runtime, { port: 0 });
		const origin = `http://127.0.0.1:${server.address().port}`;
		const device = await issueLocalDevice(runtime.db, 'Mac');
		const info = await (await fetch(`${origin}/.well-known/crate`)).json();
		await runtime.db.prepare("INSERT INTO server_state(id, import_token, import_state) VALUES (1, 'test', 'complete') ON CONFLICT(id) DO UPDATE SET import_token = excluded.import_token, import_state = excluded.import_state").run();
		// Uploads run in the transfer object, which wraps the database per request. Its
		// admission must still recognize the verified bearer rather than charge every
		// upload to the anonymous 60-per-minute budget.
		for (let index = 0; index < 70; index++) {
			const response = await fetch(`${origin}/sync/upload?path=${index}.md`, { method: 'PUT', headers: {
				Authorization: `Bearer ${device.token}`, 'X-Crate-Protocol': String(info.protocol.current), 'Content-Type': 'text/plain',
				'X-Crate-Expected-Hash': 'absent', 'X-Crate-Upload-Operation': `e1_${String(info.reminderOperationDay).padStart(8, '0')}_${randomUUID()}`,
			}, body: `note ${index}` });
			assert.equal(response.status, 200, `upload ${index}: ${await response.clone().text()}`);
			await response.text();
		}
	} finally {
		if (server) await new Promise(resolve => server.close(resolve));
		await runtime?.close();
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('starting arms reminder delivery for a reminder that came due with no alarm', { timeout: 40_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-rearm-'));
	let runtime;
	let server;
	try {
		runtime = await openLocalRuntime({ dataDir });
		server = await listenLocalServer(runtime, { port: 0 });
		const origin = `http://127.0.0.1:${server.address().port}`;
		const device = await issueLocalDevice(runtime.db, 'Mac');
		const info = await (await fetch(`${origin}/.well-known/crate`)).json();
		await runtime.db.prepare("INSERT INTO server_state(id, import_token, import_state) VALUES (1, 'test', 'complete') ON CONFLICT(id) DO UPDATE SET import_token = excluded.import_token, import_state = excluded.import_state").run();
		const response = await fetch(`${origin}/sync/upload?path=hello.txt`, { method: 'PUT', headers: {
			Authorization: `Bearer ${device.token}`, 'X-Crate-Protocol': String(info.protocol.current), 'Content-Type': 'text/plain',
			'X-Crate-Expected-Hash': 'absent', 'X-Crate-Upload-Operation': `e1_${String(info.reminderOperationDay).padStart(8, '0')}_${randomUUID()}`,
		}, body: 'reminder source' });
		assert.equal(response.status, 200, await response.clone().text());
		await response.text();
		await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		server = null;
		await runtime.close();

		// An administrative runtime registers no Durable Objects, so this schedule has no alarm,
		// as if it were written by a server that stopped before arming delivery.
		runtime = await openLocalRuntime({ dataDir, administrative: true });
		const parserSource = await readFile(new URL('../../../src/cloudflare/worker/reminders/cache/types.ts', import.meta.url), 'utf8');
		const parserVersion = Number(/REMINDER_CACHE_PARSER_VERSION = (\d+)/.exec(parserSource)[1]);
		const file = await runtime.db.prepare("SELECT storage_key FROM files WHERE path = 'hello.txt'").first();
		const due = new Date(Date.now() - 60_000).toISOString();
		await runtime.db.prepare("INSERT INTO notification_policy (id, folder_path, timezone, revision, enabled) VALUES (1, 'Reminders', 'UTC', 'policy', 1)").run();
		await runtime.db.prepare("INSERT INTO reminder_source_state (file_path, file_revision, parser_version, verified) VALUES ('hello.txt', ?, ?, 1)")
			.bind(file.storage_key, parserVersion).run();
		await runtime.db.prepare(`INSERT INTO reminder_projections (reminder_id, file_path, notification_token, due_datetime, content, due_at)
			VALUES ('missed-alarm', 'hello.txt', 'job', ?, 'Missed while stopped', ?)`).bind(due, Date.parse(due)).run();
		await runtime.close();

		runtime = await openLocalRuntime({ dataDir });
		const deadline = Date.now() + 10_000;
		while (!await runtime.db.prepare("SELECT reminder_id FROM reminder_projections WHERE reminder_id = 'missed-alarm' AND delivered_due IS NOT NULL").first()) {
			assert.ok(Date.now() < deadline, 'Startup did not arm reminder delivery');
			await delay(100);
		}
	} finally {
		if (server) await new Promise(resolve => server.close(resolve));
		await runtime?.close();
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('a damaged database stops startup before anything changes it', { timeout: 30_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-corrupt-'));
	try {
		let runtime = await openLocalRuntime({ dataDir, administrative: true });
		try { for (let index = 0; index < 300; index++) await issueLocalDevice(runtime.db, `Device ${index}`); }
		finally { await runtime.close(); }
		const directory = join(dataDir, 'resources/d1/miniflare-D1DatabaseObject');
		const [database] = (await readdir(directory)).filter(name => name.endsWith('.sqlite') && name !== 'metadata.sqlite');
		const path = join(directory, database);
		const file = await open(path, 'r+');
		try { await file.write(Buffer.alloc(4096, 0xff), 0, 4096, Math.floor((await file.stat()).size / 2 / 4096) * 4096); }
		finally { await file.close(); }
		const metadata = await readFile(join(dataDir, 'server.json'), 'utf8');
		await assert.rejects(openLocalRuntime({ dataDir }), /failed its integrity check.*If the server is lost/);
		assert.equal(await readFile(join(dataDir, 'server.json'), 'utf8'), metadata);
		// The refusal releases the lock, so restore or diagnosis can open the directory.
		await (await lockLocalData(dataDir))();
	} finally {
		await rm(dataDir, { recursive: true, force: true });
	}
});

test('a raised file limit reaches the Worker and its upload timeout', { timeout: 20_000 }, async () => {
	const dataDir = await mkdtemp(join(tmpdir(), 'crate-local-test-'));
	const maxFileBytes = 100 * 1024 * 1024;
	const runtime = await openLocalRuntime({ dataDir, maxFileBytes });
	const server = await listenLocalServer(runtime, { port: 0, maxFileBytes });
	try {
		const info = await (await runtime.mf.dispatchFetch('http://localhost:8787/.well-known/crate')).json();
		assert.deepEqual(info.limits.maxFileBytes, maxFileBytes);
		assert.equal(info.limits.batch.uploadFiles, 100);
		assert.equal(info.protocol.oldestCompatible, 1);
		assert.equal(server.requestTimeout, 400_000);
	} finally {
		await new Promise(resolve => server.close(resolve));
		await runtime.close();
		await rm(dataDir, { recursive: true, force: true });
	}
});
