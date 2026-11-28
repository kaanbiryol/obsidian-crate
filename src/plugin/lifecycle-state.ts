// Keyed by instance so a reloaded plugin never sees its predecessor's state.
const lifetimes = new WeakMap<object, AbortController>();
const syncReadiness = new WeakMap<object, Promise<void>>();

/** Work that starts before onload begins a lifecycle gets a provisional signal,
 * which the next beginPluginLifecycle aborts because that lifecycle did not start it. */
export function getPluginLifecycleSignal(plugin: object): AbortSignal {
	let controller = lifetimes.get(plugin);
	if (!controller) {
		controller = new AbortController();
		lifetimes.set(plugin, controller);
	}
	return controller.signal;
}

export function beginPluginLifecycle(plugin: object): AbortSignal {
	lifetimes.get(plugin)?.abort();
	const controller = new AbortController();
	lifetimes.set(plugin, controller);
	return controller.signal;
}

export function endPluginLifecycle(plugin: object): void {
	// Later lookups must see an ended lifecycle even if none was begun.
	const controller = lifetimes.get(plugin) ?? new AbortController();
	controller.abort();
	lifetimes.set(plugin, controller);
}

export function setSyncReady(plugin: object, ready: Promise<void>): void {
	syncReadiness.set(plugin, ready);
}

/** Settles once startup sync initialization has finished or was skipped. */
export function waitForSyncReady(plugin: object): Promise<void> {
	return syncReadiness.get(plugin) ?? Promise.resolve();
}

const settledStartupSyncs = new WeakSet<object>();
/** Records that the startup sync reached an outcome (or never ran), so local reminder state now
 * includes what other devices changed while this one was closed. */
export function markStartupSyncSettled(plugin: object): void { settledStartupSyncs.add(plugin); }
export function startupSyncSettled(plugin: object): boolean { return settledStartupSyncs.has(plugin); }
