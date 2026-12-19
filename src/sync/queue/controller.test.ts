import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingChangeKey } from '../pending/pending-change';
import { createEmptySyncResult } from '../sync-result';
import { ReconnectNotice } from '../sync-attempt';
import type { SyncResult } from '../types';
import { SyncQueueController } from './controller';
import { createAbortError } from '../abort';

// Plugin timers run through `window`, which Node does not define.
beforeEach(() => { vi.stubGlobal('window', globalThis); });

function createController(options: Partial<{
	automaticSync: boolean;
	destroyed: boolean;
	maxDebounceWaitMs: number;
	shouldIgnore: (path: string) => boolean;
}> = {}) {
	const updateState = vi.fn();
	// A flush stops at the configuration check, so its calls count flushes.
	const isConfigured = vi.fn(() => false);
	const controller = new SyncQueueController({
		finishInitialSetup: async () => {},
		maxFileBytes: () => 25 * 1024 * 1024,
		uploadPreparedFiles: async () => {},
		deleteRemoteFiles: async () => [],
		automaticSyncEnabled: () => options.automaticSync ?? false,
		recoverUploads: async () => {},
		apiConfigured: isConfigured,
		localManifest: { getEntry: () => undefined, renameDestination: () => undefined, save: async () => {} },
		shouldIgnore: options.shouldIgnore ?? ((path: string) => path.startsWith('.trash/')),
		updateState,
		setLastSync: vi.fn(),
		reconnectNotice: new ReconnectNotice(),
		signal: options.destroyed ? AbortSignal.abort(createAbortError('Sync engine destroyed')) : new AbortController().signal,
		getStatus: () => 'idle',
		verifyPendingPaths: async () => [],
		prepareUploadFromPath: async () => null,
		getDebounceDelayMs: () => 25,
		maxDebounceWaitMs: options.maxDebounceWaitMs ?? 30_000,
		reconcile: async () => createEmptySyncResult(),
		onFlushResult: vi.fn(),
	});
	return {
		controller,
		updateState,
		flushes: isConfigured,
		pending: () => controller.getPendingKeys(),
		revisions: () => [...controller.snapshotPendingRevisions().keys()],
	};
}

function createSyncResult(overrides: Partial<SyncResult> = {}): SyncResult {
	return {
		...createEmptySyncResult(),
		...overrides,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('queue event handlers', () => {
	it('keeps literal delete-prefixed names independent during edits, deletes and renames', () => {
		const h = createController();
		h.controller.onFileChange({ path: 'note.md', kind: 'file' });
		h.controller.onFileChange({ path: 'delete:note.md', kind: 'file' });
		h.controller.onFileDelete({ path: 'note.md', kind: 'file' });
		expect(h.pending()).toEqual(['delete:note.md', pendingChangeKey('delete', 'note.md')]);
		h.controller.onFileRename({ path: 'renamed.md' } as never, 'delete:note.md');
		expect(h.pending()).toEqual([
			pendingChangeKey('delete', 'note.md'), pendingChangeKey('delete', 'delete:note.md'), 'renamed.md',
		]);
		expect(h.revisions()).toEqual(h.pending());
	});

	it('settles the matching deletion without clearing a newer edit to a prefixed filename', () => {
		const h = createController();
		h.controller.onFileChange({ path: 'delete:note.md', kind: 'file' });
		h.controller.onFileDelete({ path: 'note.md', kind: 'file' });
		const revisions = h.controller.snapshotPendingRevisions();
		h.controller.onFileChange({ path: 'delete:note.md', kind: 'file' });
		h.controller.settleSyncResult(createSyncResult({ uploadedPaths: ['delete:note.md'], deletedPaths: ['note.md'] }), revisions);
		expect(h.pending()).toEqual(['delete:note.md']);
		expect(h.revisions()).toEqual(['delete:note.md']);
	});

	it('queues file changes for syncable paths', () => {
		const h = createController();

		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });

		expect(h.controller.hasPendingKey('notes/a.md')).toBe(true);
		expect(h.updateState).toHaveBeenCalledExactlyOnceWith({ pendingChanges: 1 });
	});

	it('queues delete markers for syncable paths', () => {
		const h = createController();

		h.controller.onFileDelete({ path: 'notes/a.md', kind: 'file' });

		expect(h.controller.hasPendingKey(pendingChangeKey('delete', 'notes/a.md'))).toBe(true);
		expect(h.updateState).toHaveBeenCalledExactlyOnceWith({ pendingChanges: 1 });
	});

	it('handles rename transitions across ignored boundaries', () => {
		const h = createController();

		h.controller.onFileRename({ path: '.trash/a.md' } as never, 'notes/a.md');
		h.controller.onFileRename({ path: 'notes/b.md' } as never, '.trash/b.md');

		expect(h.controller.hasPendingKey(pendingChangeKey('delete', 'notes/a.md'))).toBe(true);
		expect(h.controller.hasPendingKey('notes/b.md')).toBe(true);
		expect(h.controller.hasPendingKey('.trash/b.md')).toBe(false);
		expect(h.updateState.mock.calls).toEqual([[{ pendingChanges: 1 }], [{ pendingChanges: 2 }]]);
	});

	it('does not queue deleted folders as files', () => {
		const h = createController({ automaticSync: true });
		const folder = { path: 'Fake conflicts', kind: 'folder' as const };
		h.controller.onFileDelete(folder);
		expect(h.pending()).toEqual([]);
		expect(h.updateState).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('debounced flush', () => {
	it('triggers flush after delay and starts a new wait window afterwards', async () => {
		const h = createController({ automaticSync: true, maxDebounceWaitMs: 40 });
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });

		await vi.advanceTimersByTimeAsync(24);
		expect(h.flushes).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(h.flushes).toHaveBeenCalledTimes(1);

		// The flush cleared the timer and the maximum-wait start, so later edits
		// restart the countdown rather than flushing at once.
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(20);
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		expect(h.flushes).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(25);
		expect(h.flushes).toHaveBeenCalledTimes(2);
	});

	it('no-ops when queue is destroyed', async () => {
		const h = createController({ automaticSync: true, destroyed: true });

		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(25);

		expect(h.flushes).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('fires immediately when max-wait is exceeded', async () => {
		const h = createController({ automaticSync: true, maxDebounceWaitMs: 50 });
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(20);
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(20);
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(20);
		expect(h.flushes).not.toHaveBeenCalled();

		// 60ms after the first edit, past the 50ms maximum wait.
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });

		expect(h.flushes).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(25);
		expect(h.flushes).toHaveBeenCalledTimes(1);
	});
});

describe('settleSyncResult', () => {
	it('removes successful uploaded, downloaded, merged, and deleted paths from the queue', async () => {
		const h = createController({ automaticSync: true });
		h.controller.onFileChange({ path: 'notes/uploaded.md', kind: 'file' });
		h.controller.onFileChange({ path: 'notes/downloaded.md', kind: 'file' });
		h.controller.onFileChange({ path: 'notes/merged.md', kind: 'file' });
		h.controller.onFileDelete({ path: 'notes/deleted.md', kind: 'file' });
		h.updateState.mockClear();

		h.controller.settleSyncResult(
			createSyncResult({
				uploadedPaths: ['notes/uploaded.md'],
				downloadedPaths: ['notes/downloaded.md'],
				mergedPaths: ['notes/merged.md'],
				deletedPaths: ['notes/deleted.md'],
			}),
			h.controller.snapshotPendingRevisions(),
		);

		expect(h.pending()).toEqual([]);
		expect(h.updateState).toHaveBeenCalledWith({ pendingChanges: 0 });
		// Clearing the last pending path cancels the scheduled flush.
		await vi.advanceTimersByTimeAsync(25);
		expect(h.flushes).not.toHaveBeenCalled();
	});

	it('keeps unrelated pending paths and updates the pending count', async () => {
		const h = createController({ automaticSync: true });
		h.controller.onFileChange({ path: 'notes/uploaded.md', kind: 'file' });
		h.controller.onFileChange({ path: 'notes/still-pending.md', kind: 'file' });
		h.updateState.mockClear();

		h.controller.settleSyncResult(
			createSyncResult({ uploadedPaths: ['notes/uploaded.md'] }),
			h.controller.snapshotPendingRevisions(),
		);

		expect(h.pending()).toEqual(['notes/still-pending.md']);
		expect(h.updateState).toHaveBeenCalledWith({ pendingChanges: 1 });
		await vi.advanceTimersByTimeAsync(25);
		expect(h.flushes).toHaveBeenCalledTimes(1);
	});

	it('does not change the queue when the sync result failed', async () => {
		const h = createController({ automaticSync: true });
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		h.updateState.mockClear();

		h.controller.settleSyncResult(
			createSyncResult({ success: false, uploadedPaths: ['notes/a.md'] }),
			h.controller.snapshotPendingRevisions(),
		);

		expect(h.pending()).toEqual(['notes/a.md']);
		expect(h.updateState).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(25);
		expect(h.flushes).toHaveBeenCalledTimes(1);
	});

	it('settles the revision of an unchanged file the flush skips', async () => {
		const h = createController({ automaticSync: true });
		h.flushes.mockReturnValue(true);
		h.controller.onFileChange({ path: 'notes/unchanged.md', kind: 'file' });
		expect(h.revisions()).toEqual(['notes/unchanged.md']);
		await vi.advanceTimersByTimeAsync(25);
		expect(h.flushes).toHaveBeenCalled();
		expect(h.pending()).toEqual([]);
		expect(h.revisions()).toEqual([]);
	});

	it('keeps a newer event for the same path during sync reconciliation', () => {
		const h = createController();
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		const revisions = h.controller.snapshotPendingRevisions();
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });
		const newer = h.controller.snapshotPendingRevisions().get('notes/a.md');
		h.updateState.mockClear();

		h.controller.settleSyncResult(
			createSyncResult({ uploadedPaths: ['notes/a.md'] }),
			revisions,
		);

		expect(h.pending()).toEqual(['notes/a.md']);
		expect(newer).toBeGreaterThan(revisions.get('notes/a.md')!);
		expect(h.controller.snapshotPendingRevisions().get('notes/a.md')).toBe(newer);
		expect(h.updateState).not.toHaveBeenCalled();
	});

	it('coalesces opposite upload and delete events for one path', () => {
		const h = createController();
		h.controller.onFileDelete({ path: 'notes/a.md', kind: 'file' });
		h.controller.onFileChange({ path: 'notes/a.md', kind: 'file' });

		expect(h.pending()).toEqual(['notes/a.md']);
		expect(h.revisions()).toEqual(['notes/a.md']);
	});
});

describe('exclusion changes', () => {
	it('drops queued uploads and deletes under a new exclusion and publishes the pending count', () => {
		let excluded = false;
		const h = createController({ shouldIgnore: path => excluded && path.startsWith('Private/') });
		h.controller.onFileChange({ path: 'Private/a.md', kind: 'file' });
		h.controller.onFileDelete({ path: 'Private/old.md', kind: 'file' });
		h.controller.onFileChange({ path: 'notes/b.md', kind: 'file' });
		h.updateState.mockClear();

		excluded = true;
		h.controller.settingsChanged();

		expect(h.pending()).toEqual(['notes/b.md']);
		expect(h.revisions()).toEqual(['notes/b.md']);
		expect(h.updateState).toHaveBeenCalledWith({ pendingChanges: 1 });
	});

	it('publishes an empty queue when every queued change is excluded', () => {
		let excluded = false;
		const h = createController({ shouldIgnore: path => excluded && path.startsWith('Private/') });
		h.controller.onFileChange({ path: 'Private/a.md', kind: 'file' });
		h.updateState.mockClear();

		excluded = true;
		h.controller.settingsChanged();

		expect(h.pending()).toEqual([]);
		expect(h.updateState).toHaveBeenCalledExactlyOnceWith({ pendingChanges: 0 });
	});

	function createFlushingController(isExcluded: () => boolean) {
		let recover: () => Promise<void> = async () => { throw new Error('offline'); };
		const prepared: string[] = [];
		const deleted: string[] = [];
		const controller = new SyncQueueController({
			finishInitialSetup: async () => {},
			maxFileBytes: () => 25 * 1024 * 1024,
			uploadPreparedFiles: async () => {},
			deleteRemoteFiles: async files => { deleted.push(...files.map(file => file.path)); return []; },
			automaticSyncEnabled: () => true,
			recoverUploads: () => recover(),
			apiConfigured: () => true,
			localManifest: {
				getEntry: () => ({ hash: 'a'.repeat(64), size: 1, modified: '2026-10-01T00:00:00.000Z' }),
				renameDestination: () => undefined, save: async () => {},
			},
			shouldIgnore: path => isExcluded() && path.startsWith('Private/'),
			updateState: vi.fn(),
			setLastSync: vi.fn(),
			reconnectNotice: new ReconnectNotice(),
			signal: new AbortController().signal,
			getStatus: () => 'idle',
			verifyPendingPaths: async () => [],
			prepareUploadFromPath: async path => { prepared.push(path); return null; },
			getDebounceDelayMs: () => 25,
			maxDebounceWaitMs: 30_000,
			reconcile: async () => createEmptySyncResult(),
			onFlushResult: vi.fn(),
		});
		return { controller, prepared, deleted, setRecover: (next: () => Promise<void>) => { recover = next; } };
	}

	it('does not send changes queued before an exclusion when a backed-off flush retries', async () => {
		let excluded = false;
		const h = createFlushingController(() => excluded);
		h.controller.onFileChange({ path: 'notes/b.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(25);
		// Offline: the flush failed and backs off. Edits keep arriving meanwhile.
		h.controller.onFileChange({ path: 'Private/a.md', kind: 'file' });
		h.controller.onFileDelete({ path: 'Private/old.md', kind: 'file' });

		excluded = true;
		h.controller.settingsChanged();
		h.setRecover(async () => {});
		await vi.advanceTimersByTimeAsync(5 * 60_000);

		expect(h.prepared).toEqual(['notes/b.md']);
		expect(h.deleted).toEqual([]);
		expect(h.controller.getPendingKeys()).toEqual([]);
	});

	it('does not requeue a failed change in flight once its path is excluded', async () => {
		let excluded = false;
		const h = createFlushingController(() => excluded);
		let fail!: () => void;
		h.setRecover(() => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }));
		h.controller.onFileChange({ path: 'Private/a.md', kind: 'file' });
		h.controller.onFileChange({ path: 'notes/b.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(25);
		expect(h.controller.getPendingKeys()).toEqual(['Private/a.md', 'notes/b.md']);

		excluded = true;
		h.controller.settingsChanged();
		fail();
		await vi.advanceTimersByTimeAsync(0);

		expect(h.controller.getPendingKeys()).toEqual(['notes/b.md']);
	});
});

describe('large upload pacing', () => {
	function createPacedController(debounceDelayMs = 25) {
		const prepared: string[] = [];
		const controller = new SyncQueueController({
			finishInitialSetup: async () => {},
			maxFileBytes: () => 25 * 1024 * 1024,
			uploadPreparedFiles: async () => {},
			deleteRemoteFiles: async () => [],
			automaticSyncEnabled: () => true,
			recoverUploads: async () => {},
			apiConfigured: () => true,
			localManifest: {
				getEntry: (path: string) => ({ hash: 'a'.repeat(64), size: path.endsWith('.excalidraw') ? 2 * 1024 * 1024 : 100, modified: '2026-10-01T00:00:00.000Z' }),
				renameDestination: () => undefined, save: async () => {},
			},
			shouldIgnore: () => false,
			updateState: vi.fn(),
			setLastSync: vi.fn(),
			reconnectNotice: new ReconnectNotice(),
			signal: new AbortController().signal,
			getStatus: () => 'idle',
			verifyPendingPaths: async () => [],
			prepareUploadFromPath: async (path: string) => { prepared.push(path); return null; },
			getDebounceDelayMs: () => debounceDelayMs,
			maxDebounceWaitMs: 30_000,
			reconcile: async () => createEmptySyncResult(),
			onFlushResult: vi.fn(),
		});
		return { controller, prepared };
	}

	it('holds an edited large file until it is quiet for a minute while small files flush', async () => {
		const h = createPacedController();
		h.controller.onFileChange({ path: 'drawing.excalidraw', kind: 'file' });
		h.controller.onFileChange({ path: 'note.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(30);
		expect(h.prepared).toEqual(['note.md']);
		expect(h.controller.getPendingKeys()).toEqual(['drawing.excalidraw']);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.prepared).toEqual(['note.md', 'drawing.excalidraw']);
	});

	it('uploads a large file edited without pause after five minutes', async () => {
		const h = createPacedController();
		for (let elapsed = 0; elapsed < 5 * 60_000; elapsed += 30_000) {
			h.controller.onFileChange({ path: 'drawing.excalidraw', kind: 'file' });
			await vi.advanceTimersByTimeAsync(30_000);
		}
		expect(h.prepared).toEqual(['drawing.excalidraw']);
	});

	// Saves closer together than the debounce delay must still flush at the maximum wait.
	it('flushes a note saved every two seconds within the maximum wait while a large file is held', async () => {
		const h = createPacedController(5_000);
		h.controller.onFileChange({ path: 'drawing.excalidraw', kind: 'file' });
		h.controller.onFileChange({ path: 'note.md', kind: 'file' });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(h.prepared).toEqual(['note.md']);
		for (let elapsed = 0; elapsed < 32_000; elapsed += 2_000) {
			h.controller.onFileChange({ path: 'note.md', kind: 'file' });
			await vi.advanceTimersByTimeAsync(2_000);
		}
		expect(h.prepared).toEqual(['note.md', 'note.md']);
	});

	it('uploads a large file saved every few seconds once its five minutes pass', async () => {
		const h = createPacedController(5_000);
		for (let elapsed = 0; elapsed < 5 * 60_000 + 30_000; elapsed += 3_000) {
			h.controller.onFileChange({ path: 'drawing.excalidraw', kind: 'file' });
			await vi.advanceTimersByTimeAsync(3_000);
		}
		expect(h.prepared).toEqual(['drawing.excalidraw']);
	});
});
