import { expect, it } from 'vitest';
import { createReadingNote } from '@/reading/core/notes';
import { indexRow, READING_ENCODING_ERROR, READING_SIZE_ERROR } from './library-index';
import { MAX_READING_BYTES } from '@/reading/core/model';

const note = createReadingNote({ id: '67de6c50-c70c-4c85-93f2-a048d9f33b1a', url: 'https://example.com/a', title: 'Garden notes', savedAt: '2026-01-02T03:04:05.000Z' });
const change = (content: string | ArrayBuffer | null, size = typeof content === 'string' ? new TextEncoder().encode(content).byteLength : content?.byteLength ?? 0) =>
	({ path: 'Reading/a.md', storageKey: 'key-1', hash: 'h'.repeat(64), size, content });

it('indexes an unencrypted Reading note with its terms and metadata', async () => {
	const row = await indexRow(change(note), false);
	expect(row).toMatchObject({ path: 'Reading/a.md', keep: 1, item_id: '67de6c50-c70c-4c85-93f2-a048d9f33b1a', url: 'https://example.com/a', status: 'inbox', favorite: 0 });
	expect(JSON.parse((row as { words: string }).words)).toEqual(['garden', 'notes']);
});

it('drops a deleted file and a note that is not a Reading note', async () => {
	expect(await indexRow({ path: 'Reading/a.md', storageKey: null }, false)).toMatchObject({ keep: 0 });
	expect(await indexRow(change('# Just a note\n'), false)).toMatchObject({ keep: 0 });
});

it('records size and encoding errors and reports unknown bytes', async () => {
	expect(await indexRow(change(note, MAX_READING_BYTES + 1), false)).toMatchObject({ keep: 1, error: READING_SIZE_ERROR });
	expect(await indexRow(change(new Uint8Array([0xff, 0xfe, 0xfd]).buffer), false)).toMatchObject({ keep: 1, error: READING_ENCODING_ERROR });
	expect(await indexRow({ path: 'Reading/a.md', storageKey: 'key-1' }, false)).toBe('unknown');
	expect(await indexRow(change(null, 10), false)).toBe('unknown');
});

it('keeps an encrypted note whose upload carried no card as stale', async () => {
	expect(await indexRow(change(note), true)).toMatchObject({ keep: 1, stale: 1 });
});
