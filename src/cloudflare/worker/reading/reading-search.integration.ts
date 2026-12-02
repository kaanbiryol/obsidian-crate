/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { reset } from 'cloudflare:test';
import { applySchema } from '../test-support/schema-test-harness';
import { writeCommittedMarkdownFile } from '../sync/markdown-files';
import { createReadingNote, updateReadingNote } from '@/reading/core/notes';
import { commitFileDelete } from '../sync/mutations';
import { handleReadingRoute } from '../test-support/reading-route-test-harness';
import { getStoredFileRow } from '../sync/storage';
import type { ReadingItem } from '@/reading/core/model';
import type { EncryptionServerState } from '@/encryption/server-state';
import { ensureReadingIndex } from './library-index-rebuild';
import { createVaultKeyBundle } from '@/encryption/key-bundle';
import { importEncryptionSecret } from '@/encryption/envelope';
import { deriveReadingSearchKey } from '@/encryption/reading-search';
import { hashedQueryTerms } from '@/reading/core/hashed-search-terms';
import { sealFile } from '@/encryption/file-codec';
import { readingUploadCard } from '@/reading/core/reading-card-upload';
import { openReadingCard } from '@/reading/core/reading-card';
import { readStoredNote } from './common';
import { MAX_ENCRYPTED_NOTE_DOWNLOAD_BYTES } from '@/encryption/file-inventory';
import { READING_SHORTCUT_CONTRACT } from '@/reading/shortcut';
import { meterD1Usage } from '../d1/d1-usage';
import { readingItems } from './queries';

const principal = { tokenId: 'vault', scope: 'vault' as const };
const items = async (query = '') => {
	const response = await handleReadingRoute(new Request(`https://test/reading/items?${query}`), env, principal);
	expect(response.status).toBe(200);
	return await response.json() as { items: ReadingItem[]; cursor: string | null };
};
const titles = async (query = '') => (await items(query)).items.map(item => item.title);
let day = 1;
async function seed(title: string, path = `Reading/${title}.md`) {
	const note = createReadingNote({ id: crypto.randomUUID(), url: `https://example.invalid/${encodeURIComponent(title)}`, title, savedAt: new Date(Date.UTC(2026, 0, 1) + day++ * 60_000).toISOString() });
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, path, note, null);
	return { path, note };
}
const termCount = async () => (await env.DB.prepare('SELECT count(*) AS n FROM note_terms').first<{ n: number }>())!.n;

beforeEach(async () => {
	day = 1;
	await applySchema(env.DB);
	await env.DB.prepare("INSERT INTO reading_policy(id,enabled,folder_path,generation,revision) VALUES (1,0,'Reading','g','r')").run();
	await env.DB.prepare("INSERT INTO auth_tokens(id,token_hash) VALUES ('vault','hash')").run();
	// The first read builds the index; later commits keep it current in their own batch.
	await items();
});
afterEach(async () => { await reset(); });

it('lists newest first and finds titles by word prefixes, ignoring case and accents', async () => {
	await seed('Learning JavaScript');
	await seed('Café culture in Paris');
	await seed('Java memory model');
	expect(await titles('section=inbox')).toEqual(['Java memory model', 'Café culture in Paris', 'Learning JavaScript']);
	expect(await titles('q=jav')).toEqual(['Java memory model', 'Learning JavaScript']);
	expect(await titles('q=JAVA%20mem')).toEqual(['Java memory model']);
	expect(await titles('q=cafe')).toEqual(['Café culture in Paris']);
	expect(await titles('q=python')).toEqual([]);
});

it('filters sections, tags and links, and keeps terms when only status changes', async () => {
	const { path, note } = await seed('Rust ownership');
	await seed('Other article');
	const id = note.match(/crate_reading_id: "?([0-9a-f-]+)/)![1]!;
	const before = await termCount();
	const file = (await getStoredFileRow(env.DB, path))!;
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, path, updateReadingNote(note, id, { favorite: true, reading_status: 'archived', tags: ['Systems'] }), file.hash);
	expect(await titles('section=inbox')).toEqual(['Other article']);
	expect(await titles('section=archived')).toEqual(['Rust ownership']);
	expect(await titles('section=favorites&q=rust')).toEqual(['Rust ownership']);
	expect(await titles('section=archived&tag=systems')).toEqual(['Rust ownership']);
	expect(await titles(`section=archived&url=${encodeURIComponent('https://example.invalid/Rust%20ownership#part')}`)).toEqual(['Rust ownership']);
	// A tag adds one term; the title terms stay as they were.
	expect(await termCount()).toBe(before + 1);
});

it('pages by cursor and removes a deleted note from search', async () => {
	for (let index = 0; index < 55; index++) await seed(`Note ${index}`);
	const first = await items('q=note');
	expect(first.items).toHaveLength(50);
	const second = await items(`q=note&cursor=${encodeURIComponent(first.cursor!)}`);
	expect(second.items.map(item => item.title)).toEqual(['Note 4', 'Note 3', 'Note 2', 'Note 1', 'Note 0']);
	const file = (await getStoredFileRow(env.DB, 'Reading/Note 0.md'))!;
	await commitFileDelete(env.DB, { path: 'Reading/Note 0.md', expectedHash: file.hash, expectedRevision: file.storageKey, previousFile: file });
	expect((await items('q=note&cursor=' + encodeURIComponent(first.cursor!))).items).toHaveLength(4);
	// No term outlives its note.
	expect(await env.DB.prepare('SELECT count(*) AS n FROM note_terms WHERE item NOT IN (SELECT id FROM reading_items)').first()).toMatchObject({ n: 0 });
});

it('lists an encrypted note from the card its upload carries, and keeps that card for an upload without one', async () => {
	const bundle = await createVaultKeyBundle(), key = await importEncryptionSecret(bundle.vault);
	const keys = { vaultId: bundle.vaultId, key, keyGeneration: 1, searchKey: await deriveReadingSearchKey(bundle.vaultId, bundle.vault) };
	const upload = async (title: string, card = true) => {
		const content = createReadingNote({ id: '00000000-0000-4000-8000-000000000001', url: 'https://example.invalid/e', title, savedAt: '2026-01-01T00:00:00.000Z' });
		const bytes = new TextEncoder().encode(content);
		const publicData = card ? await readingUploadCard('Reading', 'Reading/plain name.md', 'Reading/tag.md', bytes, keys) : null;
		const sealed = await sealFile({ path: 'Reading/plain name.md', content: bytes, publicData }, { vaultId: bundle.vaultId, scopeId: 'vault', key });
		const previous = await getStoredFileRow(env.DB, 'Reading/tag.md');
		await writeCommittedMarkdownFile(env.BUCKET, env.DB, 'Reading/tag.md', new TextDecoder().decode(sealed.bytes), previous?.hash ?? null);
	};
	const encrypted = { encryption: { mode: 'active' } as unknown as EncryptionServerState };
	const route = (query: string) => handleReadingRoute(new Request(`https://test/reading/items?${query}`), env, principal, encrypted);
	const listed = async (query: string) => ((await (await route(query)).json()) as { cards: Array<{ card: string; stale: boolean }> }).cards;
	await upload('Encrypted title');
	const [found] = await listed(`section=inbox&${(await hashedQueryTerms(keys.searchKey, { q: 'encry' })).map(term => `term=${term}`).join('&')}`);
	expect((await openReadingCard(found!.card, 'Reading/tag.md', keys)).item.title).toBe('Encrypted title');
	expect(JSON.stringify((await env.DB.prepare('SELECT * FROM reading_items').all()).results)).not.toContain('Encrypted title');
	// An upload without a card keeps the last one, marked stale.
	await upload('Renamed', false);
	expect(await listed('section=inbox')).toMatchObject([{ stale: true }]);
});

it('rebuilds an index of encrypted notes as rows waiting for cards', async () => {
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, 'Reading/one.md', 'CRATE-E2EE/1\n{}', null);
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, 'Reading/two.md', 'CRATE-E2EE/1\n{"b":1}', null);
	await env.DB.prepare('UPDATE reading_policy SET index_scope = NULL, index_cursor = NULL').run();
	const policy = { enabled: 0, folder_path: 'Reading', generation: 'g', revision: 'r' };
	expect((await ensureReadingIndex(env, policy, file => readStoredNote(env, file), undefined, true)).state).toBe('complete');
	expect((await env.DB.prepare('SELECT path, stale FROM reading_items ORDER BY path').all()).results).toEqual([{ path: 'Reading/one.md', stale: 1 }, { path: 'Reading/two.md', stale: 1 }]);
	// A plaintext rebuild recognises encrypted bytes too.
	await env.DB.prepare('UPDATE reading_policy SET index_scope = NULL, index_cursor = NULL').run();
	expect((await ensureReadingIndex(env, policy, file => readStoredNote(env, file))).state).toBe('complete');
	expect((await env.DB.prepare('SELECT count(*) AS n FROM reading_items WHERE stale = 1').first())).toEqual({ n: 2 });
});

it('rebuilds an encrypted index past a note larger than the plaintext limit', async () => {
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, 'Reading/a.md', 'CRATE-E2EE/1\n{}', null);
	// About 790 KB of plaintext is enough once encrypted: base64url makes it over 1 MB.
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, 'Reading/b.md', `CRATE-E2EE/1\n${'x'.repeat(1_500_000)}`, null);
	await writeCommittedMarkdownFile(env.BUCKET, env.DB, 'Reading/c.md', 'CRATE-E2EE/1\n{"c":1}', null);
	await env.DB.prepare('UPDATE reading_policy SET index_scope = NULL, index_cursor = NULL').run();
	const policy = { enabled: 0, folder_path: 'Reading', generation: 'g', revision: 'r' };
	expect((await ensureReadingIndex(env, policy, file => readStoredNote(env, file, MAX_ENCRYPTED_NOTE_DOWNLOAD_BYTES), undefined, true)).state).toBe('complete');
	expect((await env.DB.prepare('SELECT path FROM reading_items ORDER BY path').all()).results.map(row => row.path)).toEqual(['Reading/a.md', 'Reading/b.md', 'Reading/c.md']);
});

it('splits an encrypted rebuild into steps that each read at most 16 MB', async () => {
	for (let n = 0; n < 12; n++) await writeCommittedMarkdownFile(env.BUCKET, env.DB, `Reading/${String(n).padStart(2, '0')}.md`, `CRATE-E2EE/1\n${'x'.repeat(1_500_000)}`, null);
	// As a restore leaves it: no rows, so every note is read again.
	await env.DB.batch([env.DB.prepare('DELETE FROM reading_items'), env.DB.prepare('UPDATE reading_policy SET index_scope = NULL, index_cursor = NULL')]);
	const policy = { enabled: 0, folder_path: 'Reading', generation: 'g', revision: 'r' };
	const read = (file: Parameters<typeof readStoredNote>[1]) => readStoredNote(env, file, MAX_ENCRYPTED_NOTE_DOWNLOAD_BYTES);
	expect((await ensureReadingIndex(env, policy, read, undefined, true)).state).toBe('pending');
	expect(await env.DB.prepare('SELECT count(*) AS n FROM reading_items').first()).toEqual({ n: 11 });
	expect((await ensureReadingIndex(env, policy, read, undefined, true)).state).toBe('complete');
	expect(await env.DB.prepare('SELECT count(*) AS n FROM reading_items').first()).toEqual({ n: 12 });
});

it('turns Save to Crate off in encrypted vaults', async () => {
	const encrypted = { encryption: { mode: 'active' } as unknown as EncryptionServerState };
	const post = (path: string, body: object, headers: Record<string, string> = {}) => handleReadingRoute(new Request(`https://test${path}`,
		{ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } }), env, principal, encrypted);
	for (const [path, body] of [['/reading/shortcut-pairing', {}], [READING_SHORTCUT_CONTRACT.preparePath, { url: 'https://example.invalid/a' }],
		[READING_SHORTCUT_CONTRACT.savePath, { url: 'https://example.invalid/a' }],
		[READING_SHORTCUT_CONTRACT.exchangePath, { token: 'a'.repeat(64) }]] as const) {
		const response = await post(path, body, { [READING_SHORTCUT_CONTRACT.revisionHeader]: String(READING_SHORTCUT_CONTRACT.revision) });
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: 'shortcut_encrypted_vault' });
	}
	expect(await env.DB.prepare("SELECT count(*) AS n FROM grants WHERE kind = 'reading_enrollment'").first()).toEqual({ n: 0 });
});

it('checks a search\'s other words in the term index, so notes without them cost one row each', async () => {
	const statements: D1PreparedStatement[] = [];
	for (let n = 0; n < 1000; n++) {
		// Two common words that never share a note: the search must walk one word's every note.
		const path = `reading/${n}.md`, savedAt = new Date(Date.UTC(2025, 0, 1) + n * 60_000).toISOString(), term = n % 2 ? 'p:rus' : 'p:des';
		statements.push(env.DB.prepare(`INSERT INTO reading_items(portable_path, path, storage_key, hash, size, item_id, metadata_json, saved_at, status, terms, words)
      VALUES (?, ?, 'r', 'h', 1, ?, '{}', ?, 'inbox', ?, ?)`).bind(path, `Reading/${n}.md`, crypto.randomUUID(), savedAt, JSON.stringify([term]), JSON.stringify([n % 2 ? 'rust' : 'design'])));
		statements.push(env.DB.prepare("INSERT INTO note_terms(term, saved_at, item) VALUES (?, ?, (SELECT id FROM reading_items WHERE portable_path = ?))").bind(term, savedAt, path));
	}
	for (let index = 0; index < statements.length; index += 500) await env.DB.batch(statements.slice(index, index + 500));
	const meter = meterD1Usage(env.DB);
	const page = await readingItems({ ...env, DB: meter.db }, { enabled: 0, folder_path: 'Reading', generation: 'g', revision: 'r' }, false, { section: 'inbox', cursor: '', q: 'rust design' });
	expect(page).toMatchObject({ items: [], cursor: null });
	// Counting both words up to 50 and 500 reads 1,100 rows and walking one word 500; a short page
	// then reads the walk once more, at most the scan budget, to tell whether it ended. Before the
	// key lookups each walked note was read too.
	expect(meter.usage.rowsRead).toBeLessThanOrEqual(2200);
});

it('walks a small favorites section instead of a word every note has', async () => {
	const statements: D1PreparedStatement[] = [];
	for (let n = 0; n < 2000; n++) {
		// Every note has the term but no title confirms the word, so the search matches nothing:
		// walking the term reads all 2,000 entries, walking the 20 favorites reads only those.
		const path = `reading/${n}.md`, savedAt = new Date(Date.UTC(2025, 0, 1) + n * 60_000).toISOString();
		statements.push(env.DB.prepare(`INSERT INTO reading_items(portable_path, path, storage_key, hash, size, item_id, metadata_json, saved_at, status, favorite, terms, words)
      VALUES (?, ?, 'r', 'h', 1, ?, '{}', ?, 'inbox', ?, '["p:art"]', '["artisan"]')`).bind(path, `Reading/${n}.md`, crypto.randomUUID(), savedAt, n < 20 ? 1 : 0));
		statements.push(env.DB.prepare("INSERT INTO note_terms(term, saved_at, item) VALUES ('p:art', ?, (SELECT id FROM reading_items WHERE portable_path = ?))").bind(savedAt, path));
	}
	for (let index = 0; index < statements.length; index += 500) await env.DB.batch(statements.slice(index, index + 500));
	const meter = meterD1Usage(env.DB);
	const page = await readingItems({ ...env, DB: meter.db }, { enabled: 0, folder_path: 'Reading', generation: 'g', revision: 'r' }, false, { section: 'favorites', cursor: '', q: 'article' });
	expect(page).toMatchObject({ items: [], cursor: null });
	// Counting the section reads 20 rows and walking it about 40; before, the search walked the term.
	expect(meter.usage.rowsRead).toBeLessThanOrEqual(100);
});

it('stops a search walk after its scan budget and continues from the last entry read', async () => {
	const statements: D1PreparedStatement[] = [];
	for (let n = 0; n < 2500; n++) {
		// Every title shares the first three letters of the query word but none contains it.
		const path = `reading/walk-${n}.md`, savedAt = new Date(Date.UTC(2024, 0, 1) + n * 60_000).toISOString();
		statements.push(env.DB.prepare(`INSERT INTO reading_items(portable_path, path, storage_key, hash, size, item_id, metadata_json, saved_at, status, terms, words)
      VALUES (?, ?, 'r', 'h', 1, ?, '{}', ?, 'inbox', '["p:art"]', '["article"]')`).bind(path, `Reading/walk-${n}.md`, crypto.randomUUID(), savedAt));
		statements.push(env.DB.prepare("INSERT INTO note_terms(term, saved_at, item) VALUES ('p:art', ?, (SELECT id FROM reading_items WHERE portable_path = ?))").bind(savedAt, path));
	}
	for (let index = 0; index < statements.length; index += 500) await env.DB.batch(statements.slice(index, index + 500));
	const policy = { enabled: 0, folder_path: 'Reading', generation: 'g', revision: 'r' };
	const meter = meterD1Usage(env.DB);
	const page = await readingItems({ ...env, DB: meter.db }, policy, false, { section: 'inbox', cursor: '', q: 'artichoke' }) as { items: unknown[]; cursor: string | null };
	// Before: the walk read every one of the 2,500 entries and their notes, about 5,000 rows, for no match.
	expect(page.items).toEqual([]);
	expect(page.cursor).not.toBeNull();
	expect(meter.usage.rowsRead).toBeLessThanOrEqual(3100);
	// Following the cursor reaches the end of the walk.
	let cursor = page.cursor, pages = 1;
	while (cursor && pages < 5) { cursor = (await readingItems(env, policy, false, { section: 'inbox', cursor, q: 'artichoke' }) as { cursor: string | null }).cursor; pages++; }
	expect(cursor).toBeNull();
	expect(pages).toBe(3);
});
