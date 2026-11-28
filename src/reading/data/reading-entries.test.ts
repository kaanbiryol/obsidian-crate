import { describe, expect, it } from 'vitest';
import { ReadingEntries, type ReadingSnapshot } from './reading-entries';
import { READING_DUPLICATE_ID_ISSUE } from '../core/inventory';
import type { ReadingItem } from '../core/model';

const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const item = (path: string, index: number, minute = index): ReadingItem => ({
	crate_reading_version: 1, crate_reading_id: id(index), title: `Article ${index}`, source_url: `https://example.invalid/${index}`,
	saved_at: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(), reading_status: 'inbox', favorite: false, tags: [], extraction_status: 'ready', path,
});
const loading: ReadingSnapshot = { items: [], issues: [], loading: true, error: null };
const none = new Map<string, string>();
const paths = (snapshot: ReadingSnapshot | undefined) => snapshot?.items.map(current => current.path);

describe('ReadingEntries', () => {
	it('keeps single-note updates newest first', () => {
		const entries = new ReadingEntries();
		entries.apply('Reading/a.md', { cached: true, item: item('Reading/a.md', 1) });
		entries.apply('Reading/c.md', { cached: true, item: item('Reading/c.md', 3) });
		entries.apply('Reading/b.md', { cached: true, item: item('Reading/b.md', 2) });
		expect(paths(entries.snapshot(loading, none, none))).toEqual(['Reading/c.md', 'Reading/b.md', 'Reading/a.md']);

		entries.apply('Reading/a.md', { cached: false, item: item('Reading/a.md', 1, 9) });
		entries.apply('Reading/c.md', undefined);
		expect(paths(entries.snapshot(loading, none, none))).toEqual(['Reading/a.md', 'Reading/b.md']);
	});

	it('matches a full rebuild after batched puts and removals', () => {
		const single = new ReadingEntries(), batch = new ReadingEntries();
		for (const [path, index] of [['Reading/a.md', 4], ['Reading/b.md', 2], ['Reading/c.md', 7]] as const) {
			single.apply(path, { cached: true, item: item(path, index) });
			batch.put(path, { cached: true, item: item(path, index) });
		}
		single.apply('Reading/b.md', undefined);
		batch.remove('Reading/b.md');
		batch.rebuild();
		expect(batch.paths()).toEqual(['Reading/a.md', 'Reading/c.md']);
		expect(paths(batch.snapshot(loading, none, none))).toEqual(paths(single.snapshot(loading, none, none)));
	});

	it('reports duplicate IDs, entry issues, background issues and failed downloads', () => {
		const entries = new ReadingEntries();
		entries.apply('Reading/one.md', { cached: true, item: item('Reading/one.md', 1) });
		entries.apply('Reading/copy.md', { cached: true, item: item('Reading/copy.md', 1) });
		entries.apply('Reading/big.md', { cached: false, issue: 'Too big.' });
		entries.apply('Reading/checked.md', { cached: true, item: item('Reading/checked.md', 2) });
		entries.apply('Reading/saved.md', { cached: true, item: item('Reading/saved.md', 3) });
		const snapshot = entries.snapshot(loading, new Map([['Reading/checked.md', 'Waiting for import.']]), new Map([['Reading/saved.md', 'Link saved. Offline.']]));
		expect(paths(snapshot)).toEqual(['Reading/saved.md']);
		expect(snapshot?.issues).toEqual([
			{ path: 'Reading/saved.md', message: 'Link saved. Offline.' },
			{ path: 'Reading/big.md', message: 'Too big.' },
			{ path: 'Reading/checked.md', message: 'Waiting for import.' },
			{ path: 'Reading/one.md', message: READING_DUPLICATE_ID_ISSUE },
			{ path: 'Reading/copy.md', message: READING_DUPLICATE_ID_ISSUE },
		]);

		entries.apply('Reading/copy.md', undefined);
		expect(paths(entries.snapshot(loading, none, none))).toEqual(['Reading/saved.md', 'Reading/checked.md', 'Reading/one.md']);
	});

	it('returns nothing while the cards and issues are unchanged', () => {
		const entries = new ReadingEntries();
		entries.apply('Reading/a.md', { cached: true, item: item('Reading/a.md', 1) });
		entries.apply('Reading/b.md', { cached: false, issue: 'Unreadable.' });
		const published = entries.snapshot(loading, none, none)!;
		expect(entries.snapshot(published, none, none)).toBeUndefined();
		expect(entries.snapshot({ ...published, error: 'Offline.' }, none, none)).toEqual(published);

		// A reloaded note is a new item even when its properties are equal.
		entries.apply('Reading/a.md', { cached: false, item: item('Reading/a.md', 1) });
		expect(entries.snapshot(published, none, none)?.items[0]).not.toBe(published.items[0]);
	});

	it('clears every entry', () => {
		const entries = new ReadingEntries();
		entries.apply('Reading/a.md', { cached: true, item: item('Reading/a.md', 1) });
		entries.clear();
		expect(entries.paths()).toEqual([]);
		expect(entries.snapshot(loading, none, none)).toEqual({ items: [], issues: [], loading: false, error: null });
	});
});
