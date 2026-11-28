import { describe, expect, it } from 'vitest';
import { parseChanges, parseChangesCheck, parseFileMetadata, parseManifestPage, ServerBehindError } from './read-contracts';
import { parseFileVersions } from './file-versions-contract';

const entry = { hash: 'a'.repeat(64), size: 5, modified: '2026-09-09 12:00:00', revision: 'opaque revision/with space' };
const page = { version: 1, files: { 'note.md': entry }, lastSeq: 1, snapshotSeq: 1, hasMore: false };
const change = { seq: 1, path: 'note.md', action: 'put', hash: entry.hash, size: 5, created_at: entry.modified, revision: entry.revision };
describe('authoritative read contracts', () => {
	it.each([undefined, null, [], 'files', 1])('rejects an invalid file map %s instead of treating it as empty', files => {
		expect(() => parseManifestPage({ ...page, files })).toThrow();
		expect(() => parseFileMetadata({ files }, ['note.md'])).toThrow();
	});
	it.each([{ hash: '' }, { size: 'damaged' }, { size: -1 }, { size: Infinity }, { modified: '2026-02-30' }, { modified: 'today' }, { revision: null }, { revision: '' }])('rejects the whole response for a damaged member %j', patch => {
		const files = { 'good.md': entry, 'bad.md': { ...entry, ...patch } };
		expect(() => parseManifestPage({ ...page, files })).toThrow();
		expect(() => parseFileMetadata({ files }, ['good.md', 'bad.md'])).toThrow();
	});
	it.each([{ version: 2 }, { lastSeq: -1 }, { snapshotSeq: 2 }, { hasMore: true }, { nextCursor: 'note.md' }])('rejects incompatible or incomplete manifest framing %j', patch => {
		expect(() => parseManifestPage({ ...page, ...patch })).toThrow();
	});
	it('accepts a valid empty manifest and refuses unsolicited targeted records', () => {
		expect(parseManifestPage({ ...page, files: {} }).files).toEqual({});
		expect(() => parseFileMetadata({ files: page.files }, ['different.md'])).toThrow();
	});
	it.each([{ seq: 0 }, { action: 'rename' }, { hash: 'broken' }, { path: '../note.md' }, { revision: {} }, { revision: null }, { revision: undefined }, { created_at: 'tomorrow' }])('rejects invalid changelog rows %j', patch => {
		expect(() => parseChanges({ changes: [{ ...change, ...patch }], lastSeq: 1, hasMore: false }, 0)).toThrow();
	});
	it('rejects non-progressing, repeated, and incomplete change pages', () => {
		for (const input of [
			{ changes: [], lastSeq: 1, hasMore: true },
			{ changes: [change, change], lastSeq: 1, hasMore: false },
			{ changes: [change], lastSeq: 2, hasMore: false },
		]) expect(() => parseChanges(input, 0)).toThrow();
		expect(() => parseChangesCheck({ lastSeq: 1, hasChanges: false }, 0)).toThrow();
	});
	it('preserves cursor-expiry semantics', () => {
		expect(parseChanges({ changes: [], lastSeq: 120, hasMore: false, cursorExpired: true }, 5).cursorExpired).toBe(true);
	});
	it.each([undefined, true])('reports a server behind this cursor, as after a restore from a backup (expired: %s)', cursorExpired => {
		const behind = { changes: [], lastSeq: 1, hasMore: false, ...(cursorExpired ? { cursorExpired } : {}) };
		expect(() => parseChanges(behind, 50)).toThrow(ServerBehindError);
		// The periodic check starts the sync that finds out.
		const storageId = 'a'.repeat(32);
		expect(parseChangesCheck({ lastSeq: 1, hasChanges: false, storageId, ...(cursorExpired ? { cursorExpired } : {}) }, 50))
			.toEqual({ lastSeq: 1, hasChanges: false, cursorExpired: true, storageId });
	});
	it('requires paginated history support instead of presenting a silently truncated older response', () => {
		expect(() => parseFileVersions({ versions: [] })).toThrow('Invalid retained-file history response');
		expect(() => parseFileVersions({ versions: [], hasMore: true })).toThrow('Invalid retained-file page');
		// A search window without matches still continues after it.
		expect(parseFileVersions({ versions: [], hasMore: true, nextCursor: 'cursor' })).toEqual({ versions: [], hasMore: true, nextCursor: 'cursor' });
		expect(parseFileVersions({ versions: [], hasMore: false })).toEqual({ versions: [], hasMore: false });
	});
});
