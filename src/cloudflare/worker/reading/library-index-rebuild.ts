import { MAX_READING_BYTES } from '@/reading/core/model';
import { MAX_ENCRYPTED_NOTE_DOWNLOAD_BYTES } from '@/encryption/file-inventory';
import type { ReadingPolicy } from '@/protocol/reading-policy';
import { fileFolderArgs } from '../sync/file-identity';
import type { Env } from '../types';
import { isReadingNotePath, readingIndexScope, readingIndexStatements, removedRowStatements, type ReadingFileChange } from './library-index';

/** Notes each rebuild step reads and indexes. */
const REBUILD_PAGE = 25;
/** Bytes one rebuild step reads, so up to 25 notes of up to 4 MB stay within Worker memory. */
const REBUILD_BYTES = 16 * 1024 * 1024;

export interface StoredReadingFile { path: string; storageKey: string; hash: string; size: number }
/** `rebuilt` marks a call that indexed files, which can queue article extraction. `waiting`
 * means the day's rebuild writes are spent; the next step runs at `retryAt`. */
export type ReadingIndexState = { state: 'complete' | 'pending' | 'unavailable'; rebuilt?: boolean } | { state: 'waiting'; retryAt: number; rebuilt?: undefined };

/** `day` and `rows` count the rows rebuild steps wrote on one UTC day; `changed` and `epoch`
 * make the library revision (`readingRevision`). */
export interface ReadingIndexRow { scope: string | null; cursor: string | null; day?: number | null; rows?: number | null; changed?: number; epoch?: number }
export const readingIndexStatement = (db: D1Database) => db.prepare(`SELECT index_scope AS scope, index_cursor AS cursor, index_day AS day, index_rows AS rows,
    changed, epoch FROM reading_policy WHERE id = 1`);
/** The library revision clients compare and ask changes since: `<epoch>.<changed>`. */
export const readingRevision = (index: Pick<ReadingIndexRow, 'changed' | 'epoch'> | null) => `${index?.epoch ?? 0}.${index?.changed ?? 0}`;

/** The state of an index row that is complete for `current`, or null when it must be (re)built. */
export function completeReadingIndex(current: ReadingPolicy, index: ReadingIndexRow | null): ReadingIndexState | null {
	return index?.scope === readingIndexScope(current) && index.cursor === null
		? { state: 'complete' } : null;
}

/** Rows each rebuild step checks; unchanged rows cost a read and no write. */
const RECONCILE_PAGE = 500;
/** Rows rebuild steps may write in one UTC day, so a large first import or a new folder leaves
 * the free plan's 100,000 daily writes room for sync. */
export const READING_REBUILD_DAILY_ROWS = 50_000;
const DAY_MS = 86_400_000;
const formatOf = (scope: string | null | undefined) => scope?.split('\n')[2];

/** The index state for `current`. While the index is incomplete, each call takes one step,
 * starting from `cursor`:
 * - `wipe:<id>` (a new index format) removes every row, then the files are indexed again;
 * - `rows:<id>` removes rows whose file is gone or outside the folder;
 * - `files:<path>` indexes each file in the folder whose row does not name its current
 *   revision, reading only those notes from R2.
 * A restore, a new folder or a commit whose bytes the writer could not see keeps every row
 * that still names its file, so an unchanged library is checked without writes. A failed read
 * keeps the position and reports `unavailable`. `loaded` is the index row when the caller
 * already read it in a batch. In an encrypted vault each note's card is read from the public
 * data stored with it. */
export async function ensureReadingIndex(env: Env, current: ReadingPolicy, readBytes: (file: StoredReadingFile) => Promise<ArrayBuffer>, loaded?: ReadingIndexRow | null, encrypted = false, now = Date.now()): Promise<ReadingIndexState> {
	const db = env.DB, scope = readingIndexScope(current);
	const index = loaded !== undefined ? loaded : await readingIndexStatement(db).first<ReadingIndexRow>();
	const complete = completeReadingIndex(current, index);
	if (complete) return complete;
	const today = Math.floor(now / DAY_MS);
	if (index?.day === today && (index.rows ?? 0) >= READING_REBUILD_DAILY_ROWS) return { state: 'waiting', retryAt: (today + 1) * DAY_MS };
	const position = index?.scope === scope && index.cursor ? index.cursor
		: formatOf(index?.scope) === formatOf(scope) || !index?.scope ? 'rows:0' : 'wipe:0';
	const split = position.indexOf(':'), phase = position.slice(0, split);
	let after = position.slice(split + 1), next: string | null, state: 'complete' | 'pending' | 'unavailable' = 'pending';
	const statements: D1PreparedStatement[] = [];
	if (phase === 'wipe' || phase === 'rows') {
		const { results } = await db.prepare(`SELECT i.id, i.item_id, i.path, f.storage_key AS file FROM reading_items i
      LEFT JOIN files f ON f.portable_path = i.portable_path AND f.path = i.path WHERE i.id > ? ORDER BY i.id LIMIT ${RECONCILE_PAGE}`)
			.bind(Number(after)).all<{ id: number; item_id: string | null; path: string; file: string | null }>();
		const gone = phase === 'wipe' ? results : results.filter(row => row.file === null || !isReadingNotePath(row.path, current.folder_path));
		statements.push(...removedRowStatements(db, gone));
		next = results.length < RECONCILE_PAGE ? 'files:' : `${phase}:${results.at(-1)!.id}`;
		after = '';
	} else next = position;
	// Once the rows are checked, the same step starts on the files, so a small library is rebuilt
	// in one call. After a wipe in the same step, every file is indexed again.
	const wiped = phase === 'wipe';
	if (next === 'files:' || phase === 'files') {
		// Only notes are indexed, so saved images and other files never take a step. LIKE matches
		// `.md` in any letter case, as `isReadingNotePath` does. The cursor is the walk's only lower
		// bound: beside the folder's own, SQLite seeks to the folder's start and reads every file
		// the earlier steps walked.
		const [folderStart, folderEnd, pathStart, pathEnd] = fileFolderArgs(current.folder_path);
		const { results } = await db.prepare(`SELECT f.path, f.portable_path, f.hash, f.size, f.storage_key, i.storage_key AS indexed, i.path AS indexed_path
      FROM (SELECT path, portable_path, hash, size, storage_key FROM files WHERE portable_path > ? AND portable_path < ? AND path >= ? AND path < ? AND path LIKE '%.md'
        ORDER BY portable_path LIMIT ${RECONCILE_PAGE}) f
      LEFT JOIN reading_items i ON i.portable_path = f.portable_path ORDER BY f.portable_path`).bind(after || folderStart, folderEnd, pathStart, pathEnd)
			.all<{ path: string; portable_path: string; hash: string; size: number; storage_key: string; indexed: string | null; indexed_path: string | null }>();
		const changes: ReadingFileChange[] = [];
		let cursor = after, unavailable = false, stopped = false, read = 0;
		for (const file of results) {
			if (isReadingNotePath(file.path, current.folder_path) && (wiped || file.indexed !== file.storage_key || file.indexed_path !== file.path)) {
				// The next step continues from here once this one's bytes are released.
				if (changes.length >= REBUILD_PAGE) { stopped = true; break; }
				const change: ReadingFileChange = { path: file.path, storageKey: file.storage_key, hash: file.hash, size: file.size };
				// An encrypted note is read for the card its upload carried.
				if (file.size <= (encrypted ? MAX_ENCRYPTED_NOTE_DOWNLOAD_BYTES : MAX_READING_BYTES)) {
					if (changes.length && read + file.size > REBUILD_BYTES) { stopped = true; break; }
					read += file.size;
					try { change.content = await readBytes({ path: file.path, storageKey: file.storage_key, hash: file.hash, size: file.size }); }
					catch { unavailable = true; break; }
				}
				changes.push(change);
			}
			cursor = file.portable_path;
		}
		statements.push(...await readingIndexStatements(db, changes, { policy: current, encrypted }));
		next = !unavailable && !stopped && results.length < RECONCILE_PAGE ? null : `files:${cursor}`;
		if (unavailable) state = 'unavailable';
	}
	if (next === null) state = 'complete';
	// A step that changed rows starts a new epoch: the changelog does not list its changes.
	const results = await db.batch([
		...statements,
		db.prepare('UPDATE reading_policy SET index_scope = ?, index_cursor = ?, epoch = epoch + ? WHERE id = 1').bind(scope, next, statements.length ? 1 : 0),
	]);
	const written = results.reduce((sum: number, result) => sum + ((result as { meta?: { rows_written?: number } }).meta?.rows_written ?? 0), 0);
	await db.prepare('UPDATE reading_policy SET index_rows = CASE WHEN index_day IS ? THEN index_rows + ? ELSE ? END, index_day = ? WHERE id = 1')
		.bind(today, written, written, today).run();
	return { state, rebuilt: true };
}
