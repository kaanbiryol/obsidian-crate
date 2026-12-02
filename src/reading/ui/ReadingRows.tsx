import React, { useMemo } from 'react';
import { Button } from '../../ui/shared/Button';
import type { ReadingItem } from '../core/model';
import { readingSource, readingTitle } from '../core/reading-presentation';
import { ReadingItemContent } from './ReadingItemContent';
import { layoutHeight, useLibraryWindow } from './useLibraryWindow';

export interface ReadingGroup { label: string; items: ReadingItem[] }

/** A date header or a saved link, in list order. `last` marks a group's last row. */
export type ReadingEntry = { kind: 'header'; group: ReadingGroup } | { kind: 'row'; group: ReadingGroup; item: ReadingItem; last: boolean };

export function readingEntries(groups: readonly ReadingGroup[]): ReadingEntry[] {
	return groups.flatMap(group => [{ kind: 'header', group } as const,
		...group.items.map((item, index) => ({ kind: 'row', group, item, last: index === group.items.length - 1 } as const))]);
}

// Until drawn, entries take about a one-line row's height; drawn ones keep their measured size.
const ESTIMATED_HEADER_PX = 26;
const ESTIMATED_ROW_PX = 70;

/** The space an entry takes in the list, including the gap before the next one. A row's margin
 * collapses with its group's at the group's end, so that gap is the larger of the two. Layout
 * sizes ignore transforms, such as a departing row's shrink. */
export function readingEntrySize(element: HTMLElement, entry: ReadingEntry, resize?: ResizeObserverEntry): number {
	const height = layoutHeight(element, resize);
	if (entry.kind === 'header') return height;
	const view = element.ownerDocument.defaultView ?? window;
	const gap = parseFloat(view.getComputedStyle(element).marginBottom) || 0;
	const group = entry.last ? element.closest('.crate-reading__group') : null;
	return height + (group ? Math.max(gap, parseFloat(view.getComputedStyle(group).marginBottom) || 0) : gap);
}

/** One saved link. Memoized: a library update re-renders only the rows whose props changed. */
const ReadingRow = React.memo(function ReadingRow({ item, index, measure, selected, departs, groupDeparts, onOpen }: {
	item: ReadingItem; index: number; measure: (node: HTMLLIElement | null) => void; selected: boolean; departs: boolean; groupDeparts: boolean; onOpen: (item: ReadingItem) => void;
}) {
	return <li className="crate-reading__item" data-selected={selected} data-index={index} ref={measure}
		inert={departs} data-departed={departs ? item.crate_reading_id : undefined} data-departing={departs && !groupDeparts || undefined}>
		<Button className="crate-reading__open" data-reading-id={item.crate_reading_id} aria-label={`${readingSource(item.source_url)} ${readingTitle(item)}`}
			aria-current={selected ? 'true' : undefined} onClick={() => onOpen(item)}>
			<ReadingItemContent item={item} />
		</Button>
	</li>;
});

/** The library's date groups, drawing only the entries near the screen (see `useLibraryWindow`). */
export function ReadingRows({ groups, departed, activeId, rowKey, onOpen }: {
	groups: readonly ReadingGroup[]; departed: ReadonlySet<string>; activeId?: string; rowKey: (id: string) => string; onOpen: (item: ReadingItem) => void;
}) {
	const entries = useMemo(() => readingEntries(groups), [groups]);
	const { container, indexes, before, after, size, measure } = useLibraryWindow<HTMLDivElement>({
		count: entries.length,
		estimateSize: index => entries[index]?.kind === 'header' ? ESTIMATED_HEADER_PX : ESTIMATED_ROW_PX,
		getItemKey: index => { const entry = entries[index]!; return entry.kind === 'header' ? `group:${entry.group.label}` : rowKey(entry.item.crate_reading_id); },
		measure: (element, index, resize) => { const entry = entries[index]; return entry ? readingEntrySize(element, entry, resize) : layoutHeight(element, resize); },
	});
	const sections: { group: ReadingGroup; header?: number; rows: number[] }[] = [];
	for (const index of indexes) {
		const entry = entries[index];
		if (!entry) continue;
		let section = sections[sections.length - 1];
		if (section?.group !== entry.group) sections.push(section = { group: entry.group, rows: [] });
		if (entry.kind === 'header') section.header = index;
		else section.rows.push(index);
	}
	// React sets this after replacing the rows, so the list never shrinks mid-commit. WebKit can
	// lay out in between, and a jump onto undrawn rows would clamp the document scroll there.
	return <div className="crate-reading__rows" ref={container} style={{ minHeight: size }}>
		{before > 0 && <div aria-hidden="true" style={{ height: before }} />}
		{sections.map(({ group, header, rows }) => {
			const groupDeparts = group.items.every(item => departed.has(item.crate_reading_id));
			return <section className="crate-reading__group" key={group.label} aria-label={group.label} inert={groupDeparts} data-departing={groupDeparts || undefined}>
				{header !== undefined && <h3 data-index={header} ref={measure}>{group.label}</h3>}
				{rows.length > 0 && <ul className="crate-reading__list">{rows.map(index => {
					const { item } = entries[index] as Extract<ReadingEntry, { kind: 'row' }>;
					return <ReadingRow key={rowKey(item.crate_reading_id)} item={item} index={index} measure={measure}
						selected={activeId === item.crate_reading_id} departs={departed.has(item.crate_reading_id)} groupDeparts={groupDeparts} onOpen={onOpen} />;
				})}</ul>}
			</section>;
		})}
		{after > 0 && <div aria-hidden="true" style={{ height: after }} />}
	</div>;
}
