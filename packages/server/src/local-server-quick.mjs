import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { installCloudflared } from './local-server-cloudflared.mjs';
import { startProcess, tunnelEnvironment } from './local-server-process.mjs';
import { openLocalRuntime } from './local-server-runtime.mjs';
import { listenLocalServer } from './local-server-http.mjs';
import { startLocalControl } from './local-server-control.mjs';
import { createPairing } from './local-server-pairing.mjs';
import { monitorPublicReadiness } from './local-server-readiness.mjs';
import { closeLocalServerResources } from './local-server-lifecycle.mjs';

/** @param {string} output @returns {string | null} */
export function quickTunnelOrigin(output) {
	return output.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com(?=[\s/]|$)/)?.[0] ?? null;
}

/**
 * @param {object} options
 * @param {string} options.command The cloudflared executable.
 * @param {number} options.port
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeout] Milliseconds to wait for the public address.
 */
export async function startQuickTunnel({ command, port, signal, timeout = 60_000 }) {
	const temporary = await mkdtemp(join(tmpdir(), 'crate-quick-'));
	const config = join(temporary, 'config.yml');
	await writeFile(config, '{}\n', { mode: 0o600 });
	let output = '';
	/** @type {(origin: string) => void} */
	let discovered;
	/** @type {Promise<string>} */
	const originReady = new Promise(resolve => { discovered = resolve; });
	/** @type {import('./local-server-process.mjs').StartedProcess | undefined} */
	let child;
	/** @type {NodeJS.Timeout | undefined} */
	let timer;
	try {
		child = startProcess(command, ['tunnel', '--config', config, '--no-autoupdate', '--url', `http://127.0.0.1:${port}`,
			'--metrics', '127.0.0.1:0'], { signal, env: tunnelEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], onOutput(chunk) {
			output = (output + chunk).slice(-16_384);
			const origin = quickTunnelOrigin(output);
			if (origin) discovered(origin);
		} });
		const origin = await Promise.race([
			originReady,
			child.exited.then(result => { throw new Error(`Cloudflare Quick Tunnel stopped (${result.error?.code ?? result.signal ?? result.code}). ${output.slice(-2000)}`); }),
			/** @type {Promise<never>} */ (new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for a Cloudflare Quick Tunnel address. Check internet access and retry.')), timeout); })),
		]);
		signal?.throwIfAborted();
		return { origin, exited: child.exited, async stop() { await /** @type {import('./local-server-process.mjs').StartedProcess} */ (child).stop(); await rm(temporary, { recursive: true, force: true }); } };
	} catch (error) {
		await child?.stop();
		await rm(temporary, { recursive: true, force: true });
		throw error;
	} finally { clearTimeout(timer); }
}

/** @typedef {Awaited<ReturnType<typeof startQuickServer>>} QuickServer */

/**
 * Serves a data directory through a Quick Tunnel. On a startup failure it closes what it
 * opened; afterwards `close` stops everything in order.
 * @param {object} options
 * @param {string} options.dataDir
 * @param {number} [options.port] 0 picks a free port.
 * @param {string} [options.name] Names the first device's pairing code.
 * @param {AbortSignal} [options.signal]
 * @param {(ready: boolean) => void} [options.onReadiness]
 * @param {number} [options.maxFileBytes] Largest synced file; the default when unset.
 */
export async function startQuickServer({ dataDir, port = 0, name = hostname().slice(0, 128), signal, onReadiness, maxFileBytes }) {
	/** @type {import('./local-server-runtime.mjs').LocalRuntime | undefined} */
	let runtime;
	/** @type {import('./local-server-runtime.mjs').LocalRuntime | null | undefined} */
	let active;
	/** @type {import('node:http').Server | undefined} */
	let server;
	/** @type {Awaited<ReturnType<typeof startQuickTunnel>> | undefined} */
	let tunnel;
	// Assigned before the listener accepts a pairing request: `active` stays unset until then.
	/** @type {import('./local-server-pairing.mjs').LocalPairing} */
	let pairing;
	/** @type {Awaited<ReturnType<typeof startLocalControl>> | undefined} */
	let control;
	/** @type {ReturnType<typeof monitorPublicReadiness> | undefined} */
	let readiness;
	const instance = randomUUID();
	/** @param {unknown} [startupError] */
	async function close(startupError) {
		active = null;
		await closeLocalServerResources({ readiness, control, tunnel, server, runtime }, startupError);
	}
	try {
		// Reject a bad or already-running data directory before any exposure.
		runtime = await openLocalRuntime({ dataDir, administrative: true, handleSignals: false });
		const command = await installCloudflared({ signal });
		server = await listenLocalServer(() => active, { host: '127.0.0.1', port, instance, tunnel: 'cloudflare', maxFileBytes,
			pairing: { exchange: code => pairing.exchange(code) } });
		tunnel = await startQuickTunnel({ command, port: /** @type {import('node:net').AddressInfo} */ (server.address()).port, signal });
		await runtime.close();
		runtime = await openLocalRuntime({ dataDir, origin: tunnel.origin, handleSignals: false, maxFileBytes });
		signal?.throwIfAborted();
		/** @type {{ count: number }} */
		const existing = await runtime.db.prepare("SELECT COUNT(*) AS count FROM auth_tokens WHERE scope = 'vault'").first();
		const serving = runtime;
		pairing = createPairing({ db: () => serving.db });
		const pairingCode = existing.count === 0 ? pairing.issue(name) : null;
		control = await startLocalControl({ dataDir, pairing, origin: runtime.origin, runtime });
		active = runtime;
		const started = control;
		readiness = monitorPublicReadiness({ origin: runtime.origin, instance, signal, onChange: ready => { started.onReadiness(ready); onReadiness?.(ready); } });
		return { runtime, tunnel, server, pairingCode, name, close };
	} catch (error) { await close(error); throw error; }
}
