import { isRecord, isSha256Hex } from '../../platform/validation';
import { isOptionalDescriptor, isStorageId, isSyncDate, isSyncPath, isSyncRevision, isSyncSequence, parseSyncFiles } from '../../protocol/sync-validation';
import type { ChangesResponse, CheckResponse, FileEntry, FileManifest, FileMetadataResponse } from '../../protocol/sync-types';
import { assertPortablePathNames, assertPortablePaths } from '../../protocol/portable-path';
import { createPathRecord } from '../../protocol/path-record';
import type { WorkerApiHttpClient } from './http';

const invalid = (): never => { throw new Error('Invalid or unsupported sync response. Sync stopped before applying remote state.'); };
const optionalBoolean = (value: unknown): value is boolean | undefined => value === undefined || typeof value === 'boolean';

/** The server's changelog ends before this device's cursor, so it lost history, as after
 * a restore from an older backup. This device's baselines describe a newer server state. */
export class ServerBehindError extends Error {
	constructor() {
		super('The server is behind this device, as after a restore from a backup.');
		this.name = 'ServerBehindError';
	}
}

export function parseManifestPage(value: unknown): FileManifest & { lastSeq: number; snapshotSeq: number; hasMore: boolean } {
	if (!isRecord(value) || value.version !== 1 || !isSyncSequence(value.lastSeq) || !isSyncSequence(value.snapshotSeq)
		|| typeof value.hasMore !== 'boolean' || value.snapshotSeq > value.lastSeq) return invalid();
	const files = parseSyncFiles(value.files);
	if (value.hasMore && (!isSyncPath(value.nextCursor) || !Object.prototype.hasOwnProperty.call(files, value.nextCursor))) return invalid();
	if (!value.hasMore && value.nextCursor !== undefined) return invalid();
	return { version: 1, files, lastSeq: value.lastSeq, snapshotSeq: value.snapshotSeq, hasMore: value.hasMore,
		...(value.hasMore ? { nextCursor: value.nextCursor as string } : {}) };
}

/** Metadata of up to `BATCH_DOWNLOAD_MAX_FILES` server paths, as stored (still encrypted
 * in an encrypted vault). */
export async function requestFileMetadata(http: WorkerApiHttpClient, paths: string[]): Promise<FileMetadataResponse> {
	return parseFileMetadata(await http.requestJson<unknown>('/sync/metadata', {
		method: 'POST', body: JSON.stringify({ paths: [...new Set(paths)] }),
	}), paths);
}

export function parseFileMetadata(value: unknown, requested: string[]): FileMetadataResponse {
	if (!isRecord(value)) return invalid();
	const files = parseSyncFiles(value.files);
	if (Object.keys(files).some(path => !requested.includes(path))) return invalid();
	return { files };
}

export function parseChanges(value: unknown, since: number): ChangesResponse {
	if (!isRecord(value) || !Array.isArray(value.changes) || value.changes.length > 5000
		|| !isSyncSequence(value.lastSeq) || typeof value.hasMore !== 'boolean' || !optionalBoolean(value.cursorExpired)) return invalid();
	if (value.lastSeq < since) throw new ServerBehindError();
	let previous = since;
	const changes: ChangesResponse['changes'] = [];
	for (const change of value.changes) {
		if (!isRecord(change) || !isSyncSequence(change.seq) || change.seq <= previous || change.seq > value.lastSeq
			|| !isSyncPath(change.path) || !isSyncSequence(change.size) || !isSyncDate(change.created_at)
			|| !['put', 'delete'].includes(String(change.action))
			|| !(isSha256Hex(change.hash) || change.action === 'delete' && change.hash === '')
			|| !isSyncRevision(change.revision) || !isOptionalDescriptor(change.descriptor)) return invalid();
		changes.push({ seq: change.seq, path: change.path, action: change.action as 'put' | 'delete', hash: change.hash,
			size: change.size, created_at: change.created_at, revision: change.revision,
			...(change.descriptor === undefined ? {} : { descriptor: change.descriptor }) });
		previous = change.seq;
	}
	if (value.hasMore && !changes.length || !value.cursorExpired && !value.hasMore && previous !== value.lastSeq) return invalid();
	return { changes, lastSeq: value.lastSeq, hasMore: value.hasMore, ...(value.cursorExpired === undefined ? {} : { cursorExpired: value.cursorExpired }) };
}

export async function requestChangesCheck(http: WorkerApiHttpClient, since: number): Promise<CheckResponse> {
	return parseChangesCheck(await http.requestJson<unknown>(`/sync/check?since=${since}`), since);
}

export function parseChangesCheck(value: unknown, since: number): CheckResponse {
	if (!isRecord(value) || !isSyncSequence(value.lastSeq) || typeof value.hasChanges !== 'boolean'
		|| !optionalBoolean(value.cursorExpired) || value.hasChanges !== (value.lastSeq > since)
		|| !isStorageId(value.storageId)) return invalid();
	const storageId = { storageId: value.storageId };
	// A server behind this cursor cannot continue it; the sync this starts finds out why.
	if (value.lastSeq < since) return { lastSeq: value.lastSeq, hasChanges: false, cursorExpired: true, ...storageId };
	return { lastSeq: value.lastSeq, hasChanges: value.hasChanges, ...(value.cursorExpired === undefined ? {} : { cursorExpired: value.cursorExpired }), ...storageId };
}

type JsonReader = Pick<WorkerApiHttpClient, 'requestJson'>;

/** Changelog entries after `since`, with the paths the server stored (wire paths in an encrypted vault). */
export async function readRawChanges(http: JsonReader, since: number): Promise<ChangesResponse> {
	const response = parseChanges(await http.requestJson<unknown>(`/sync/changes?since=${since}`), since);
	assertPortablePathNames(response.changes.map(change => change.path));
	return response;
}

/** The manifest as the server stores it, at one snapshot: every page comes from the first
 * page's snapshot, then the changelog since that snapshot is replayed, so the result matches
 * one changelog position. Any sign of an inconsistent read fails instead of returning a
 * partial manifest, because a missing entry would look like a remote delete. */
export async function readRawManifest(http: JsonReader): Promise<{ files: Record<string, FileEntry>; lastSeq: number }> {
	const files = createPathRecord<FileEntry>();
	let after: string | undefined;
	let snapshotSeq: number | undefined;
	let lastSeq = 0;
	const cursors = new Set<string>();
	while (true) {
		const params = new URLSearchParams({ limit: '2000' });
		if (after) params.set('after', after);
		if (snapshotSeq !== undefined) params.set('snapshotSeq', String(snapshotSeq));
		const page = parseManifestPage(await http.requestJson<unknown>(`/sync/manifest?${params.toString()}`));
		if (snapshotSeq !== undefined && page.snapshotSeq !== snapshotSeq) throw new Error('Remote manifest snapshot changed during pagination');
		if (Object.keys(page.files).some(path => Object.prototype.hasOwnProperty.call(files, path))) throw new Error('Remote manifest repeated a file during pagination');
		Object.assign(files, page.files);
		lastSeq = page.lastSeq ?? lastSeq;
		snapshotSeq ??= page.snapshotSeq ?? page.lastSeq ?? 0;
		if (!page.hasMore) break;
		if (!page.nextCursor || cursors.has(page.nextCursor)) {
			throw new Error('Remote manifest pagination did not advance');
		}
		after = page.nextCursor;
		cursors.add(after);
	}

	let changeCursor = snapshotSeq ?? lastSeq;
	while (true) {
		const changes = await readRawChanges(http, changeCursor);
		if (changes.cursorExpired) throw new Error('Remote manifest changed too quickly to load safely');
		for (const change of changes.changes) {
			if (change.action === 'delete') {
				delete files[change.path];
			} else {
				files[change.path] = {
					hash: change.hash,
					revision: change.revision,
					size: change.size,
					modified: change.created_at,
				};
			}
		}
		lastSeq = changes.lastSeq;
		if (!changes.hasMore || changes.changes.length === 0) break;
		changeCursor = changes.changes.at(-1)?.seq ?? changeCursor;
	}

	assertPortablePaths(Object.keys(files));
	return { files, lastSeq };
}
