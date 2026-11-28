import { describe, expect, it, vi } from 'vitest';
import { pendingPanelUpdate, type PendingPanelView } from './pending-panel-update';
import type { SyncState } from '../../sync/types';

const idle: SyncState = { status: 'idle', lastSync: null, lastError: null, pendingChanges: 0, conflictCount: 0 };
const syncing: SyncState = { ...idle, status: 'syncing', work: { phase: 'uploading', current: 1, total: 4 } };
function view(overrides: Partial<PendingPanelView>): PendingPanelView {
	return {
		state: idle, progress: null, pendingCount: 0, pendingKeys: () => [], automaticSync: true,
		hasLoadingLabel: false, hasBrowser: false, hasChecks: false, renderedPaths: undefined, renderedAutomaticSync: undefined,
		...overrides,
	};
}

describe('pendingPanelUpdate', () => {
	it('keeps the spinner through a sync with nothing pending', () => {
		const pendingKeys = vi.fn(() => []);
		expect(pendingPanelUpdate(view({ state: syncing, hasLoadingLabel: true, pendingKeys }))).toEqual({ kind: 'spinner', text: 'Uploading 1 of 4 files' });
		expect(pendingPanelUpdate(view({ state: { ...idle, initializing: true }, hasLoadingLabel: true }))).toEqual({ kind: 'spinner', text: 'Checking local files…' });
		expect(pendingKeys).not.toHaveBeenCalled();
	});

	it('shows progress on a mounted browser while files are pending', () => {
		const pendingKeys = vi.fn(() => ['a.md']);
		expect(pendingPanelUpdate(view({ state: syncing, pendingCount: 1, pendingKeys, hasLoadingLabel: true, hasBrowser: true, hasChecks: true })))
			.toEqual({ kind: 'locked', label: 'Uploading 1 of 4', fraction: 0.25 });
		expect(pendingKeys).not.toHaveBeenCalled();
	});

	it('keeps a browser built for the same pending files and setting', () => {
		const shown = view({ pendingKeys: () => ['a.md', 'b.md'], pendingCount: 2, hasBrowser: true, hasChecks: true, renderedPaths: ['a.md', 'b.md'], renderedAutomaticSync: true });
		expect(pendingPanelUpdate(shown)).toEqual({ kind: 'unchanged' });
		expect(pendingPanelUpdate({ ...shown, renderedPaths: ['a.md'] })).toEqual({ kind: 'rebuild', paths: ['a.md', 'b.md'], showsBrowser: true });
		expect(pendingPanelUpdate({ ...shown, automaticSync: false })).toEqual({ kind: 'rebuild', paths: ['a.md', 'b.md'], showsBrowser: true });
		expect(pendingPanelUpdate({ ...shown, hasBrowser: false })).toEqual({ kind: 'rebuild', paths: ['a.md', 'b.md'], showsBrowser: true });
	});

	it('rebuilds without a browser while busy with nothing pending, and locked when a sync starts with files pending', () => {
		expect(pendingPanelUpdate(view({ state: syncing }))).toEqual({ kind: 'rebuild', paths: [], showsBrowser: false });
		expect(pendingPanelUpdate(view({ state: syncing, pendingCount: 1, pendingKeys: () => ['a.md'] }))).toEqual({ kind: 'rebuild', paths: ['a.md'], showsBrowser: true });
		// Still checking local files with no sync running: the list waits for the check.
		expect(pendingPanelUpdate(view({ state: { ...idle, initializing: true }, pendingCount: 1, pendingKeys: () => ['a.md'] }))).toEqual({ kind: 'rebuild', paths: ['a.md'], showsBrowser: false });
	});
});
