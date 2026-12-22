import * as v from 'valibot';
import { isStoredReminderChange, storedChangeSchema } from './reminder-outbox-validation';
import type { PendingReminderChange } from './reminder-outbox-types';
import { privateStorage, REMINDER_OUTBOX_PREFIX } from '../private-storage';
import { isSha256Hex } from '../../../platform/validation';
import { isReminderOperationId } from '../../../protocol/reminder-operation';
import { sha256Hex } from '../../../platform/sha256';

const STORAGE_ERROR = 'Could not access pending changes on this device. Free up storage and try again.';
const CORRUPT_ERROR = 'Pending changes on this device could not be read. Keep this app open and try again.';

export interface ReminderOutboxStorage {
	load(): PendingReminderChange[];
	/** Reads one command's key; a damaged entry stays quarantined and reads as null. */
	get(operationId: string): PendingReminderChange | null;
	put(change: PendingReminderChange): void;
	remove(operationId: string): void;
	acceptsKey(key: string | null): boolean;
}

export interface QuarantinedReminderEntry {
	key: string;
	raw: string;
}

interface ReminderOutboxQuarantine {
	quarantined(): QuarantinedReminderEntry[];
	removeQuarantined(entries: QuarantinedReminderEntry[]): void;
}

interface StoredChange {
	version: 1;
	createdAt: number;
	change: PendingReminderChange;
}

function readStored(raw: string, operationId: string, folderPath: string): StoredChange {
	let stored: unknown;
	try { stored = JSON.parse(raw); } catch { throw new Error(CORRUPT_ERROR); }
	if (!v.is(storedChangeSchema, stored) || !isStoredReminderChange(stored.change, operationId, folderPath)) throw new Error(CORRUPT_ERROR);
	return stored as unknown as StoredChange;
}

function browserStorage(): Storage {
	try {
		if (typeof window.localStorage !== 'undefined') return privateStorage(window.localStorage);
	} catch { /* Access may be disabled by browser policy. */ }
	throw new Error(STORAGE_ERROR);
}

function storageKeys(storage: Storage): string[] {
	try {
		return Array.from({ length: storage.length }, (_, index) => storage.key(index))
			.filter((key): key is string => key !== null);
	} catch { throw new Error(STORAGE_ERROR); }
}

function recoverableEntries(storage: Storage, keys: string[], folderPath: string) {
	const valid: { key: string; stored: StoredChange }[] = [];
	const quarantined: QuarantinedReminderEntry[] = [];
	for (const key of keys) {
		let raw: string | null;
		try { raw = storage.getItem(key); } catch { throw new Error(STORAGE_ERROR); }
		if (raw === null) continue;
		try { valid.push({ key, stored: readStored(raw, key.slice(key.lastIndexOf(':') + 1), folderPath) }); }
		catch { quarantined.push({ key, raw }); }
	}
	return { valid, quarantined };
}

/** Quarantine in place: no copy, deletion, rewrite or extra quota is needed to preserve bytes. */
function quarantineStorage(storage: Storage, keys: () => string[], folderPath: string): ReminderOutboxQuarantine {
	return {
		quarantined: () => recoverableEntries(storage, keys(), folderPath).quarantined,
		removeQuarantined(entries) {
			const current = new Map(recoverableEntries(storage, keys(), folderPath).quarantined.map(entry => [entry.key, entry.raw]));
			for (const entry of entries) {
				// The user reviewed these exact bytes. A repaired or changed entry
				// from another tab must survive this stale removal request.
				if (current.get(entry.key) !== entry.raw) continue;
				try {
					if (storage.getItem(entry.key) === entry.raw) storage.removeItem(entry.key);
				} catch { throw new Error(STORAGE_ERROR); }
			}
		},
	};
}

async function credentialScope(authToken: string): Promise<string> {
	return `${REMINDER_OUTBOX_PREFIX}v1:${await sha256Hex(authToken)}:`;
}

async function outboxScope(authToken: string, folderPath: string): Promise<string> {
	return `${await credentialScope(authToken)}${encodeURIComponent(folderPath)}:`;
}

/** Any session's well-formed key for this folder. Recovery owns those of earlier sessions. */
function isFolderKey(key: string, folderPath: string): boolean {
	const parts = key.split(':');
	return parts.length === 5 && `${parts[0]}:` === REMINDER_OUTBOX_PREFIX && parts[1] === 'v1'
		&& isSha256Hex(parts[2]) && parts[3] === encodeURIComponent(folderPath);
}

/** One key per command prevents another tab from replacing an unrelated command. */
export async function createReminderOutboxStorage(authToken: string, folderPath: string): Promise<ReminderOutboxStorage & ReminderOutboxQuarantine> {
	const scope = await outboxScope(authToken, folderPath);
	const credential = await credentialScope(authToken);
	const storage = browserStorage();
	const keys = () => storageKeys(storage).filter(key => key.startsWith(scope));
	// Changes saved for another reminders folder, by this or an earlier session,
	// cannot be sent here, so they stay quarantined for export. Every key that
	// blocks an update is then shown here or in recovery.
	const quarantineKeys = () => storageKeys(storage).filter(key => key.startsWith(credential)
		|| key.startsWith(`${REMINDER_OUTBOX_PREFIX}v1:`) && !isFolderKey(key, folderPath));
	const read = (key: string) => {
		let raw: string | null;
		try { raw = storage.getItem(key); } catch { throw new Error(STORAGE_ERROR); }
		return raw === null ? null : readStored(raw, key.slice(scope.length), folderPath);
	};
	return {
		...quarantineStorage(storage, quarantineKeys, folderPath),
		load() {
			return recoverableEntries(storage, keys(), folderPath).valid.map(entry => entry.stored)
				.sort((a, b) => a.createdAt - b.createdAt)
				.map(entry => entry.change);
		},
		get(operationId) {
			let raw: string | null;
			try { raw = storage.getItem(scope + operationId); } catch { throw new Error(STORAGE_ERROR); }
			if (raw === null) return null;
			try { return readStored(raw, operationId, folderPath).change; } catch { return null; }
		},
		put(change) {
			if (!isStoredReminderChange(change, change.operationId, folderPath)) throw new Error(CORRUPT_ERROR);
			const key = scope + change.operationId;
			const existing = read(key);
			const canCorrect = existing?.change.status === 'failed' && !existing.change.ambiguous;
			if (existing && ((!canCorrect && (existing.change.body !== change.body || existing.change.path !== change.path
				|| existing.change.method !== change.method)) || (existing.change.ambiguous && !change.ambiguous))) {
				throw new Error('A pending change cannot be replaced before its earlier save is confirmed.');
			}
			const stored: StoredChange = { version: 1, createdAt: existing?.createdAt ?? Date.now(), change };
			try { storage.setItem(key, JSON.stringify(stored)); } catch { throw new Error(STORAGE_ERROR); }
		},
		remove(operationId) {
			if (!isReminderOperationId(operationId)) throw new Error(CORRUPT_ERROR);
			try { storage.removeItem(scope + operationId); } catch { throw new Error(STORAGE_ERROR); }
		},
		acceptsKey(key) { return key === null || key.startsWith(scope); },
	};
}

/** Recovery stays within this browser origin and the exact enrolled folder. */
export async function createReminderRecoveryStorage(authToken: string, folderPath: string) {
	const scope = await outboxScope(authToken, folderPath);
	const storage = browserStorage();
	const acceptsKey = (key: string | null) => key === null || isFolderKey(key, folderPath);
	const keys = () => storageKeys(storage).filter(key => acceptsKey(key) && !key.startsWith(scope));
	const entries = () => recoverableEntries(storage, keys(), folderPath).valid;
	return {
		...quarantineStorage(storage, keys, folderPath),
		acceptsKey,
		load() {
			return entries().sort((a, b) => a.stored.createdAt - b.stored.createdAt).map(entry => entry.stored.change);
		},
		// Call under the same Web Lock as sending. Each destination is durable
		// before its source disappears; a crash can leave safe duplicate receipts.
		adopt() {
			for (const { key, stored } of entries()) {
				const destination = scope + stored.change.operationId;
				const existing = storage.getItem(destination);
				if (existing !== null) {
					let current: PendingReminderChange;
					try { current = readStored(existing, stored.change.operationId, folderPath).change; }
					catch { continue; } // Keep both the damaged destination and healthy recovery source.
					if (current.body !== stored.change.body || current.path !== stored.change.path || current.method !== stored.change.method) {
						throw new Error('These saved changes have conflicting operation IDs. Export them before recovering.');
					}
				} else {
					try { storage.setItem(destination, JSON.stringify(stored)); } catch { throw new Error(STORAGE_ERROR); }
				}
				try { storage.removeItem(key); } catch { throw new Error(STORAGE_ERROR); }
			}
		},
	};
}

/** Only explicit logout clears data belonging to every old session. */
export function clearReminderOutbox(): void {
	const storage = browserStorage();
	for (const key of storageKeys(storage).filter(key => key.startsWith(REMINDER_OUTBOX_PREFIX))) {
		try { storage.removeItem(key); } catch { throw new Error(STORAGE_ERROR); }
	}
}

/** Check all retained sessions without reading private command bodies. */
export function hasUnsettledReminders(): boolean {
	return storageKeys(browserStorage()).some(key => key.startsWith(REMINDER_OUTBOX_PREFIX));
}
