import { createHash, randomBytes } from 'node:crypto';
import { issueLocalDevice, readResetGeneration } from './local-server-devices.mjs';

const hash = (/** @type {string} */ value) => createHash('sha256').update(value).digest('hex');
const codePattern = /^crate-pair-[a-f0-9]{64}$/;

/**
 * Single-use pairing codes, kept only in memory and only as hashes.
 * @param {object} options
 * @param {import('./local-server-runtime.mjs').LocalD1Database | (() => import('./local-server-runtime.mjs').LocalD1Database)} options.db
 * The database, or a getter for a runtime that a backup restarts.
 * @param {() => number} [options.now]
 * @param {number} [options.lifetime] Milliseconds a code stays valid.
 */
export function createPairing({ db, now = Date.now, lifetime = 10 * 60_000 }) {
	/** @type {Map<string, { name: string, expiresAt: number, resetGeneration: Promise<string | undefined> }>} */
	const codes = new Map();
	const database = () => typeof db === 'function' ? db() : db;
	return {
		issue(name = 'Obsidian device') {
			if (typeof name !== 'string' || !name.trim() || name.trim().length > 128) throw new Error('Provide a device name between 1 and 128 characters.');
			for (const [key, entry] of codes) if (entry.expiresAt <= now()) codes.delete(key);
			if (codes.size >= 20) throw new Error('Too many pending pairings. Wait for a code to expire before creating another.');
			const code = `crate-pair-${randomBytes(32).toString('hex')}`;
			// An encryption reset replaces every credential, so a code issued before it is void.
			const resetGeneration = readResetGeneration(database()).catch(() => undefined);
			const entry = { name: name.trim(), expiresAt: now() + lifetime, resetGeneration };
			codes.set(hash(code), entry);
			return { code, expiresAt: entry.expiresAt };
		},
		/** @param {unknown} code */
		async exchange(code) {
			if (typeof code !== 'string' || !codePattern.test(code)) return null;
			const key = hash(code);
			const entry = codes.get(key);
			// Claim synchronously before the first await: concurrent requests cannot
			// redeem a code twice. A failed exchange requires a fresh pairing code.
			codes.delete(key);
			if (!entry || entry.expiresAt <= now()) return null;
			const resetGeneration = await entry.resetGeneration;
			if (resetGeneration === undefined) return null;
			return issueLocalDevice(database(), entry.name, resetGeneration);
		},
	};
}

/** @typedef {ReturnType<typeof createPairing>} LocalPairing */
