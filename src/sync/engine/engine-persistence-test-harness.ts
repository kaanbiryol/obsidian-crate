import type { Plugin } from 'obsidian';
import { afterEach, vi } from 'vitest';
import type { SyncSettings } from '../settings';
import { createTestSettings } from '@/test/factories/settings';
import { PersistentTestVault, TEST_PLUGIN_DIR } from '../../test/factories/sync-vault';
import { SyncApiClient } from '../worker-api/client';
import { SyncEngine, type SyncEngineHooks } from './engine';
import { LocalManifest } from '../manifest/manifest';
import { getCheckpointAuthority } from '../connection/worker-url';
import type { ApiHttpTransport } from '../worker-api/http';

const engines = new Set<SyncEngine>();
afterEach(async () => {
	// Stopping clears its timers through `window`, which the test's own afterEach may already have unstubbed.
	if (engines.size && typeof window === 'undefined') vi.stubGlobal('window', { clearTimeout, clearInterval });
	for (const engine of engines) engine.destroy();
	await Promise.all([...engines].map(engine => engine.waitForIdle()));
	engines.clear();
});

/** Keep the engine's actual manifest, journals and file operations bound together. */
export async function createPersistentEngineHarness(transport: ApiHttpTransport, overrides: Partial<SyncSettings> = {}, disk = new PersistentTestVault()) {
	const settings = createTestSettings({ automaticSync: false, workerUrl: 'https://server.test', ...overrides });
	const api = new SyncApiClient(settings.workerUrl, 'test-token', transport);
	const plugin = {
		manifest: { dir: TEST_PLUGIN_DIR },
		app: { vault: disk.vault, fileManager: {}, workspace: { onLayoutReady: () => {} } },
	} as unknown as Plugin;
	const localManifest = new LocalManifest(plugin.app, plugin.manifest, getCheckpointAuthority(settings) || 'unconfigured');
	const hooks: SyncEngineHooks = { persistSettings: async () => {} };
	const engine = new SyncEngine(plugin, api, settings, hooks, { localManifest });
	engines.add(engine);
	await engine.initialize();
	return { disk, engine, hooks, api, settings, localManifest, vault: disk.vault };
}
