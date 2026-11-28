import { decodeBase64Url } from './encoding';
import type { EncryptionSecret } from './envelope';
import { encodeBase32 } from '../protocol/encrypted-path';

/** Derives the key that hashes Reading search terms. Only clients holding the vault key can. */
export async function deriveReadingSearchKey(vaultId: string, secret: EncryptionSecret): Promise<CryptoKey> {
	const raw = decodeBase64Url(secret.secret, 32);
	try {
		const material = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
		return await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(vaultId),
			info: new TextEncoder().encode('crate-e2ee-v1/reading-search') }, material, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
	} finally { raw.fill(0); }
}

/** A term's server form: 60 bits of its HMAC, as 12 base32 characters. */
export async function hashReadingTerm(key: CryptoKey, term: string): Promise<string> {
	const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`crate-reading-term-v1\0${term}`));
	return encodeBase32(new Uint8Array(mac, 0, 8)).slice(0, 12);
}

export const isHashedReadingTerm = (value: unknown): value is string => typeof value === 'string' && /^[a-z2-7]{12}$/.test(value);
