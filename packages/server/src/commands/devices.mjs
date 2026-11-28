// Device administration: pairing codes, offline tokens, listing and revocation.
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveServerOrigin, resolveStartMode } from '../local-server-options.mjs';
import { requestLocalControl, requestLocalPairing } from '../local-server-control.mjs';
import { issueLocalDevice, listLocalDevices, revokeLocalDevice } from '../local-server-devices.mjs';
import { openLocalRuntime } from '../local-server-runtime.mjs';
import { pairingLink, terminalQr } from '../local-server-qr.mjs';
import { bold, cyan, dim } from '../local-server-style.mjs';

/** @typedef {import('../local-server-options.mjs').Command} Command */

/** The link, the code for pasting and a QR code that connect Obsidian, spaced apart so
 * each can be found at a glance.
 * @param {{ code: string }} pairing @param {string} origin */
export function formatPairing(pairing, origin) {
	const link = pairingLink(origin, pairing.code);
	// A loopback address means the phone itself, so a QR code could never reach this server.
	const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
	const sections = [
		`${bold('Connect Obsidian')}\n${dim('This code works once, for 10 minutes. Keep it private.')}`,
		`${local ? 'This address only works on this computer. Open this link here:' : 'On a computer, open this link:'}\n  ${cyan(link)}`,
		`Or in Crate → ${bold('Connect to your server')}, paste:\n  Address  ${cyan(new URL(origin).origin)}\n  Code     ${cyan(pairing.code)}`,
		...(local ? [] : [`On a phone or tablet, scan this with the camera:\n\n${terminalQr(link)}`]),
	];
	return `\n${sections.join('\n\n')}\n`;
}

/** @param {{ code: string }} pairing @param {string} origin */
export function printPairing(pairing, origin) {
	console.log(formatPairing(pairing, origin));
}

/** Uses the running server's control socket, or opens the stopped server's data.
 * @template T
 * @param {string} dataDir
 * @param {string} method
 * @param {string} path
 * @param {unknown} body
 * @param {(admin: import('../local-server-runtime.mjs').LocalRuntime) => Promise<T>} offline
 * @returns {Promise<T>} */
async function administer(dataDir, method, path, body, offline) {
	try { return await requestLocalControl(dataDir, method, path, body); }
	catch (error) {
		if (error.code !== 'ENOENT') throw new Error(error.message || 'Could not reach the running server. Keep Crate running, check the data directory, then try again.');
	}
	// Never initialize an empty directory as a side effect of administration.
	await access(join(dataDir, 'server.json')).catch(() => { throw new Error(`No Crate server data in ${dataDir}. Pass the server's --data-dir.`); });
	const admin = await openLocalRuntime({ dataDir, administrative: true, handleSignals: false });
	try { return await offline(admin); } finally { await admin.close(); }
}

/** @param {import('../local-server-devices.mjs').LocalDevice[]} devices */
function printDevices(devices) {
	if (!devices.length) { console.log('No devices are connected.'); return; }
	/** @type {Record<string, string>} */
	const labels = { vault: 'Obsidian', reminders: 'Reminders web app', reading_capture: 'Reading shortcut' };
	for (const device of devices) {
		console.log(`${device.id}  ${device.name || 'Unnamed'} · ${labels[device.scope] ?? device.scope}${device.platform ? ` (${device.platform})` : ''} · last seen ${device.lastSeenAt ? `${device.lastSeenAt} UTC` : 'never'}`);
	}
	console.log('Revoke one with the revoke command and --id TOKEN_ID.');
}

/** @param {string | undefined} name @param {{ id: string, token: string }} credential */
function printDevice(name, credential) {
	console.log(`Device: ${name}\nToken ID: ${credential.id}\nAccess token (shown once): ${credential.token}\nPaste this token into Crate → Connect to your server. Keep it private.`);
}

/** @type {Command} */
export async function listDevices({ dataDir }) {
	printDevices((await administer(dataDir, 'GET', '/devices', undefined, async admin => ({ devices: await listLocalDevices(admin.db) }))).devices);
}

/** @type {Command} */
export async function revoke({ dataDir, values }) {
	if (!values.id?.trim()) throw new Error('Provide --id with a token ID from the devices command.');
	const id = values.id.trim();
	const { revoked } = await administer(dataDir, 'POST', '/revoke', { id }, async admin => ({ revoked: await revokeLocalDevice(admin, id) }));
	if (!revoked) throw new Error('No device has that token ID. Run the devices command to list current IDs.');
	console.log('Device revoked. It can no longer sync; pair it again to reconnect.');
}

/** Asks the running server for a pairing code. @type {Command} */
export async function pair({ dataDir, values }) {
	const pairing = await requestLocalPairing(dataDir, values.name);
	console.log(`Server address to paste into Obsidian: ${bold(pairing.origin)}`);
	printPairing(pairing, pairing.origin);
}

/** Issues a token offline, so the server must be stopped. It resolves the listener and
 * origin like start does, so the same options are validated. @type {Command} */
export async function addDevice({ dataDir, values, signal }, resources) {
	const { tailscale, port, host } = resolveStartMode('add-device', values, null);
	signal.throwIfAborted();
	const origin = resolveServerOrigin({ remote: null, tailscale, origin: values.origin, port, host });
	const runtime = resources.runtime = await openLocalRuntime({ dataDir, origin, administrative: true, handleSignals: false });
	signal.throwIfAborted();
	// Without a reset generation, issueLocalDevice always returns a credential.
	printDevice(values.name, /** @type {{ id: string, token: string }} */ (await issueLocalDevice(runtime.db, values.name)));
}
