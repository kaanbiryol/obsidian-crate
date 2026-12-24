import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { elementScroll, observeElementOffset, observeElementRect, observeWindowOffset, observeWindowRect, useVirtualizer, windowScroll, type Virtualizer } from '@tanstack/react-virtual';

// Rows render this far past each edge of the screen, so a quick scroll or Tab finds them drawn.
const OVERSCAN = 8;

interface Port { list: HTMLElement; document: boolean }

/** Draws only the library list's entries near the screen. The caller renders the returned
 * `indexes` inside `container`, each entry with `data-index` and `measure` as its ref, and holds
 * the rest of the list's height with `before` and `after`, so its scroll range, the scroll
 * position and loading near the end work as if every entry were drawn. Follows whichever scrolls
 * the list: the list itself, or the document once a PWA phone screen hands its scrolling over. */
export function useLibraryWindow<T extends HTMLElement>({ count, estimateSize, getItemKey, measure }: {
	count: number;
	estimateSize: (index: number) => number;
	getItemKey: (index: number) => string;
	/** The space a drawn entry takes, including the gap before the next one. */
	measure: (element: HTMLElement, index: number, resize?: ResizeObserverEntry) => number;
}) {
	const container = useRef<T>(null);
	const [port, setPort] = useState<Port | null>(null);
	useLayoutEffect(() => {
		const list = container.current?.closest<HTMLElement>('.crate-reading__list-scroll');
		if (!list) return;
		const update = () => {
			const document = list.dataset.documentScroll === 'true';
			setPort(current => current?.list === list && current.document === document ? current : { list, document });
		};
		update();
		// Switching writes the offset to the new scroller. Render before anything can scroll it, or
		// that write returns the list to where the handoff left it.
		const observer = new MutationObserver(() => flushSync(update));
		observer.observe(list, { attributes: true, attributeFilter: ['data-document-scroll'] });
		return () => observer.disconnect();
	}, []);
	// Where the first entry sits in what scrolls: below the list's notices, or the screen's header.
	const [scrollMargin, setScrollMargin] = useState(0);
	const updateMargin = useCallback(() => {
		const node = container.current;
		if (!node || !port || !node.getClientRects().length) return;
		const top = node.getBoundingClientRect().top, { list } = port;
		const margin = port.document ? top + (list.ownerDocument.defaultView?.scrollY ?? 0)
			: top - list.getBoundingClientRect().top - list.clientTop + list.scrollTop;
		setScrollMargin(current => Math.abs(current - margin) < 0.5 ? current : margin);
	}, [port]);
	const latestMeasure = useRef(measure);
	latestMeasure.current = measure;
	const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
		count,
		// The document's scroller is its window. Its observers take the window, typed as an element here.
		getScrollElement: () => port ? port.document ? port.list.ownerDocument.defaultView as unknown as HTMLElement : port.list : null,
		observeElementRect: (port?.document ? observeWindowRect : keepShownRect) as typeof observeElementRect,
		observeElementOffset: (port?.document ? followDocumentOffset(port.list) : keepShownOffset) as typeof observeElementOffset,
		scrollToFn: (port?.document ? windowScroll : elementScroll) as typeof elementScroll,
		estimateSize,
		getItemKey,
		measureElement: (element, resize, instance) => {
			const index = instance.indexFromElement(element);
			// A hidden list, as under a reader, reports its rows as empty; they keep the size they had.
			if (!element.getClientRects().length) return instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index);
			return latestMeasure.current(element, index, resize);
		},
		initialRect: { width: 0, height: typeof window === 'undefined' ? 800 : window.innerHeight },
		overscan: OVERSCAN,
		scrollMargin,
		onChange: updateMargin,
	});
	// Never move the user's scroll position: the browser keeps rows on screen in place as sizes above change.
	virtualizer.shouldAdjustScrollPositionOnItemSizeChange = neverAdjust;
	useLayoutEffect(updateMargin);
	const shown = virtualizer.getVirtualItems();
	const before = shown.length ? shown[0]!.start - scrollMargin : 0;
	const after = Math.max(0, virtualizer.getTotalSize() - (shown.length ? shown[shown.length - 1]!.end - scrollMargin : 0));
	return { container, indexes: shown.map(entry => entry.index), before, after, size: virtualizer.getTotalSize(), measure: virtualizer.measureElement as (node: Element | null) => void };
}

/** A drawn entry's layout height, which transforms such as a departing row's shrink do not change. */
export function layoutHeight(element: HTMLElement, resize?: ResizeObserverEntry): number {
	return resize?.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight;
}

const neverAdjust = () => false;

/** The list's size while it is drawn. A hidden list, as under a reader, keeps its last size so
 * its rows stay drawn for its return. */
function keepShownRect(instance: Virtualizer<HTMLElement, HTMLElement>, callback: (rect: { width: number; height: number }) => void) {
	return observeElementRect(instance, rect => { if (rect.height > 0) callback(rect); });
}

/** The document's scroll position while it scrolls `list`. Handing the scroll back moves the
 * document to the top before this follows the list again; that offset is not the list's. */
const followDocumentOffset = (list: HTMLElement) => (instance: Virtualizer<Window, HTMLElement>, callback: (offset: number, isScrolling: boolean) => void) =>
	observeWindowOffset(instance, (offset, isScrolling) => { if (list.dataset.documentScroll === 'true') callback(offset, isScrolling); });

/** The list's scroll position while it is drawn. A hidden list reads as scrolled to the top, yet
 * returns to where it was, so the rows there stay drawn for focus to return to. A list handed to
 * the document also reads as the top before this follows the window; switching would scroll the
 * document there, so the handoff's own offset is kept. */
function keepShownOffset(instance: Virtualizer<HTMLElement, HTMLElement>, callback: (offset: number, isScrolling: boolean) => void) {
	return observeElementOffset(instance, (offset, isScrolling) => {
		const list = instance.scrollElement;
		if (list?.getClientRects().length && list.dataset.documentScroll !== 'true') callback(offset, isScrolling);
	});
}
