import { resetReadingEncryption } from '../reading/session/encryption-lifecycle';
import { AUTH_TOKEN_KEY } from '../config';
import { READING_SESSION_KEY } from '../reading/session/session';
import { clearEncryptedReminderAttempts } from '../reminders/encrypted-reminder-attempts';
import { clearVaultKeys } from './encryption-keys';

/** Capture before any cleanup awaits; a new enrollment owns its own saved keys. */
export function captureEncryptionCleanupAuthority(): () => boolean {
	const reminders = window.localStorage.getItem(AUTH_TOKEN_KEY);
	const reading = window.localStorage.getItem(READING_SESSION_KEY);
	return () => {
		const currentReading = window.localStorage.getItem(READING_SESSION_KEY);
		const currentReminders = window.localStorage.getItem(AUTH_TOKEN_KEY);
		return (currentReminders === null || currentReminders === reminders) && (currentReading === null || currentReading === reading);
	};
}

export function clearEncryptionSessionMarkers(isCurrent: () => boolean): void {
	if (isCurrent()) resetReadingEncryption();
	if (!isCurrent()) return;
	for (const key of Object.keys(window.localStorage)) {
		if (key.startsWith('crate-encryption-session:') || key.startsWith('crate-encryption-unlocked:')) window.localStorage.removeItem(key);
	}
}

/** A broken attempt store must not prevent independent key removal. */
export async function clearPersistedEncryption(isCurrent: () => boolean): Promise<void> {
	const results = await Promise.allSettled([
		Promise.resolve().then(() => clearEncryptedReminderAttempts(isCurrent)),
		Promise.resolve().then(() => clearVaultKeys(isCurrent)),
	]);
	if (results.some(result => result.status === 'rejected')) throw new Error('Encrypted data or keys could not be removed. Clear this site’s data in browser settings.');
}
