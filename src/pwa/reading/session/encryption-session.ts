import { rememberEncryptionUnlock } from '../../encryption/encryption-onboarding';
import { onReadingEncryptionReset } from './encryption-lifecycle';
import { crateRequestHeaders } from '../../connection/request-headers';
import { ENCRYPTION_GENERATION_HEADER, ENCRYPTION_VAULT_HEADER } from '@/encryption/server-state';
import { loadEncryptionState, loadVaultKeys, assertEncryptionActive, EncryptionVerificationUnavailableError, ENCRYPTION_CHECK_TIMEOUT_MS } from '../../encryption/encryption-verification';
import type { EncryptionServerState } from '@/encryption/server-state';
import { unlockLocalState, type FeatureKeys } from '../../encryption/encryption-keys';
import { abortTransaction } from '../../storage/abort-transaction';
import { lockReadingStorage, unlockReadingStorage, encodeReadingValue, forgetPlaintextReadingFound, plaintextReadingFound } from '../storage/private-storage';
import { assertReadingSession, isReadingSessionCurrent, type ReadingSession } from './session';
import { readingDatabase } from '../storage/database';
import { isSessionReadingKey, readingKeyRange, readingKeys } from '@/pwa/reading/storage/storage-keys';
import { rememberRecoveryKey } from '../../encryption/web-app-unlock';

let pending: { identity: string; promise: Promise<FeatureKeys | null> } | undefined;
let currentKeys: FeatureKeys | null = null;
let expected: EncryptionServerState | null = null;
let verifiedIdentity: string | undefined;
onReadingEncryptionReset(() => {
	pending = undefined; currentKeys = null; expected = null; verifiedIdentity = undefined;
	lockReadingStorage();
});
export function readingEncryptionHeaders(): Record<string, string> {
	return expected ? { [ENCRYPTION_VAULT_HEADER]: expected.vaultId, [ENCRYPTION_GENERATION_HEADER]: String(expected.generation) } : {};
}
/** `beforePlaintextBody` verifies a cached plaintext verdict again before a request
 * sends plaintext. Reads reuse it: the server answers 428 once encryption is on. */
export function prepareReadingEncryption(session: ReadingSession, refresh = false, beforePlaintextBody = false): Promise<FeatureKeys | null> {
	assertReadingSession(session);
	const identity = JSON.stringify([session.token, session.id, session.generation, session.folderPath]);
	if (refresh || beforePlaintextBody && !currentKeys && verifiedIdentity === identity) pending = undefined;
	if (pending?.identity === identity) return pending.promise;
	const current = () => isReadingSessionCurrent(session) && pending?.promise === work;
	const work = (async () => {
		const verified = await loadEncryptionState({ token: session.token, purpose: 'reading', current,
			request: () => window.fetch('/reading/encryption', { cache: 'no-store', signal: AbortSignal.timeout(ENCRYPTION_CHECK_TIMEOUT_MS), headers: crateRequestHeaders(session.token) }) });
		const state = verified?.state ?? null;
		expected = state;
		if (!state) { verifiedIdentity = identity; currentKeys = null; lockReadingStorage(false); return null; }
		if (!currentKeys) lockReadingStorage();
		assertEncryptionActive(state);
		const keys = await loadVaultKeys(verified!, session.folderPath, current);
		const local = await unlockLocalState(keys, 'reading');
		if (!current()) { local.destroy(); throw new Error('Reading sign-in changed.'); }
		unlockReadingStorage(local);
		// All this session's plaintext records migrate atomically before hydration. Never
		// reinterpret another session's unreadable records or silently discard them.
		const db = await readingDatabase();
		if (!current()) throw new Error('Reading sign-in changed.');
		const tx = db.transaction('values', 'readwrite');
		try {
			// A store checked since its last plaintext write reads only shares, which the
			// service worker writes without this key. Otherwise every value of the session is
			// read, including offline images.
			const check = readingKeys.encryptionCheck(session.id);
			const found = plaintextReadingFound();
			const checked = !found && await tx.store.get(check) === 1;
			const keys = checked ? await tx.store.getAllKeys(readingKeyRange(readingKeys.share('')))
				: (await tx.store.getAllKeys()).filter(key => isSessionReadingKey(key, session.id));
			for (const key of keys) {
				const value = await tx.store.get(key);
				if (!(value && typeof value === 'object' && 'encryptedReading' in value)) await tx.store.put(encodeReadingValue(key, value), key);
			}
			if (!checked) await tx.store.put(1, check);
			if (!current()) throw new Error('Reading sign-in changed.');
			await tx.done;
			if (found) forgetPlaintextReadingFound();
		} catch (error) { await abortTransaction(tx); throw error; }
		if (!current()) throw new Error('Reading sign-in changed.');
		rememberEncryptionUnlock(state.vaultId);
		verifiedIdentity = identity;
		currentKeys = keys;
		return currentKeys;
	})().catch(error => {
		if (current()) {
			// An unanswered check (network or server error) must not revoke this
			// session's verified local access.
			// The request still fails, so no unverified plaintext reaches the server.
			// Reminders deliberately lock instead (see reminders/encryption-session.ts).
			if (!(error instanceof EncryptionVerificationUnavailableError) || verifiedIdentity !== identity) {
				// Without encryption evidence the plaintext offline copy stays readable, never writable.
				lockReadingStorage(true, error instanceof Error ? error.message : undefined, error instanceof EncryptionVerificationUnavailableError && error.offlineCopy);
				currentKeys = null; verifiedIdentity = undefined;
			}
			pending = undefined;
		}
		throw error;
	});
	pending = { identity, promise: work };
	return work;
}
export async function unlockReadingWithCode(code: string, session: ReadingSession): Promise<void> {
	if (!expected) throw new Error('Verify the Reading connection first.');
	const state = expected;
	await rememberRecoveryKey(code, state, () => isReadingSessionCurrent(session) && expected === state);
	location.reload();
}
export function readingEncryptionKeys(): FeatureKeys | null { return currentKeys; }
/** Notes carry plaintext paths; an encrypted session names its folder by its tag. */
export function readingNoteFolder(session: ReadingSession): string { return currentKeys?.folderPath ?? session.folderPath; }
