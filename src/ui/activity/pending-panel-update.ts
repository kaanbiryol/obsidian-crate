import type { SyncActivityProgress, SyncState } from '../../sync/types';
import { isActivityBusy } from './activity-status';
import { formatShortSyncProgress, formatSyncProgress, syncProgressFraction } from './progress-label';

export interface PendingPanelView {
	state: SyncState;
	progress: SyncActivityProgress | null;
	pendingCount: number;
	/** Read only when the panel may be rebuilt, since it copies the pending list. */
	pendingKeys: () => string[];
	automaticSync: boolean;
	/** The panel shows the loading spinner's label. */
	hasLoadingLabel: boolean;
	/** The panel shows the pending file browser. */
	hasBrowser: boolean;
	/** The browser's controls are mounted, so its progress can be updated in place. */
	hasChecks: boolean;
	/** The pending keys and automatic sync setting the browser was last built with. */
	renderedPaths: readonly string[] | undefined;
	renderedAutomaticSync: boolean | undefined;
}

export type PendingPanelUpdate =
	| { kind: 'spinner'; text: string }
	| { kind: 'locked'; label: string; fraction: number | undefined }
	| { kind: 'unchanged' }
	| { kind: 'rebuild'; paths: string[]; showsBrowser: boolean };

/** How the Pending tab follows a sync state or progress change, without touching the DOM. */
export function pendingPanelUpdate(view: PendingPanelView): PendingPanelUpdate {
	const { state, progress } = view;
	const syncing = state.status === 'syncing' || !!progress;
	// A running sync shows pending files locked with progress in their footer; a spinner only without them.
	const lockedBrowser = syncing && view.pendingCount > 0;
	if (view.hasLoadingLabel && isActivityBusy(state, progress) && !lockedBrowser) {
		// Keep the spinner mounted through frequent progress updates.
		return { kind: 'spinner', text: syncing ? formatSyncProgress(progress, state.work) : 'Checking local files…' };
	}
	// A browser already in view stays mounted, locked, through the sync.
	if (syncing && view.hasChecks && view.hasBrowser) {
		const work = progress?.work ?? state.work;
		return { kind: 'locked', label: formatShortSyncProgress(progress, work), fraction: syncProgressFraction(work) };
	}
	const paths = view.pendingKeys();
	// Rebuilding the file browser discards its comparisons; keep it while the pending set is unchanged.
	const showsBrowser = paths.length > 0 && (lockedBrowser || !isActivityBusy(state, progress));
	const rendered = view.renderedPaths;
	// Automatic sync decides whether rows carry checkboxes, so changing it rebuilds the list.
	if (showsBrowser && rendered?.length === paths.length && rendered.every((key, index) => key === paths[index])
		&& view.renderedAutomaticSync === view.automaticSync && view.hasBrowser) return { kind: 'unchanged' };
	return { kind: 'rebuild', paths, showsBrowser };
}
