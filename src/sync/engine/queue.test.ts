import type { BatchUploadFile } from '../../protocol/sync-types';
import { base64ToArrayBuffer } from '@/platform/base64';
import { pendingChangeKey } from '../pending/pending-change';
import { MAX_FILE_SIZE_BYTES } from '../../protocol/sync-limits';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../runtime/runtime-test-harness';
import { HttpError } from '../worker-api/client';
import { Notice } from '../../test/mocks/obsidian';
import { AUTH_ERROR_MESSAGE } from '../sync-attempt';
import type { SyncResult } from '../types';
import {
	createHarness,
	createSyncResult,
	spyOnIncrementalSync,
	toArrayBuffer,
	type Harness,
} from './engine-test-harness';

// Plugin timers run through `window`, which Node does not define.
beforeEach(() => { vi.stubGlobal('window', globalThis); });

describe('SyncEngine event queue behavior', () => {
	let harness: Harness;

	beforeEach(() => {
		vi.useFakeTimers();
		harness = createHarness();
		// Keep per-file fault/delay fixtures while the queue sends shared batches.
		harness.api.batchUpload.mockImplementation(async (files: BatchUploadFile[]) => ({
			success: true,
			results: await Promise.all(files.map(file => harness.api.uploadFile(
				file.path, base64ToArrayBuffer(file.content), file.hash, file.size, file.contentType,
			))),
		}));
		harness.vault.adapter.stat.mockResolvedValue({ type: 'file', size: 1, mtime: 1700000000000 });
	});

	afterEach(() => {
		harness.engine.destroy();
		vi.useRealTimers();
	});

	it('does not flush queued edits after automatic sync is disabled', async () => {
		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		harness.engine.updateSettings({ ...harness.settings, automaticSync: false });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(harness.api.uploadFile).not.toHaveBeenCalled();
		expect(harness.engine.getPendingKeys()).toContain('notes/a.md');
	});

	it('notifies state listeners only when a file event changes the pending set', () => {
		const states: number[] = [];
		harness.hooks.onStateChange = state => states.push(state.pendingChanges);
		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		expect(states).toEqual([1]);
		// Autosaves of an already pending file only restart the countdown.
		for (let save = 0; save < 5; save++) harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		expect(states).toEqual([1]);
		// A delete replacing the pending upload changes the set at the same count.
		harness.engine.onFileDelete({ path: 'notes/a.md' } as never);
		harness.engine.onFileChange({ path: 'notes/b.md' } as never);
		expect(states).toEqual([1, 1, 2]);
		expect(harness.engine.getPendingKeys()).toEqual([pendingChangeKey('delete', 'notes/a.md'), 'notes/b.md']);
	});

	it('queues remote delete when renaming from syncable path into ignored path', () => {
		harness.engine.onFileRename({ path: '.trash/note.md' } as never, 'notes/note.md');

		const pendingKeys = harness.engine.getPendingKeys();
		expect(pendingKeys.includes(pendingChangeKey('delete', 'notes/note.md'))).toBe(true);
		expect(pendingKeys.includes('.trash/note.md')).toBe(false);
	});

	it('queues upload when renaming from ignored path into syncable path', () => {
		harness.engine.onFileRename({ path: 'notes/note.md' } as never, '.trash/note.md');

		const pendingKeys = harness.engine.getPendingKeys();
		expect(pendingKeys.includes(pendingChangeKey('delete', '.trash/note.md'))).toBe(false);
		expect(pendingKeys.includes('notes/note.md')).toBe(true);
	});

	it('settles an oversized file without failing the rest of its queued batch', async () => {
		const big = { path: 'notes/big.bin', extension: 'bin', stat: { size: MAX_FILE_SIZE_BYTES + 1, mtime: 1700000000000 } };
		const small = { path: 'notes/a.md', extension: 'md', stat: { size: 1, mtime: 1700000000000 } };
		harness.vault.getAbstractFileByPath.mockImplementation((path: string) => path === big.path ? big : small);
		harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
		harness.api.uploadFile.mockResolvedValue({ success: true, path: 'notes/a.md' });
		harness.engine.onFileChange({ path: big.path } as never);
		harness.engine.onFileChange({ path: small.path } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();
		expect(harness.api.uploadFile).toHaveBeenCalledTimes(1);
		expect(harness.engine.getPendingKeys()).toEqual([]);
		expect(harness.engine.getState()).toMatchObject({ status: 'idle' });
	});

	it('emits idle state after flush with no pending paths left', async () => {
		const content = toArrayBuffer('A');
		harness.vault.getAbstractFileByPath.mockReturnValue({
			path: 'notes/a.md',
			extension: 'md',
			stat: { size: 1, mtime: 1700000000000 },
		});
		harness.vault.adapter.readBinary.mockResolvedValue(content);
		harness.api.uploadFile.mockResolvedValue({ success: true, path: 'notes/a.md' });

		const idlePendingCounts: number[] = [];
		harness.hooks.onStateChange = (state) => {
			if (state.status === 'idle') {
				idlePendingCounts.push(harness.engine.getPendingKeys().length);
			}
		};

		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();

		expect(idlePendingCounts.at(-1)).toBe(0);
	});

	it('lets other writers change vault files during a queue flush but not during a standard sync', async () => {
		harness.vault.getAbstractFileByPath.mockReturnValue({ path: 'notes/a.md', extension: 'md', stat: { size: 1, mtime: 1700000000000 } });
		harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
		harness.api.uploadFile.mockResolvedValue({ success: true, path: 'notes/a.md' });
		const syncing: Array<boolean | undefined> = [];
		harness.hooks.onStateChange = state => { if (state.status === 'syncing') syncing.push(state.writesVault); };
		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();
		expect(harness.api.uploadFile).toHaveBeenCalled();
		// A flush only uploads and deletes on the server.
		expect(syncing.length).toBeGreaterThan(0);
		expect(syncing.every(writes => writes === false)).toBe(true);
		syncing.length = 0;
		spyOnIncrementalSync(harness.engine, createSyncResult());
		await harness.engine.sync();
		expect(syncing.length).toBeGreaterThan(0);
		expect(syncing.every(writes => writes === true)).toBe(true);
	});

	it.each(['failed', 'pending'])('reports successful automatic uploads while reminder settings are %s', async status => {
		const pending = createDeferred<void>();
		const prepare = vi.fn(() => status === 'failed' ? Promise.reject(new Error('settings unavailable')) : pending.promise);
		harness.hooks.prepareReminderScope = prepare;
		const content = toArrayBuffer('A');
		harness.vault.getAbstractFileByPath.mockReturnValue({
			path: 'notes/a.md',
			extension: 'md',
			stat: { size: 1, mtime: 1700000000000 },
		});
		harness.vault.adapter.readBinary.mockResolvedValue(content);
		harness.api.uploadFile.mockResolvedValue({ success: true, path: 'notes/a.md' });
		const onQueueSyncResult = vi.fn(async () => {});
		harness.hooks.onAutomaticSyncResult = onQueueSyncResult;

		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();

		expect(onQueueSyncResult).toHaveBeenCalledWith(expect.objectContaining({
			success: true,
			uploaded: 1,
			uploadedPaths: ['notes/a.md'],
		}));
		expect(prepare).toHaveBeenCalledOnce();
		pending.resolve();
		harness.engine.destroy();
	});

	it('records a successful flush in settings for the runtime to persist', async () => {
		harness.vault.getAbstractFileByPath.mockReturnValue({ path: 'notes/a.md', extension: 'md', stat: { size: 1, mtime: 1700000000000 } });
		harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
		harness.api.uploadFile.mockResolvedValue({ success: true, path: 'notes/a.md' });
		const settingsAtReport: Array<string | null> = [];
		harness.hooks.onAutomaticSyncResult = () => { settingsAtReport.push(harness.settings.lastSync); };

		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();

		const { lastSync } = harness.engine.getState();
		expect(lastSync).not.toBeNull();
		expect(settingsAtReport).toEqual([lastSync]);
	});

	describe('reconnect notice', () => {
		const unauthorized = () => new HttpError('Unauthorized', 401);
		async function flushEdit(target: Harness = harness) {
			target.engine.onFileChange({ path: 'notes/a.md' } as never);
			await vi.advanceTimersByTimeAsync(5000);
			await target.engine.waitForIdle();
		}
		function editableFile(target: Harness) {
			target.vault.getAbstractFileByPath.mockReturnValue({ path: 'notes/a.md', extension: 'md', stat: { size: 1, mtime: 1700000000000 } });
			target.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
		}

		beforeEach(() => {
			Notice.reset();
			editableFile(harness);
		});

		it('appears once while revoked access keeps failing flushes and syncs', async () => {
			harness.api.uploadFile.mockRejectedValue(unauthorized());
			await flushEdit();
			await flushEdit();
			harness.api.getManifest.mockRejectedValue(unauthorized());
			await harness.engine.sync();
			await flushEdit();

			expect(harness.engine.getState()).toMatchObject({ status: 'error', lastError: AUTH_ERROR_MESSAGE });
			expect(Notice.messages).toEqual([AUTH_ERROR_MESSAGE]);
		});

		it('appears again after a sync succeeds', async () => {
			harness.api.uploadFile.mockRejectedValue(unauthorized());
			await flushEdit();
			harness.api.uploadFile.mockResolvedValue({ success: true, path: 'notes/a.md' });
			await flushEdit();
			expect(harness.engine.getState()).toMatchObject({ status: 'idle', lastError: null });

			harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('B'));
			harness.api.uploadFile.mockRejectedValue(unauthorized());
			await flushEdit();
			expect(Notice.messages).toEqual([AUTH_ERROR_MESSAGE, AUTH_ERROR_MESSAGE]);
		});

		it('appears again for a new connection', async () => {
			harness.api.uploadFile.mockRejectedValue(unauthorized());
			await flushEdit();
			const reconnected = createHarness();
			reconnected.api.batchUpload.mockRejectedValue(unauthorized());
			editableFile(reconnected);
			try {
				await flushEdit(reconnected);
			} finally {
				reconnected.engine.destroy();
			}
			expect(Notice.messages).toEqual([AUTH_ERROR_MESSAGE, AUTH_ERROR_MESSAGE]);
		});
	});

	it('keeps new paths queued when they arrive during pending flush', async () => {
		const content = toArrayBuffer('A');
		harness.vault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'notes/a.md') {
				return {
					path,
					extension: 'md',
					stat: { size: 1, mtime: 1700000000000 },
				};
			}
			return null;
		});
		harness.vault.adapter.readBinary.mockResolvedValue(content);
		harness.api.uploadFile.mockImplementation(async () => {
			harness.engine.onFileChange({ path: 'notes/b.md' } as never);
			return { success: true, path: 'notes/a.md' };
		});

		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();

		const pendingKeys = harness.engine.getPendingKeys();
		expect(pendingKeys.includes('notes/a.md')).toBe(false);
		expect(pendingKeys.includes('notes/b.md')).toBe(true);
	});

	it('uploads a newer edit after settling an earlier upload of the same path', async () => {
		const path = 'notes/a.md';
		harness.vault.getAbstractFileByPath.mockReturnValue({
			path, extension: 'md', stat: { size: 1, mtime: 1700000000000 },
		});
		harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
		harness.api.uploadFile.mockImplementationOnce(async () => {
			harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('B'));
			harness.engine.onFileChange({ path } as never);
			return { success: true, path };
		}).mockResolvedValue({ success: true, path });

		harness.engine.onFileChange({ path } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();
		expect(harness.engine.getPendingKeys()).toContain(path);

		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();
		expect(harness.api.uploadFile.mock.calls.map(([, content]) => new TextDecoder().decode(content))).toEqual(['A', 'B']);
		expect(harness.engine.getPendingKeys()).toEqual([]);
	});

	it.each([
		{ nextPath: 'notes/a.md', firstSuccess: true },
		{ nextPath: 'notes/b.md', firstSuccess: true },
		{ nextPath: 'notes/a.md', firstSuccess: false },
	])('keeps $nextPath visible while an earlier flush finishes reporting (success: $firstSuccess)', async ({ nextPath, firstSuccess }) => {
		const reporting = createDeferred<void>();
		const reportingStarted = createDeferred<void>();
		const uploading = createDeferred<void>();
		const uploadingStarted = createDeferred<void>();
		harness.vault.getAbstractFileByPath.mockImplementation((path: string) => ({
			path, extension: 'md', stat: { size: 1, mtime: 1700000000000 },
		}));
		harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
		harness.api.uploadFile.mockResolvedValueOnce({ success: firstSuccess, path: 'notes/a.md', ...(!firstSuccess ? { error: 'Upload failed' } : {}) })
			.mockImplementationOnce(async path => {
				uploadingStarted.resolve();
				await uploading.promise;
				return { success: true, path };
			});
		const onQueueSyncResult = vi.fn(async () => {}).mockImplementationOnce(() => {
			reportingStarted.resolve();
			return reporting.promise;
		});
		harness.hooks.onAutomaticSyncResult = onQueueSyncResult;

		try {
			harness.engine.onFileChange({ path: 'notes/a.md' } as never);
			await vi.advanceTimersByTimeAsync(5000);
			await reportingStarted.promise;
			expect(onQueueSyncResult).toHaveBeenCalledOnce();

			harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('B'));
			harness.engine.onFileChange({ path: nextPath } as never);
			await vi.advanceTimersByTimeAsync(5000);
			await uploadingStarted.promise;
			expect(harness.api.uploadFile).toHaveBeenCalledTimes(2);
			expect(harness.engine.getPendingKeys()).toContain(nextPath);

			reporting.resolve();
			await vi.advanceTimersByTimeAsync(0);
			expect(harness.engine.getState().status).toBe('syncing');
			expect(harness.engine.getPendingKeys()).toContain(nextPath);
		} finally {
			reporting.resolve();
			uploading.resolve();
			await harness.engine.waitForIdle();
		}
		expect(harness.engine.getPendingKeys()).toEqual([]);
	});

	describe('queue reconciliation results', () => {
		const lostRace = { success: false, path: 'notes/a.md', status: 409, code: 'version_conflict' as const, error: 'Remote file changed' };

		beforeEach(() => {
			harness.vault.getAbstractFileByPath.mockReturnValue({ path: 'notes/a.md', extension: 'md', stat: { size: 1, mtime: 1700000000000 } });
			harness.vault.adapter.readBinary.mockResolvedValue(toArrayBuffer('A'));
			harness.api.uploadFile.mockResolvedValueOnce(lostRace).mockResolvedValue({ success: true, path: 'notes/a.md' });
		});

		it('records the reconciliation a lost upload race starts after the flush result', async () => {
			Object.assign(harness.api, { getFileMetadata: vi.fn().mockResolvedValue({ files: {} }) });
			const recorded: SyncResult[] = [];
			harness.hooks.onAutomaticSyncResult = result => { recorded.push(result); };

			harness.engine.onFileChange({ path: 'notes/a.md' } as never);
			await vi.advanceTimersByTimeAsync(5000);
			await vi.waitFor(() => expect(recorded).toHaveLength(2));
			await harness.engine.waitForIdle();

			expect(recorded.map(({ success, uploadedPaths }) => ({ success, uploadedPaths }))).toEqual([
				{ success: false, uploadedPaths: [] },
				{ success: true, uploadedPaths: ['notes/a.md'] },
			]);
			expect(harness.engine.getPendingKeys()).toEqual([]);
		});

		it('records nothing for a reconciliation refused while another sync runs', async () => {
			const getFileMetadata = vi.fn();
			Object.assign(harness.api, { getFileMetadata });
			const running = createDeferred<SyncResult>();
			spyOnIncrementalSync(harness.engine, null).mockReturnValue(running.promise);
			let manualSync: Promise<SyncResult> | undefined;
			const recorded: SyncResult[] = [];
			harness.hooks.onAutomaticSyncResult = result => {
				recorded.push(result);
				// A manual sync starts before the queued reconciliation does.
				manualSync ??= harness.engine.sync();
			};

			harness.engine.onFileChange({ path: 'notes/a.md' } as never);
			await vi.advanceTimersByTimeAsync(5000);
			await vi.advanceTimersByTimeAsync(0);
			running.resolve(createSyncResult());
			await manualSync;
			await harness.engine.waitForIdle();

			expect(manualSync).toBeDefined();
			expect(getFileMetadata).not.toHaveBeenCalled();
			expect(recorded).toEqual([expect.objectContaining({ success: false, uploadedPaths: [] })]);
		});
	});

	it('re-queues pending path when upload returns success false', async () => {
		const content = toArrayBuffer('A');
		harness.vault.getAbstractFileByPath.mockReturnValue({
			path: 'notes/a.md',
			extension: 'md',
			stat: { size: 1, mtime: 1700000000000 },
		});
		harness.vault.adapter.readBinary.mockResolvedValue(content);
		harness.api.uploadFile.mockResolvedValue({
			success: false,
			path: 'notes/a.md',
			error: 'quota exceeded',
		});

		harness.engine.onFileChange({ path: 'notes/a.md' } as never);
		await vi.advanceTimersByTimeAsync(5000);
		await harness.engine.waitForIdle();

		const pendingKeys = harness.engine.getPendingKeys();
		expect(pendingKeys.includes('notes/a.md')).toBe(true);
		expect(harness.engine.getState().status).toBe('error');
		expect(harness.engine.getState().lastError).toContain('quota exceeded');
	});
});
describe('SyncEngine explicit sync queue reconciliation', () => {
	it('clears queued paths that were handled by an explicit sync result', async () => {
		const harness = createHarness({ automaticSync: false });
		const result = createSyncResult();
		result.uploaded = 1;
		result.downloaded = 1;
		result.deleted = 1;
		result.uploadedPaths.push('notes/uploaded.md');
		result.downloadedPaths.push('notes/downloaded.md');
		result.deletedPaths.push('notes/deleted.md');
		spyOnIncrementalSync(harness.engine, result);

		harness.engine.onFileChange({ path: 'notes/uploaded.md' } as never);
		harness.engine.onFileChange({ path: 'notes/downloaded.md' } as never);
		harness.engine.onFileDelete({ path: 'notes/deleted.md' } as never);
		harness.engine.onFileChange({ path: 'notes/still-pending.md' } as never);

		const syncResult = await harness.engine.sync();

		const pendingKeys = harness.engine.getPendingKeys();
		expect(syncResult).toBe(result);
		expect(pendingKeys.includes('notes/uploaded.md')).toBe(false);
		expect(pendingKeys.includes('notes/downloaded.md')).toBe(false);
		expect(pendingKeys.includes(pendingChangeKey('delete', 'notes/deleted.md'))).toBe(false);
		expect(pendingKeys.includes('notes/still-pending.md')).toBe(true);
		expect(harness.engine.getState().pendingChanges).toBe(1);
		harness.engine.destroy();
	});

	it('clears pending state immediately when explicit sync handled all queued paths', async () => {
		const harness = createHarness({ automaticSync: false });
		const result = createSyncResult();
		result.uploaded = 1;
		result.uploadedPaths.push('notes/a.md');
		spyOnIncrementalSync(harness.engine, result);

		harness.engine.onFileChange({ path: 'notes/a.md' } as never);

		await harness.engine.sync();

		expect(harness.engine.getPendingKeys()).toEqual([]);
		expect(harness.engine.getState().pendingChanges).toBe(0);
		harness.engine.destroy();
	});
});
