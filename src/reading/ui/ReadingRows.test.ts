import { expect, it } from 'vitest';
import type { ReadingItem } from '../core/model';
import { readingEntries, readingEntrySize } from './ReadingRows';

const item = (id: string): ReadingItem => ({ crate_reading_version: 1, crate_reading_id: id, title: id, source_url: `https://example.com/${id}`,
	saved_at: '2026-09-21T10:00:00.000Z', reading_status: 'inbox', favorite: false, tags: [], extraction_status: 'ready', capture_method: 'url', path: `Reading/${id}.md` });

it('lists each date header before its rows and marks each group’s last row', () => {
	const today = { label: 'Today', items: [item('a'), item('b')] }, older = { label: 'September', items: [item('c')] };
	expect(readingEntries([today, older]).map(entry => entry.kind === 'header' ? entry.group.label : `${entry.item.crate_reading_id}${entry.last ? '.' : ''}`))
		.toEqual(['Today', 'a', 'b.', 'September', 'c.']);
});

it('counts the gap after a row, which at a group’s end is the larger of its margin and the group’s', () => {
	const group = { name: 'group' };
	const view = { getComputedStyle: (element: unknown) => ({ marginBottom: element === group ? '16px' : '8px' }) };
	const node = () => ({ offsetHeight: 60, ownerDocument: { defaultView: view }, closest: () => group }) as unknown as HTMLElement;
	const entries = readingEntries([{ label: 'Today', items: [item('a'), item('b')] }]);
	expect(readingEntrySize(node(), entries[0]!)).toBe(60);
	expect(readingEntrySize(node(), entries[1]!)).toBe(68);
	expect(readingEntrySize(node(), entries[2]!)).toBe(76);
	// A resize reports the row's layout size, which a departing row's shrink does not change.
	expect(readingEntrySize(node(), entries[1]!, { borderBoxSize: [{ blockSize: 70.5, inlineSize: 300 }] } as unknown as ResizeObserverEntry)).toBe(78.5);
});
