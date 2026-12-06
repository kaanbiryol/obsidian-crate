import React, { useRef, useEffect, useReducer, useState } from 'react';
import { createPortal } from 'react-dom';

import { ProjectDot } from './ProjectDot';

const DROPDOWN_MAX_HEIGHT = 224;
const DROPDOWN_ROW_HEIGHT = 42;
const DROPDOWN_PADDING = 12;
const DROPDOWN_GAP = 8;
const SURFACE_GUTTER = 10;

interface ProjectAutocompleteDropdownProps {
	filteredProjects: string[];
	highlightedIndex: number;
	anchorRect: DOMRect | null;
	containerRef: React.RefObject<HTMLElement | null>;
	isDark: boolean;
	onSelect: (project: string) => void;
}

export const ProjectAutocompleteDropdown: React.FC<ProjectAutocompleteDropdownProps> = ({
	filteredProjects,
	highlightedIndex,
	anchorRect,
	containerRef,
	isDark,
	onSelect,
}) => {
	const scrollRef = useRef<HTMLDivElement>(null);
	const [, relayout] = useReducer((count: number) => count + 1, 0);
	// Where the editor was when the caret was measured. Scrolling or resizing moves
	// the editor and its caret together, so the list follows that offset.
	const [measured, setMeasured] = useState<{ anchorRect: DOMRect | null; top: number; left: number }>(
		{ anchorRect: null, top: 0, left: 0 },
	);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		const root = container.getRootNode() as Document | ShadowRoot;
		const view = container.ownerDocument.defaultView;
		const onScroll = (event: Event) => { if (event.target !== scrollRef.current) relayout(); };
		root.addEventListener('scroll', onScroll, true);
		view?.addEventListener('resize', relayout);
		view?.visualViewport?.addEventListener('resize', relayout);
		view?.visualViewport?.addEventListener('scroll', relayout);
		return () => {
			root.removeEventListener('scroll', onScroll, true);
			view?.removeEventListener('resize', relayout);
			view?.visualViewport?.removeEventListener('resize', relayout);
			view?.visualViewport?.removeEventListener('scroll', relayout);
		};
	}, [containerRef]);

	useEffect(() => {
		const scrollContainer = scrollRef.current;
		if (!scrollContainer) return;

		const highlighted = scrollContainer.children[highlightedIndex] as HTMLElement | undefined;
		if (!highlighted) return;

		// Keep keyboard navigation local to the suggestions. scrollIntoView()
		// also scrolls outer ancestors, which moves the reminder editor behind it.
		const containerRect = scrollContainer.getBoundingClientRect();
		const highlightedRect = highlighted.getBoundingClientRect();
		const scrollInset = DROPDOWN_PADDING / 2;
		if (highlightedRect.top < containerRect.top + scrollInset) {
			scrollContainer.scrollTop += highlightedRect.top - containerRect.top - scrollInset;
		} else if (highlightedRect.bottom > containerRect.bottom - scrollInset) {
			scrollContainer.scrollTop += highlightedRect.bottom - containerRect.bottom + scrollInset;
		}
	}, [highlightedIndex]);

	if (filteredProjects.length === 0 || !anchorRect || !containerRef.current) {
		return null;
	}

	const container = containerRef.current;
	const containerRect = container.getBoundingClientRect();
	const current = measured.anchorRect === anchorRect;
	if (!current) setMeasured({ anchorRect, top: containerRect.top, left: containerRect.left });
	const shiftX = current ? containerRect.left - measured.left : 0;
	const shiftY = current ? containerRect.top - measured.top : 0;
	const anchor = {
		top: anchorRect.top + shiftY,
		bottom: anchorRect.bottom + shiftY,
		left: anchorRect.left + shiftX,
	};
	const horizontalGutter = containerRect.width <= 600 ? 18 : 26;
	const availableWidth = Math.max(0, containerRect.width - (horizontalGutter * 2));
	const width = Math.min(320, availableWidth);
	const anchorLeft = anchor.left - containerRect.left;
	const maxLeft = Math.max(horizontalGutter, containerRect.width - horizontalGutter - width);
	const left = Math.min(Math.max(anchorLeft, horizontalGutter), maxLeft);
	// The modal surface clips its content. Inside a modal, render the list in the
	// modal's layer instead, so it can extend past the surface to the visible area.
	const layer = container.closest<HTMLElement>('.base-modal-container');
	const origin = layer?.getBoundingClientRect() ?? containerRect;
	const boundary = layer
		? visibleBounds(layer, origin)
		: container.closest<HTMLElement>('.base-modal-surface')?.getBoundingClientRect()
			?? { top: 0, bottom: window.innerHeight };
	const availableBelow = Math.max(
		0,
		boundary.bottom - anchor.bottom - DROPDOWN_GAP - SURFACE_GUTTER,
	);
	const availableAbove = Math.max(
		0,
		anchor.top - boundary.top - DROPDOWN_GAP - SURFACE_GUTTER,
	);
	const desiredHeight = Math.min(
		DROPDOWN_MAX_HEIGHT,
		(filteredProjects.length * DROPDOWN_ROW_HEIGHT) + DROPDOWN_PADDING,
	);
	const openAbove = availableBelow < desiredHeight && availableAbove > availableBelow;
	const maxHeight = Math.min(
		DROPDOWN_MAX_HEIGHT,
		openAbove ? availableAbove : availableBelow,
	);
	const verticalPosition: React.CSSProperties = openAbove
		? { bottom: origin.bottom - anchor.top + DROPDOWN_GAP }
		: { top: anchor.bottom - origin.top + DROPDOWN_GAP };
	const position = { left: left + containerRect.left - origin.left, width, maxHeight, ...verticalPosition };

	const dropdown = (
		<div
			ref={scrollRef}
			onMouseDown={(e) => e.preventDefault()}
			onWheel={(event) => event.stopPropagation()}
			onTouchMove={(event) => event.stopPropagation()}
			className="project-autocomplete-dropdown"
			id="project-autocomplete-listbox"
			role="listbox"
			aria-label="Project suggestions"
			data-placement={openAbove ? 'top' : 'bottom'}
			style={position}
		>
			{filteredProjects.map((project, index) => (
				<div
					key={project}
					id={`project-autocomplete-option-${index}`}
					onClick={() => onSelect(project)}
					role="option"
					aria-selected={index === highlightedIndex}
					className="project-autocomplete-option"
				>
					<ProjectDot projectName={project} isDark={isDark} />
					<span className="project-autocomplete-label">
						{project}
					</span>
				</div>
			))}
		</div>
	);

	return layer ? createPortal(dropdown, layer) : dropdown;
};

/** The layer's area that is on screen, above an on-screen keyboard. */
function visibleBounds(layer: HTMLElement, rect: DOMRect): { top: number; bottom: number } {
	const viewport = layer.ownerDocument.defaultView?.visualViewport;
	if (!viewport) return rect;
	return {
		top: Math.max(rect.top, viewport.offsetTop),
		bottom: Math.min(rect.bottom, viewport.offsetTop + viewport.height),
	};
}
