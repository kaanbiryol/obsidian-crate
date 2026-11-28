import { SyncEngineContexts } from './contexts';
import { SyncEngineLifecycle } from './lifecycle';
import { vi } from 'vitest';
import { SyncEngine, type SyncEngineHooks } from './engine';
import { ConflictStore } from '../conflict/store';
import { createEmptySyncResult } from '../sync-result';
import type { SyncSettings } from '../settings';
import type { FileManifest, UploadResult } from '../../protocol/sync-types';
import type { SyncResult } from '../types';
import { LocalManifest } from '../manifest/manifest';
import { getCheckpointAuthority } from '../connection/worker-url';
import { createTestSettings } from '@/test/factories/settings';

const CONFIG_DIR = '.vault-config';
const PLUGIN_DIR = `${CONFIG_DIR}/plugins/crate`;

type MockAdapter = {
	read: ReturnType<typeof vi.fn>;
	write: ReturnType<typeof vi.fn>;
	append: ReturnType<typeof vi.fn>;
	readBinary: ReturnType<typeof vi.fn<(path: string) => Promise<ArrayBuffer>>>;
	stat: ReturnType<typeof vi.fn<(path: string) => Promise<{ type: string; size: number; mtime: number } | null>>>;
	exists: ReturnType<typeof vi.fn>;
	remove: ReturnType<typeof vi.fn<(path: string) => Promise<void>>>;
	rename: ReturnType<typeof vi.fn<(from: string, to: string) => Promise<void>>>;
	writeBinary: ReturnType<typeof vi.fn<(path: string, content: ArrayBuffer) => Promise<void>>>;
	mkdir: ReturnType<typeof vi.fn>;
	list: ReturnType<typeof vi.fn<(path: string) => Promise<{ files: string[]; folders: string[] }>>>;
};

/** The parts each harness engine was built with, so tests reach them without casts. */
const internals = new WeakMap<SyncEngine, { lifecycle: SyncEngineLifecycle; contexts: SyncEngineContexts }>();

function internalsOf(engine: SyncEngine) {
	const parts = internals.get(engine);
	if (!parts) throw new Error('Create the engine with createObservedEngine');
	return parts;
}

/** Builds an engine whose lifecycle and contexts the helpers below can reach. */
export function createObservedEngine(...[host, api, settings, hooks, stores = {}]: ConstructorParameters<typeof SyncEngine>): SyncEngine {
	let lifecycle!: SyncEngineLifecycle;
	let contexts!: SyncEngineContexts;
	const engine = new SyncEngine(host, api, settings, hooks, {
		...stores,
		createLifecycle: dependencies => lifecycle = new SyncEngineLifecycle(dependencies),
		createContexts: dependencies => contexts = new SyncEngineContexts(dependencies),
	});
	internals.set(engine, { lifecycle, contexts });
	return engine;
}

export async function runPeriodicCheck(engine: SyncEngine): Promise<void> {
	await internalsOf(engine).lifecycle.periodicCheck();
}

export function spyOnConflictRecovery(harness: { conflictStore: ConflictStore }) {
	return vi.spyOn(harness.conflictStore, 'recoverFromVault');
}

export function createSyncResult(): SyncResult {
	return createEmptySyncResult();
}

export function spyOnIncrementalSync(engine: SyncEngine, result: SyncResult | null) {
	return vi.spyOn(internalsOf(engine).contexts.syncWorkflow, 'incrementalSync').mockResolvedValue(result);
}

export function toArrayBuffer(text: string): ArrayBuffer {
	return new TextEncoder().encode(text).buffer;
}

export function createNamedAbortError(message = 'Sync request aborted'): Error {
	const error = new Error(message);
	error.name = 'AbortError';
	return error;
}

/** Orchestration tests only; use the persistent harness for file transfer and recovery. */
export function createHarness(settingsOverrides: Partial<SyncSettings> = {}) {
	const settings = createTestSettings({ deviceId: 'dev-1', ignorePatterns: ['.trash/', '*.tmp'], ...settingsOverrides });

	const stored = new Map<string, string>();
	const adapter: MockAdapter = {
		read: vi.fn(async (path: string) => stored.get(path)),
		write: vi.fn(async (path: string, content: string) => { stored.set(path, content); }),
		append: vi.fn(async (path: string, content: string) => { stored.set(path, (stored.get(path) ?? '') + content); }),
		readBinary: vi.fn<(path: string) => Promise<ArrayBuffer>>(),
		stat: vi.fn<(path: string) => Promise<{ type: string; size: number; mtime: number } | null>>(),
		exists: vi.fn(async (path: string) => stored.has(path)),
		remove: vi.fn(async (path: string) => { stored.delete(path); }),
		rename: vi.fn(async (from: string, to: string) => { stored.set(to, stored.get(from) ?? ''); stored.delete(from); }),
		writeBinary: vi.fn<(path: string, content: ArrayBuffer) => Promise<void>>().mockResolvedValue(),
		mkdir: vi.fn(),
		list: vi.fn<(path: string) => Promise<{ files: string[]; folders: string[] }>>(async () => ({ files: [], folders: [] })),
	};

	const vault = {
		configDir: CONFIG_DIR,
		adapter,
		getAbstractFileByPath: vi.fn(),
		delete: vi.fn(),
		createFolder: vi.fn(),
		modifyBinary: vi.fn(),
		createBinary: vi.fn(),
		getFiles: vi.fn(),
	};
	adapter.stat.mockImplementation(async (path: string) => {
		const abstractFile = vault.getAbstractFileByPath(path) as { stat?: { size: number; mtime: number } } | null;
		const indexedFile = (vault.getFiles() as Array<{ path: string; stat?: { size: number; mtime: number } }> | undefined)
			?.find(file => file.path === path);
		const stat = abstractFile?.stat ?? indexedFile?.stat;
		return stat ? { type: 'file', size: stat.size, mtime: stat.mtime } : null;
	});

	const api = {
		isConfigured: vi.fn().mockReturnValue(true),
		isEncrypted: vi.fn().mockReturnValue(false),
		refreshFileLimit: vi.fn(async () => {}),
		fileLimit: vi.fn().mockReturnValue(25 * 1024 * 1024),
		setAbortSignal: vi.fn(),
		// The engine wraps these mocks directly; see createFiles below.
		getFileTransport: () => ({ transport: null, clientSession: 'test-session' }),
		getRequestDiagnostics: vi.fn(() => ({ clientSession: 'test-session', requests: [] })),
		// Local bookkeeping rather than requests, so offline tests do not count them.
		getRequestTimings: () => undefined,
		resetRequestTimings: () => {},
		recoverUploads: vi.fn(async () => {}),
		getChanges: vi.fn(),
		uploadFile: vi.fn<(
			path: string,
			content: ArrayBuffer,
			hash: string,
			size: number,
			contentType: string,
		) => Promise<UploadResult>>(),
		downloadFile: vi.fn(),
		getManifest: vi.fn<() => Promise<FileManifest>>(),
		getPendingRestores: vi.fn<() => Array<{ path: string }>>(() => []),
		checkForChanges: vi.fn().mockResolvedValue({ lastSeq: 0, hasChanges: false }),
		batchUpload: vi.fn().mockImplementation(async (files: Array<{ path: string; hash: string; size: number }>) => ({
			success: true,
			results: files.map(f => ({ path: f.path, success: true, hash: f.hash })),
		})),
		batchDownload: vi.fn().mockResolvedValue({ files: [] }),
		batchDelete: vi.fn().mockImplementation(async (paths: string[]) => ({
			success: true,
			deleted: paths,
		})),
	};

	const createFiles = () => ({
		...api,
		getUploadDiagnostics: () => [],
		recordMergeApplication: vi.fn(async () => {}),
		restoreFileVersion: vi.fn(async () => {}),
		finishRestore: vi.fn(async () => {}),
	});

	const fileManager = {
		trashFile: vi.fn(),
	};
	let layoutReadyCallback: (() => void) | null = null;
	const workspace = {
		onLayoutReady: vi.fn((callback: () => void) => {
			layoutReadyCallback = callback;
		}),
		runLayoutReady: () => layoutReadyCallback?.(),
	};

	const plugin = {
		app: { vault, fileManager, workspace },
		manifest: { dir: PLUGIN_DIR },
	};

	const manifest = new LocalManifest(plugin.app as never, plugin.manifest, getCheckpointAuthority(settings) || 'unconfigured');
	let conflictStore!: ConflictStore;
	// Tests replace a hook by assigning it; the engine reads hooks when it calls them.
	const hooks: SyncEngineHooks = { persistSettings: async () => {} };
	const engine = createObservedEngine(plugin as never, api as never, settings, hooks, {
		localManifest: manifest,
		createFiles: createFiles as never,
		createConflictStore: onActiveCountChange => conflictStore = new ConflictStore(plugin.app as never, plugin.manifest, onActiveCountChange),
	});

	const spies = {
		load: vi.spyOn(manifest, 'load'),
		close: vi.spyOn(manifest, 'close'),
		save: vi.spyOn(manifest, 'save'),
		hashMatches: vi.spyOn(manifest, 'hashMatches'),
		hasFile: vi.spyOn(manifest, 'hasFile'),
		getEntry: vi.spyOn(manifest, 'getEntry'),
		getAllPaths: vi.spyOn(manifest, 'getAllPaths'),
		getManifest: vi.spyOn(manifest, 'getManifest'),
		setEntry: vi.spyOn(manifest, 'setEntry'),
		removeEntry: vi.spyOn(manifest, 'removeEntry'),
		recordRename: vi.spyOn(manifest, 'recordRename'),
	};
	const localManifest: Omit<LocalManifest, keyof typeof spies> & typeof spies = Object.assign(manifest, spies);

	return { engine, hooks, settings, fileManager, workspace, api, vault, localManifest, conflictStore };
}

export type Harness = ReturnType<typeof createHarness>;
