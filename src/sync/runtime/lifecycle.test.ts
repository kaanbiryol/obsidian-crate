import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncEngine } from '../engine/engine';
import { SyncApiClient } from '../worker-api/client';
import { SyncQueueController } from '../queue/controller';
import { createEmptySyncResult } from '../sync-result';
import type { SyncResult } from '../types';
import {
	createDeferred,
	createRuntimeHarness,
	flushMicrotasks,
	expectFileEventsAccepted,
	mockApiClient,
	type Deferred,
} from './runtime-test-harness';

// Plugin timers run through `window`, which Node does not define.
beforeEach(() => { vi.stubGlobal('window', globalThis); });

describe('SyncRuntime teardown and reinitialization', () => {
	const changes = ['connect', 'disconnect', 'encrypted address', 'reset address'] as const;
	function change(runtime: ReturnType<typeof createRuntimeHarness>['runtime'], action: typeof changes[number]) {
		switch (action) {
			case 'connect': return runtime.applyInfrastructureConfig({ workerUrl: 'https://new.example', authToken: 'new-token' });
			case 'disconnect': return runtime.clearSyncConfiguration();
			case 'encrypted address': return runtime.updateEncryptedServerAddress('https://new.example', new AbortController().signal,
				{ workerUrl: 'https://worker.example', authToken: 'auth-token' });
			case 'reset address': return runtime.updateEncryptionResetAddress('https://new.example');
		}
	}
	it.each(changes)('rejects %s after destruction before its queued work starts, without a cancelled caller signal', async action => {
		const { runtime, settings, secretStorage, persistSettings, plugin } = createRuntimeHarness({ lastSeq: 42 });
		const initialize = vi.spyOn(runtime, 'initialize');
		const pending = change(runtime, action);
		runtime.destroy();

		await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
		expect(settings.workerUrl).toBe('https://worker.example');
		expect(settings.lastSeq).toBe(42);
		expect(secretStorage.set).not.toHaveBeenCalled();
		expect(secretStorage.delete).not.toHaveBeenCalled();
		expect(plugin.app.vault.adapter.remove).not.toHaveBeenCalled();
		expect(persistSettings).not.toHaveBeenCalled();
		expect(initialize).not.toHaveBeenCalled();
	});

	it.each(changes)('rejects %s waiting behind a cancelled configuration operation', async action => {
		const { runtime, settings, secretStorage, persistSettings } = createRuntimeHarness({ lastSeq: 42 });
		const converted = createDeferred<void>();
		const operation = vi.fn(() => converted.promise);
		const setup = runtime.runEncryptionSetup(operation);
		await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
		const pending = change(runtime, action);
		const settled = Promise.allSettled([setup, pending]);
		runtime.destroy();
		converted.resolve();

		for (const result of await settled) {
			expect(result.status).toBe('rejected');
			if (result.status === 'rejected') expect(result.reason).toMatchObject({ name: 'AbortError' });
		}
		expect(settings.workerUrl).toBe('https://worker.example');
		expect(settings.lastSeq).toBe(42);
		expect(secretStorage.set).not.toHaveBeenCalled();
		expect(secretStorage.delete).not.toHaveBeenCalled();
		expect(persistSettings).not.toHaveBeenCalled();

		await runtime.applyInfrastructureConfig({ workerUrl: 'https://next.example', authToken: 'next-token' });
		expect(settings.workerUrl).toBe('https://next.example');
		expect(runtime.isInitialized()).toBe(true);
	});

	it('rejects a stale address update before stopping or changing a newer connection', async () => {
		const { runtime, settings, persistSettings } = createRuntimeHarness({ lastSeq: 42 });
		const destroy = vi.spyOn(runtime, 'destroy');
		await expect(runtime.applyInfrastructureConfig({ workerUrl: 'https://next.trycloudflare.com', authToken: 'token' }, undefined,
			{ workerUrl: 'https://obsolete.trycloudflare.com', authToken: 'token' })).rejects.toThrow('connection changed');
		expect(settings.workerUrl).toBe('https://worker.example');
		expect(settings.lastSeq).toBe(42);
		expect(destroy).not.toHaveBeenCalled();
		expect(persistSettings).not.toHaveBeenCalled();
	});
	let startupSyncs: Deferred<SyncResult>[];
	let queuedStartupSyncs: Deferred<SyncResult>[];

	beforeEach(() => {
		startupSyncs = [createDeferred<SyncResult>(), createDeferred<SyncResult>()];
		queuedStartupSyncs = [...startupSyncs];

		vi.spyOn(SyncEngine.prototype, 'initialize').mockResolvedValue(undefined);
		vi.spyOn(SyncEngine.prototype, 'sync').mockImplementation(async () => {
			const nextSync = queuedStartupSyncs.shift();
			return nextSync ? nextSync.promise : createEmptySyncResult();
		});
		vi.spyOn(SyncQueueController.prototype as unknown as { debouncedSync(): void }, 'debouncedSync').mockImplementation(() => {});
	});

	afterEach(async () => {
		for (const startupSync of startupSyncs) {
			startupSync.resolve(createEmptySyncResult());
		}
		await flushMicrotasks();
		vi.restoreAllMocks();
	});

	it('keeps events paused until the latest startup sync finishes after reinitialize', async () => {
		const { runtime } = createRuntimeHarness();
		const destroy = vi.spyOn(SyncEngine.prototype, 'destroy');

		await runtime.initialize();
		await runtime.initialize();

		expect(destroy).toHaveBeenCalledTimes(1);
		expectFileEventsAccepted(runtime, false);

		startupSyncs[0]?.resolve(createEmptySyncResult());
		await flushMicrotasks();

		expectFileEventsAccepted(runtime, false);

		runtime.onFileChange({ path: 'notes/still-blocked.md' } as never);
		expect(runtime.getPendingKeys()).toEqual([]);

		startupSyncs[1]?.resolve(createEmptySyncResult());
		await vi.waitFor(() => {
			expectFileEventsAccepted(runtime, true);
		});

		runtime.onFileChange({ path: 'notes/active.md' } as never);
		// The latest startup sync queues the event it deferred.
		expect(runtime.getPendingKeys()).toEqual(['notes/still-blocked.md', 'notes/active.md']);
	});

	it('does not re-enable events after destroy while startup sync is in flight', async () => {
		const { runtime } = createRuntimeHarness();

		await runtime.initialize();
		runtime.destroy();

		expectFileEventsAccepted(runtime, false);

		startupSyncs[0]?.resolve(createEmptySyncResult());
		await flushMicrotasks();

		expectFileEventsAccepted(runtime, false);
		runtime.onFileChange({ path: 'notes/after-destroy.md' } as never);
		expect(runtime.getPendingKeys()).toEqual([]);
	});

	it('stops immediately, drains old work, and leaves manual sync available without restarting automatic sync', async () => {
		const { runtime, settings, secretStorage, persistSettings } = createRuntimeHarness({ lastSeq: 42 });
		const signals = vi.spyOn(SyncApiClient.prototype, 'setAbortSignal');
		const drained = createDeferred<void>();
		const waitForIdle = vi.spyOn(SyncEngine.prototype, 'waitForIdle').mockReturnValueOnce(drained.promise);
		const initialize = vi.spyOn(SyncEngine.prototype, 'initialize');
		await runtime.initialize();
		const oldSignal = signals.mock.calls[0]![0];
		const stopping = runtime.stopSync();
		expect(runtime.stopSync()).toBe(stopping);
		expect(oldSignal.aborted).toBe(true);
		expect(settings.automaticSync).toBe(false);
		expectFileEventsAccepted(runtime, false);
		await flushMicrotasks();
		expect(initialize).toHaveBeenCalledTimes(1);
		expect(persistSettings).not.toHaveBeenCalled();
		await expect(runtime.sync()).resolves.toMatchObject({ success: false });
		startupSyncs[0]!.resolve(createEmptySyncResult());
		drained.resolve();
		await stopping;
		expect(waitForIdle).toHaveBeenCalled();
		expect(initialize).toHaveBeenCalledTimes(2);
		expect(vi.spyOn(SyncEngine.prototype, 'sync')).toHaveBeenCalledTimes(1);
		expect(persistSettings).toHaveBeenCalledOnce();
		expect(persistSettings).toHaveBeenCalledWith({ automaticSync: false });
		expect(settings.lastSeq).toBe(42);
		expect(settings.workerUrl).toBe('https://worker.example');
		expect(secretStorage.delete).not.toHaveBeenCalled();
		expect(runtime.isConfigured()).toBe(true);
		expectFileEventsAccepted(runtime, true);
		runtime.triggerForegroundSync('focus');
		expect(vi.spyOn(SyncEngine.prototype, 'sync')).toHaveBeenCalledTimes(1);
		vi.spyOn(SyncEngine.prototype, 'sync').mockResolvedValue(createEmptySyncResult());
		await expect(runtime.sync()).resolves.toMatchObject({ success: true });
		expect(settings.automaticSync).toBe(false);
		runtime.destroy();
	});

	it('clears progress and tells listeners immediately while cancelled work is still draining', async () => {
		const { runtime } = createRuntimeHarness({ automaticSync: false });
		const drained = createDeferred<void>();
		vi.spyOn(SyncEngine.prototype, 'waitForIdle').mockReturnValueOnce(drained.promise);
		await runtime.initialize();
		const syncing = runtime.sync();
		expect(runtime.getActivityProgress()).not.toBeNull();
		const stateChanged = vi.fn();
		const progressChanged = vi.fn();
		runtime.addStateChangeListener(stateChanged);
		runtime.addProgressListener(progressChanged);
		const stopping = runtime.stopSync();
		try {
			expect(runtime.getActivityProgress()).toBeNull();
			expect(stateChanged).toHaveBeenCalledWith(expect.objectContaining({ status: 'idle' }));
			expect(progressChanged).toHaveBeenCalledWith(0, 0);
		} finally {
			startupSyncs[0]!.resolve(createEmptySyncResult());
			drained.resolve();
			await syncing;
			await stopping;
			runtime.destroy();
		}
	});

	it('does not restart after unloading while stop sync is saving settings', async () => {
		const { runtime, persistSettings } = createRuntimeHarness({ automaticSync: false });
		await runtime.initialize();
		const saved = createDeferred<void>();
		persistSettings.mockReturnValueOnce(saved.promise);
		const stopping = runtime.stopSync();
		const rejected = expect(stopping).rejects.toMatchObject({ name: 'AbortError' });
		await vi.waitFor(() => expect(persistSettings).toHaveBeenCalledOnce());
		runtime.destroy();
		saved.resolve();
		await rejected;
		expect(vi.spyOn(SyncEngine.prototype, 'initialize')).toHaveBeenCalledTimes(1);
		expectFileEventsAccepted(runtime, false);
	});

	it('keeps the engine stopped when saving the automatic sync preference fails', async () => {
		const { runtime, persistSettings, settings } = createRuntimeHarness();
		await runtime.initialize();
		persistSettings.mockRejectedValueOnce(new Error('Disk full'));
		await expect(runtime.stopSync()).rejects.toThrow('Disk full');
		expect(settings.automaticSync).toBe(false);
		expect(runtime.getApiClient()).toBeNull();
		expect(vi.spyOn(SyncEngine.prototype, 'initialize')).toHaveBeenCalledTimes(1);
		runtime.destroy();
	});

	it('does not reinitialize infrastructure after unloading during a settings save', async () => {
		const { runtime, persistSettings } = createRuntimeHarness();
		const saved = createDeferred<void>();
		const lifetime = new AbortController();
		persistSettings.mockReturnValue(saved.promise);
		const initialize = vi.spyOn(runtime, 'initialize');
		const running = runtime.applyInfrastructureConfig({ workerUrl: 'https://crate.example.workers.dev', authToken: 'new-token' }, lifetime.signal);
		const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
		await vi.waitFor(() => expect(persistSettings).toHaveBeenCalledOnce());
		lifetime.abort();
		runtime.destroy();
		saved.resolve();
		await rejected;
		expect(initialize).not.toHaveBeenCalled();
		expectFileEventsAccepted(runtime, false);
	});

	it('does not clear configuration after unloading while token revocation is pending', async () => {
		const { runtime, persistSettings, settings, secretStorage } = createRuntimeHarness();
		const revoked = createDeferred<{ success: boolean }>();
		const lifetime = new AbortController();
		await runtime.initialize({ skipStartupSync: true });
		mockApiClient(runtime, {
			revokeCurrentToken: () => revoked.promise,
			testConnection: async () => ({ success: true }),
			putSharedSettings: async () => ({ success: true, settingsVersion: 'test' }),
		});
		const running = runtime.clearSyncConfiguration(lifetime.signal);
		const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
		lifetime.abort();
		runtime.destroy();
		revoked.resolve({ success: true });
		await rejected;
		expect(secretStorage.delete).not.toHaveBeenCalled();
		expect(settings.workerUrl).toBe('https://worker.example');
		expect(persistSettings).not.toHaveBeenCalled();
	});
});
