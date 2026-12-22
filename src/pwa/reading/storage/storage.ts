import { decodeReadingValue, encodeReadingValue, forgetEncryptionChecks } from './private-storage';
import type { PendingReading } from '../outbox';
import { isPendingReading, isReadingDraft } from './storage-validation';
import { downloadJson } from '../../storage/download';
import { abortTransaction } from '../../storage/abort-transaction';
import { clearSessionStore } from '../../storage/clear-session-store';
import { readingDatabase, readReadingValue, writeReadingValue } from './database';
import { assertReadingSession, READING_CHANGED_EVENT, READING_SESSION_KEY, type ReadingSession } from '../session/session';
import { readingKeys, readingKeyRange, isArticleImageReadingKey, isArticleItemReadingKey } from './storage-keys';
import { exportWrappedLocalKeys } from '../../encryption/encryption-keys';

export { readReadingArticle, removeEarlierSessionCopies, cacheReadingArticle, removeReadingArticle, readOfflineReadingItems, offlineReadingImagePaths, readOfflineReadingImage, type ReadingCache, type OfflineReadingImages } from './cache';

// Feature callers use these scoped operations; database keys remain inside storage.
interface ReadingDraft { url: string }
interface ReadingAttempt { requestHash: string; body: string; generation?: number; rejected?: true }

async function readDraft(key: string): Promise<ReadingDraft | undefined> {
	const value = await readReadingValue(key);
	if (value === undefined) return undefined;
	if (!isReadingDraft(value)) throw new Error('The saved Reading draft could not be read. Export your Reading data before changing browser storage.');
	return value;
}

export function readReadingDraft(session: ReadingSession): Promise<ReadingDraft | undefined> {
	return readDraft(readingKeys.draft(session.id));
}
export function saveReadingDraft(session: ReadingSession, draft: ReadingDraft): Promise<void> {
	return writeReadingValue(readingKeys.draft(session.id), draft, session);
}
export function readReadingShare(id: string): Promise<ReadingDraft | undefined> {
	return readDraft(readingKeys.share(id));
}
/** The most recently staged share, for a page that lost its `?share=` parameter,
 * for example to an enrollment link. Unreadable shares stay for export. */
export async function newestReadingShare(): Promise<{ id: string; url: string } | undefined> {
	const db = await readingDatabase();
	let newest: { id: string; url: string; savedAt: number } | undefined;
	for (const key of await db.getAllKeys('values', readingKeyRange(readingKeys.share('')))) {
		const share: (ReadingDraft & { savedAt?: unknown }) | undefined = await readDraft(key).catch(() => undefined);
		const savedAt = typeof share?.savedAt === 'number' ? share.savedAt : 0;
		if (share && (!newest || savedAt > newest.savedAt)) newest = { id: key.slice(readingKeys.share('').length), url: share.url, savedAt };
	}
	return newest && { id: newest.id, url: newest.url };
}
export function removeReadingShare(session: ReadingSession, id: string): Promise<void> {
	return writeReadingValue(readingKeys.share(id), null, session);
}
export function savePendingReading(session: ReadingSession, pending: PendingReading[]): Promise<void> {
	return writeReadingValue(readingKeys.pending(session.id), pending, session);
}
export function readReadingAttempt(session: ReadingSession, id: string): Promise<unknown> {
	return readReadingValue(`${readingKeys.attemptPrefix(session.id)}${id}`);
}
export function writeReadingAttempt(session: ReadingSession, id: string, attempt: ReadingAttempt): Promise<void> {
	return writeReadingValue(`${readingKeys.attemptPrefix(session.id)}${id}`, attempt, session);
}

export async function hasEarlierReadingChanges(sessionId?: string): Promise<boolean> {
	const db = await readingDatabase();
	for (const key of await db.getAllKeys('values', readingKeyRange(readingKeys.pending('')))) {
		if (sessionId !== undefined && key === readingKeys.pending(sessionId)) continue;
		let value: unknown;
		try { value = decodeReadingValue(key, await db.get('values', key)); } catch { return true; }
		if (!Array.isArray(value) || value.length) return true;
	}
	return false;
}
/** Queues from earlier sign-ins, as exported for review. Their receipts belong to an
 * earlier credential, so they can never be confirmed by this one. */
export async function earlierReadingChanges(sessionId?: string): Promise<Array<[string, unknown]>> {
	const db = await readingDatabase();
	const changes: Array<[string, unknown]> = [];
	for (const key of await db.getAllKeys('values', readingKeyRange(readingKeys.pending('')))) {
		if (sessionId !== undefined && key === readingKeys.pending(sessionId)) continue;
		let value: unknown;
		try { value = await readReadingValue(key); } catch { value = await db.get('values', key); }
		changes.push([key, value]);
	}
	return changes;
}
/** Removes earlier queues only while they still match the reviewed export, with
 * the exact request bodies saved for retrying them. */
export function removeEarlierReadingChanges(sessionId: string | undefined, reviewed: string): Promise<boolean> {
	return readingLock(async () => {
		const changes = await earlierReadingChanges(sessionId);
		if (JSON.stringify(changes) !== reviewed) return false;
		const db = await readingDatabase(), tx = db.transaction('values', 'readwrite');
		const attempts = changes.map(([key]) => readingKeys.attemptPrefix(key.slice(readingKeys.pending('').length)));
		try {
			for (const [key] of changes) await tx.store.delete(key);
			for (const prefix of attempts) await tx.store.delete(readingKeyRange(prefix));
			await tx.done;
		} catch (error) { await abortTransaction(tx); throw error; }
		return true;
	});
}
export async function pendingReading(session: ReadingSession): Promise<PendingReading[]> {
	const stored = await readReadingValue(readingKeys.pending(session.id));
	const data = stored === undefined ? [] : stored;
	const ids = new Set<string>();
	if (!Array.isArray(data) || !data.every((op: unknown): op is PendingReading => {
		if (!isPendingReading(op, session.id) || ids.has(op.id)) return false;
		ids.add(op.id); return true;
	})) throw new Error('Pending Reading changes could not be read. Export your Reading data before changing browser storage.');
	return data;
}
/** Moves captures that earlier sign-ins to this Reading folder never sent into this
 * session's queue. Without a body a capture has no operation ID or receipt, so sending
 * it now cannot repeat a write. Sent and other changes stay for review and export. */
export function adoptEarlierReadingCaptures(session: ReadingSession): Promise<void> {
	// Session IDs end with the folder generation, which changes with the folder.
	const own = readingKeys.pending(session.id);
	const sameFolder = (key: string) => key !== own && key.startsWith(readingKeys.pending('reminders:')) && key.endsWith(`:${session.generation}`);
	return readingLock(async () => {
		const db = await readingDatabase();
		const earlier = (await db.getAllKeys('values', readingKeyRange(readingKeys.pending('reminders:')))).filter(sameFolder);
		if (!earlier.length) return;
		const queue = await pendingReading(session);
		const remaining = new Map<string, PendingReading[]>();
		for (const key of earlier) {
			const sessionId = key.slice(readingKeys.pending('').length);
			let value: unknown;
			try { value = await readReadingValue(key); } catch { continue; }
			if (!Array.isArray(value) || !value.every((op: unknown) => isPendingReading(op, sessionId))) continue;
			const kept = value.filter(op => {
				if (op.action !== 'capture' || op.body !== undefined || op.error !== undefined || op.review || queue.length >= 200) return true;
				queue.push({ ...op, sessionId: session.id });
				return false;
			});
			if (kept.length !== value.length) remaining.set(key, kept);
		}
		if (!remaining.size) return;
		assertReadingSession(session);
		// One transaction, so a capture is never in both queues or in neither.
		const tx = db.transaction('values', 'readwrite');
		try {
			await forgetEncryptionChecks(tx.store);
			await tx.store.put(encodeReadingValue(own, queue), own);
			for (const [key, kept] of remaining) {
				if (kept.length) await tx.store.put(encodeReadingValue(key, kept), key);
				else await tx.store.delete(key);
			}
			await tx.done;
		} catch (error) { await abortTransaction(tx); throw error; }
	});
}
export async function readingLock<T>(action: () => Promise<T>): Promise<T> {
	if (!navigator.locks) throw new Error('This browser cannot safely send Reading changes. Use a current Safari, Chrome, or Firefox.');
	return navigator.locks.request('crate-reading-mutations-v1', action);
}
export async function readingDrainLock<T>(action: () => Promise<T>): Promise<T> {
	if (!navigator.locks) throw new Error('This browser cannot safely send Reading changes. Use a current Safari, Chrome, or Firefox.');
	return navigator.locks.request('crate-reading-drain-v1', action);
}
export async function clearReadingData(isCurrent: () => boolean = () => true): Promise<void> {
	if (!isCurrent()) return;
	window.localStorage.removeItem(READING_SESSION_KEY);
	window.dispatchEvent(new Event(READING_CHANGED_EVENT));
	// Serialize with in-flight cache writes. Credential checks stop later completions.
	const db = await readingDatabase();
	const signedOut = () => isCurrent() && window.localStorage.getItem(READING_SESSION_KEY) === null;
	if (await clearSessionStore(db, 'values', signedOut)) window.dispatchEvent(new Event(READING_CHANGED_EVENT));
}
export async function exportReadingData(): Promise<void> {
	const db = await readingDatabase();
	const data: Record<string, unknown> = {}, unreadable: string[] = [];
	for (const key of await db.getAllKeys('values')) {
		// Offline images are copies of vault files the server keeps, and items repeat their copy's.
		if (key === 'share-key' || key === 'share-key-id' || isArticleImageReadingKey(key) || isArticleItemReadingKey(key)
			|| key.startsWith(readingKeys.encryptionCheck(''))) continue;
		const raw = await db.get('values', key);
		try { data[key] = await readReadingValue(key); }
		catch { data[key] = raw; unreadable.push(key); }
	}
	// Export healthy records as readable recovery data and preserve opaque damaged
	// records alongside their wrapped local keys. Never silently omit queued work.
	let wrappedKeys: unknown[] = [];
	try { wrappedKeys = await exportWrappedLocalKeys(); } catch { unreadable.push('encryption-keys'); }
	downloadJson('crate-reading-recovery.json', { format: 1, origin: location.origin, data, wrappedKeys, unreadable });
}

/** Drop ciphertext attempts only after their durable semantic commands settled.
 * The caller holds readingLock, which also serializes edits from other tabs. */
export async function pruneReadingAttempts(session: ReadingSession): Promise<void> {
	const pending = await pendingReading(session);
	const retained = new Set(pending.flatMap(op => {
		if (!op.body) return [];
		try { const body = JSON.parse(op.body) as { operationId?: unknown }; return typeof body.operationId === 'string' ? [body.operationId] : []; } catch { throw new Error('Pending Reading change needs recovery.'); }
	}));
	const db = await readingDatabase(); assertReadingSession(session);
	const prefix = readingKeys.attemptPrefix(session.id), tx = db.transaction('values', 'readwrite');
	try {
		for (const key of await tx.store.getAllKeys(readingKeyRange(prefix))) if (!retained.has(key.slice(prefix.length))) await tx.store.delete(key);
		assertReadingSession(session); await tx.done;
	} catch (error) { await abortTransaction(tx); throw error; }
}
