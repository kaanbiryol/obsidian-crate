import { act, createElement, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook } from '../../../test/react-hooks';
import { TabTransition } from './TabTransition';

afterEach(() => { vi.useRealTimers(); });

function setup() {
	vi.useFakeTimers();
	const mounts: Record<string, number> = {};
	function Tab({ name }: { name: string }) {
		useState(() => { mounts[name] = (mounts[name] ?? 0) + 1; });
		return createElement('p', null, name);
	}
	let view = 'today';
	const hook = renderHook(() => null, () => {
		// transitionend never fires here; the recovery timeout settles each switch.
		Object.assign(window, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {}, setTimeout, clearTimeout, getComputedStyle: (element: HTMLElement) => element.style });
	}, children => createElement('div', null, children, createElement(TabTransition, { viewKey: view, children: createElement(Tab, { name: view }) })));
	const layers = () => Array.from(document.querySelectorAll<HTMLElement>('[data-tab-view]')).map(layer => ({
		view: layer.dataset.tabView, className: layer.className, hidden: layer.hasAttribute('hidden'),
		leaving: layer.hasAttribute('data-leaving'), opacity: layer.style.opacity, zIndex: layer.style.zIndex,
	}));
	return {
		mounts, layers,
		select(next: string) { view = next; hook.rerender(); },
		settle() { act(() => { vi.advanceTimersByTime(1000); }); },
	};
}

it('keeps a settled tab mounted but hidden and shows it again without remounting', () => {
	const tabs = setup();
	tabs.select('upcoming');
	expect(tabs.layers()).toEqual([
		{ view: 'today', className: 'pwa-tab-panel', hidden: false, leaving: true, opacity: '0', zIndex: '2' },
		{ view: 'upcoming', className: 'pwa-tab-panel', hidden: false, leaving: false, opacity: '1', zIndex: '1' },
	]);
	tabs.settle();
	expect(tabs.layers()).toEqual([
		{ view: 'today', className: 'pwa-tab-retained', hidden: true, leaving: false, opacity: '', zIndex: '' },
		{ view: 'upcoming', className: 'pwa-tab-panel', hidden: false, leaving: false, opacity: '1', zIndex: '1' },
	]);

	// The retained tab enters beneath the painted one, which dissolves over it.
	tabs.select('today');
	expect(tabs.layers()).toEqual([
		{ view: 'today', className: 'pwa-tab-panel', hidden: false, leaving: false, opacity: '1', zIndex: '1' },
		{ view: 'upcoming', className: 'pwa-tab-panel', hidden: false, leaving: true, opacity: '0', zIndex: '2' },
	]);
	tabs.settle();
	expect(tabs.layers().map(layer => [layer.view, layer.className])).toEqual([['today', 'pwa-tab-panel'], ['upcoming', 'pwa-tab-retained']]);
	expect(tabs.mounts).toEqual({ today: 1, upcoming: 1 });
});

it('reverses a switch before it settles without retaining either tab', () => {
	const tabs = setup();
	tabs.select('upcoming');
	tabs.select('today');
	expect(tabs.layers()).toEqual([
		{ view: 'today', className: 'pwa-tab-panel', hidden: false, leaving: false, opacity: '1', zIndex: '2' },
		{ view: 'upcoming', className: 'pwa-tab-panel', hidden: false, leaving: true, opacity: '1', zIndex: '1' },
	]);
	tabs.settle();
	expect(tabs.layers().map(layer => [layer.view, layer.className])).toEqual([['today', 'pwa-tab-panel'], ['upcoming', 'pwa-tab-retained']]);
	expect(tabs.mounts).toEqual({ today: 1, upcoming: 1 });
});
