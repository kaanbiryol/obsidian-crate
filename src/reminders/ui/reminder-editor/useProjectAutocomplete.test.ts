import { act, useLayoutEffect, type KeyboardEvent } from 'react';
import { expect, it, vi } from 'vitest';
import { renderHook } from '@/test/react-hooks';
import { useProjectAutocomplete } from './useProjectAutocomplete';

const projects = ['Project 1', 'Project 2', 'Project 3'];
const arrowDown = { key: 'ArrowDown', preventDefault: () => {} } as KeyboardEvent;

function render(onOpen?: (handleKeyDown: (event: KeyboardEvent) => boolean) => void) {
	let opened = false;
	return renderHook(() => {
		const autocomplete = useProjectAutocomplete({ content: '', projects, onContentChange: vi.fn(), richTextInputRef: { current: null } });
		const { isOpen, handleKeyDown } = autocomplete;
		// A key can arrive once the suggestions are on screen but before React runs passive effects.
		useLayoutEffect(() => {
			if (!isOpen || opened) return;
			opened = true;
			onOpen?.(handleKeyDown);
		});
		return autocomplete;
	});
}

it('keeps an arrow key pressed as soon as the suggestions appear', () => {
	const hook = render(handleKeyDown => { handleKeyDown(arrowDown); });
	act(() => hook.current.updateAutocomplete('Project', null));
	expect(hook.current.highlightedIndex).toBe(1);
});

it('highlights the first suggestion again when the query changes', () => {
	const hook = render();
	act(() => hook.current.updateAutocomplete('Proj', null));
	act(() => { hook.current.handleKeyDown(arrowDown); });
	expect(hook.current.highlightedIndex).toBe(1);
	act(() => hook.current.updateAutocomplete('Proje', null));
	expect(hook.current.highlightedIndex).toBe(0);
});
