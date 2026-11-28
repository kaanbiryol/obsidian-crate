import { revocationPath } from './assets.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
/** @type {typeof import('../../../src/cloudflare/worker/auth/revocation.ts')} */
const { RESET_GENERATION_SQL } = await import(pathToFileURL(revocationPath).href);

/** @typedef {import('./local-server-runtime.mjs').LocalD1Database} LocalD1Database */
/** @typedef {import('./local-server-runtime.mjs').LocalRuntime} LocalRuntime */

/** @param {string} value */
const digest = value => createHash('sha256').update(value).digest('hex');

/** @param {LocalD1Database} db @returns {Promise<string>} */
export async function readResetGeneration(db) {
	const row = await db.prepare('SELECT reset_generation AS generation FROM server_state WHERE id = 1').first();
	return row?.generation ?? '';
}

/** With `resetGeneration`, the device is added only while no encryption reset has
 * happened since it was read, as the Worker's pairing does. Returns null otherwise.
 * @param {LocalD1Database} db
 * @param {string | undefined} name
 * @param {string} [resetGeneration]
 * @returns {Promise<{ id: string, token: string } | null>} */
export async function issueLocalDevice(db, name, resetGeneration) {
	name = name?.trim();
	if (!name || name.length > 128) throw new Error('Provide a device name between 1 and 128 characters.');
	const token = randomBytes(32).toString('hex');
	const id = randomUUID();
	if (resetGeneration === undefined) {
		await db.prepare("INSERT INTO auth_tokens (id, token_hash, device_name, platform, scope) VALUES (?, ?, ?, 'self-hosted', 'vault')")
			.bind(id, digest(token), name).run();
		return { id, token };
	}
	const result = await db.prepare(`INSERT INTO auth_tokens (id, token_hash, device_name, platform, scope)
		SELECT ?, ?, ?, 'self-hosted', 'vault' WHERE ${RESET_GENERATION_SQL} = ?`)
		.bind(id, digest(token), name, resetGeneration).run();
	return result.meta.changes === 1 ? { id, token } : null;
}

/**
 * A credential row as the devices command and control socket report it.
 * @typedef {object} LocalDevice
 * @property {string} id
 * @property {string | null} name
 * @property {string | null} platform
 * @property {string} scope
 * @property {string} createdAt
 * @property {string | null} lastSeenAt
 */

/** Every credential the server holds, newest activity first. Shortcut capture
 * credentials are listed too; revoking their issuing device removes them.
 * @param {LocalD1Database} db
 * @returns {Promise<LocalDevice[]>} */
export async function listLocalDevices(db) {
	const { results } = await db.prepare(`SELECT id, device_name AS name, platform, scope, created_at AS createdAt, last_seen_at AS lastSeenAt
		FROM auth_tokens ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC`).all();
	return results;
}

/** The Worker's device revocation: the credential, its push subscriptions and the
 * shortcut capture credentials it issued go together. A running server revokes under
 * the coordinator lock, like the Worker, so no request the credential authenticated
 * there commits after this returns.
 * @param {Pick<LocalRuntime, 'revoke'>} runtime
 * @param {unknown} id */
export async function revokeLocalDevice(runtime, id) {
	if (typeof id !== 'string' || !id.trim() || id.length > 128) throw new Error('Provide --id with a token ID from the devices command.');
	return runtime.revoke(id);
}
