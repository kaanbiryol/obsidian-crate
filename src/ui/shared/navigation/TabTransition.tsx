import React, { Activity, useCallback, useLayoutEffect, useRef, useState } from 'react';

interface TabContent {
	viewKey: string;
	children: React.ReactNode;
}

/**
 * `order` sets the paint order of the layers in the dissolve. Settled layers
 * that are not selected stay mounted but hidden, so returning to a tab reuses
 * its rows instead of mounting them again.
 */
interface TabLayer extends TabContent { id: number; entry: number; order: number; preparing: boolean; retained: boolean }

/** Dissolve screens without changing their paint order when a switch reverses. */
export function TabTransition({ viewKey, children }: TabContent) {
	const container = useRef<HTMLDivElement>(null);
	const featureEntryPainted = useRef(false);
	const nodes = useRef(new Map<number, HTMLDivElement>());
	const shownEntries = useRef(new Map<number, number>());
	const [{ layers, nextId }, setLayers] = useState<{ layers: TabLayer[]; nextId: number }>({
		layers: [{ viewKey, children, id: 0, entry: 0, order: 0, preparing: false, retained: false }], nextId: 1,
	});
	const selected = layers.find(layer => layer.viewKey === viewKey);

	// New and retained screens go underneath the painted stack. Keep the departing
	// content painted until the dissolve settles, including across rapid reversals.
	if (!selected || selected.retained) {
		const order = Math.min(0, ...layers.filter(layer => !layer.retained).map(layer => layer.order)) - 1;
		const entering = { viewKey, children, entry: nextId, order, preparing: true, retained: false };
		setLayers({ nextId: nextId + 1, layers: selected
			? layers.map(layer => layer === selected ? { ...layer, ...entering } : layer)
			: [...layers, { ...entering, id: nextId }] });
	} else if (selected.children !== children) {
		setLayers({ nextId, layers: layers.map(layer => layer === selected ? { ...layer, children } : layer) });
	}

	const retainDepartedLayers = useCallback(() => {
		setLayers(current => current.layers.every(layer => layer.retained || (layer.viewKey === viewKey && !layer.preparing)) ? current : {
			...current, layers: current.layers.map(layer => ({ ...layer, preparing: false, retained: layer.viewKey !== viewKey })),
		});
	}, [viewKey]);

	const finishTransition = useCallback(() => {
		const panels = Array.from(container.current?.querySelectorAll<HTMLElement>(':scope > .pwa-tab-panel') ?? []);
		if (panels.every(panel => (panel.ownerDocument.defaultView ?? window).getComputedStyle(panel).opacity === panel.style.opacity)) {
			retainDepartedLayers();
		}
	}, [retainDepartedLayers]);

	useLayoutEffect(() => {
		const panel = container.current?.closest('.crate-feature-panel, .plugin-workspace-panel');
		if (!panel) return;
		// A retained tab need not render when its feature leaves or finishes
		// entering. Reset the handoff guard even when only the shell updates.
		const owner = panel.ownerDocument.defaultView ?? window;
		const observer = new owner.MutationObserver(() => { featureEntryPainted.current = false; });
		observer.observe(panel, { attributes: true, attributeFilter: ['data-entering'] });
		return () => observer.disconnect();
	}, []);

	useLayoutEffect(() => {
		// The feature shell already owns the dissolve when returning from Reading.
		// Returning to the same tab must also settle an interrupted local fade;
		// its view key and cleanup callbacks have not changed in that case.
		const panel = container.current?.closest('.crate-feature-panel, .plugin-workspace-panel');
		const entering = panel?.getAttribute('data-entering') === 'true';
		if (!entering) { featureEntryPainted.current = false; return; }
		if (featureEntryPainted.current) return;
		retainDepartedLayers();
		// Only settle the initial handoff. Once it has painted, another tab tap
		// needs its own fade even if the outer feature dissolve is still running.
		const owner = container.current?.ownerDocument.defaultView ?? window;
		const frame = owner.requestAnimationFrame(() => { featureEntryPainted.current = panel?.getAttribute('data-entering') === 'true'; });
		return () => owner.cancelAnimationFrame(frame);
	});

	useLayoutEffect(() => {
		// Settling and returning to a tab can share a commit, so a returning layer
		// may reuse a node that is still transparent. Enter it opaque, without
		// its native transition, exactly once per entry.
		for (const layer of layers) {
			const node = nodes.current.get(layer.id);
			if (layer.retained || !layer.preparing || !node || shownEntries.current.get(layer.id) === layer.entry) continue;
			shownEntries.current.set(layer.id, layer.entry);
			node.dataset.tabEntering = '';
			void (node.ownerDocument.defaultView ?? window).getComputedStyle(node).opacity;
			delete node.dataset.tabEntering;
		}
	}, [layers]);

	useLayoutEffect(() => {
		// Covers a reversal before the browser starts a transition. transitionend
		// owns normal cleanup; the timeout recovers if the browser cancels it.
		const owner = container.current?.ownerDocument.defaultView ?? window;
		const frame = owner.requestAnimationFrame(finishTransition);
		const timeout = owner.setTimeout(retainDepartedLayers, 1000);
		return () => { owner.cancelAnimationFrame(frame); owner.clearTimeout(timeout); };
	}, [retainDepartedLayers, finishTransition]);

	// Paint order comes from `order`, not DOM order: moving a painted layer's
	// node would restart its native transition and lose its scroll position.
	const painted = layers.filter(layer => !layer.retained).sort((a, b) => a.order - b.order);
	const selectedRank = painted.findIndex(layer => layer.viewKey === viewKey);
	return <div ref={container} className="pwa-tab-transition">
		{layers.map(layer => {
			// Retained layers leave `.pwa-tab-panel`, which names the layers in the dissolve.
			if (layer.retained) return <div key={layer.id} className="pwa-tab-retained" data-tab-view={layer.viewKey} hidden inert aria-hidden>
				<Activity mode="hidden">{layer.children}</Activity>
			</div>;
			const rank = painted.indexOf(layer);
			const leaving = layer.viewKey !== viewKey;
			return <div key={layer.id} ref={node => {
				if (node) nodes.current.set(layer.id, node);
				else nodes.current.delete(layer.id);
			}} className="pwa-tab-panel" data-tab-view={layer.viewKey}
				data-preparing={layer.preparing || undefined}
				data-leaving={leaving || undefined}
				inert={leaving} aria-hidden={leaving || undefined}
				style={{ zIndex: rank + 1, opacity: rank <= selectedRank ? 1 : 0 }}
				onTransitionEnd={event => {
					if (event.target === event.currentTarget && event.propertyName === 'opacity') finishTransition();
				}}><Activity mode="visible">{layer.children}</Activity></div>;
		})}
	</div>;
}
