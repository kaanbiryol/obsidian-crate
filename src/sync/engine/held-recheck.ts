import { decodePendingChange } from '../pending/pending-change';
import type { SyncSettings } from '../settings';

/** Held paths a later sync rechecks one by one, in metadata requests of 50; beyond this
 * a full comparison with the server is cheaper. */
export const MAX_HELD_RECHECK_PATHS = 500;

/** The paths of `heldKeys`, pending keys a sync leaves alone. A rename's old name is
 * deleted only after its new name uploads, so it waits with it. */
export function resolveHeldPaths(heldKeys: readonly string[], renameDependencies: Readonly<Record<string, string>>): Set<string> {
	const held = new Set(heldKeys.map(key => decodePendingChange(key).path));
	for (const [source, destination] of Object.entries(renameDependencies)) if (held.has(destination)) held.add(source);
	return held;
}

/** Saved requests that make a later sync recheck server state the changelog cursor has
 * already passed: a full comparison, or the held paths of an earlier sync. Settings are
 * read when called, so the owner may replace them. */
export class HeldRecheck {
	/** Counts full-sync requests, so a sync clears only the requests made before it read them. */
	private fullSyncRequestGeneration = 0;

	constructor(
		private readonly getSettings: () => SyncSettings,
		private readonly persistSettings: () => Promise<void>,
	) {}

	/** Whether a standard sync has saved server state to recheck. */
	recheckDue(): boolean {
		const settings = this.getSettings();
		return settings.fullSyncRequested === true || !!settings.heldRecheckPaths?.length;
	}

	/** Server files under a removed exclusion are already behind the changelog cursor, so
	 * only a full sync finds them. Saved at once, so a restart still runs it. */
	async requestFullSync(): Promise<void> {
		this.fullSyncRequestGeneration++;
		this.getSettings().fullSyncRequested = true;
		await this.persistSettings();
	}

	/** The pending full-sync request. `complete` clears it unless a newer one arrived. */
	pendingFullSyncRequest(): { complete(): void } | null {
		if (!this.getSettings().fullSyncRequested) return null;
		const requests = this.fullSyncRequestGeneration;
		return { complete: () => { if (requests === this.fullSyncRequestGeneration) delete this.getSettings().fullSyncRequested; } };
	}

	/** The cursor may now be past a remote change to a held file. If that file's local change
	 * is later discarded, nothing else brings the change back, so a later sync rechecks the
	 * file against the server. A successful sync rechecked every earlier path it did not
	 * hold; a failed one may not have. Too many paths fall back to one full comparison. */
	async rememberHeldPaths(held: ReadonlySet<string>, succeeded: boolean): Promise<void> {
		const settings = this.getSettings();
		const previous = settings.heldRecheckPaths ?? [];
		const next = [...new Set([...held, ...succeeded ? [] : previous])].sort();
		if (next.length > MAX_HELD_RECHECK_PATHS) {
			delete settings.heldRecheckPaths;
			await this.requestFullSync();
			return;
		}
		if (next.length === previous.length && next.every((path, index) => path === previous[index])) return;
		if (next.length) settings.heldRecheckPaths = next; else delete settings.heldRecheckPaths;
		await this.persistSettings();
	}
}
