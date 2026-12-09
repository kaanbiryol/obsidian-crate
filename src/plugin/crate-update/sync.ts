import { Notice, requireApiVersion } from 'obsidian';
import type CratePlugin from '../CratePlugin';
import { createLogger } from '../../sync/logger';
import { errorMessage } from '../../platform/logger';
import type { SyncResult } from '../../sync/types';
import { compareVersions, crateUpdatePath, isCrateUpdatePath, parseCrateUpdate, type CrateUpdateBundle } from './bundle';
import {
	installCrateUpdate,
	installedCrateVersion,
	newerCrateUpdate,
	publishCrateUpdate,
	resumeCrateUpdate,
	type CrateUpdateHost,
} from './install';

const logger = createLogger('CrateUpdate');
const RESTART_MESSAGE = (version: string) => `Crate updated to ${version} from another device. Restart Obsidian to apply it.`;

/** What the settings tab and the server update notice need to know about releases from other devices. */
export interface CrateUpdateController {
	/** A verified newer release from another device that waits for the person to install it. */
	readonly available: string | null;
	/** A release installed this session that loads after a restart. */
	readonly awaitingRestart: string | null;
	/** Installs the newest release from another device, reporting the outcome in a notice. */
	install(): Promise<void>;
	/** Whether another device's release will update this device, so its server can be newer than this plugin. */
	hasNewerRelease(): Promise<boolean>;
}

/**
 * Copies Crate releases between this person's devices. A device publishes the release
 * it has installed; another device installs a strictly newer one, never an older one.
 * Encrypted vaults install automatically because only paired devices can write the
 * bundle; otherwise the person confirms first.
 */
export function registerCrateUpdateSync(plugin: CratePlugin, signal: AbortSignal, syncReady: Promise<void>): CrateUpdateController | undefined {
	const dir = plugin.manifest.dir;
	if (!dir) return undefined;
	const host: CrateUpdateHost = { adapter: plugin.app.vault.adapter, configDir: plugin.app.vault.configDir, pluginDir: dir };
	const offered = new Set<string>();
	let available: string | null = null;
	let awaitingRestart: string | null = null;
	let queue: Promise<void> = Promise.resolve();
	const run = (task: () => Promise<void>): Promise<void> => {
		queue = queue.then(() => signal.aborted ? undefined : task()).catch(error => {
			logger.warn('Crate update sync failed:', errorMessage(error));
		});
		return queue;
	};
	const enabled = () => !signal.aborted && plugin.settings.syncCrateUpdates && plugin.syncRuntime.isConfigured();

	/** The verified bundle, or null after a notice that says why this device cannot install it. */
	const verifiedBundle = async (version: string): Promise<CrateUpdateBundle | null> => {
		let bundle: CrateUpdateBundle;
		try {
			bundle = await parseCrateUpdate(await host.adapter.read(crateUpdatePath(host.configDir, version)), plugin.manifest.id);
		} catch (error) {
			logger.warn('Rejected Crate update:', errorMessage(error));
			new Notice(`Crate could not verify the ${version} update from another device. Update Crate in Community plugins instead.`, 15_000);
			available = null;
			return null;
		}
		if (!requireApiVersion(bundle.minAppVersion)) {
			new Notice(`Crate ${bundle.version} from another device needs Obsidian ${bundle.minAppVersion} or newer. Update Obsidian first.`, 15_000);
			available = null;
			return null;
		}
		return bundle;
	};

	const reportFailure = (version: string | null, error: unknown) => {
		logger.warn('Crate update install failed:', errorMessage(error));
		if (signal.aborted) return;
		new Notice(`Crate could not install ${version ?? 'the update'} from another device: ${errorMessage(error).replace(/\.$/, '')}. Try again from Crate's sync settings, or update Crate in Community plugins.`, 0);
	};

	const install = async (bundle: CrateUpdateBundle) => {
		let progress: Notice | undefined;
		try {
			// A confirmation can arrive after Obsidian's own updater installed this release or a newer one.
			if (compareVersions(bundle.version, await installedCrateVersion(host)) <= 0) { available = null; return; }
			progress = new Notice(`Installing Crate ${bundle.version}…`, 0);
			await installCrateUpdate(host, bundle);
		} catch (error) {
			progress?.hide();
			available = bundle.version;
			reportFailure(bundle.version, error);
			return;
		}
		progress.hide();
		available = null;
		awaitingRestart = bundle.version;
		if (!signal.aborted) new Notice(RESTART_MESSAGE(bundle.version), 15_000);
	};

	const installNewest = async () => {
		let bundle: CrateUpdateBundle | null;
		try {
			const newest = await newerCrateUpdate(host);
			if (!newest) { available = null; return; }
			bundle = await verifiedBundle(newest);
		} catch (error) {
			reportFailure(available, error);
			return;
		}
		if (bundle) await install(bundle);
	};

	const offerUpdate = async () => {
		if (!enabled()) return;
		const newest = await newerCrateUpdate(host);
		if (!newest || offered.has(newest)) return;
		offered.add(newest);
		const bundle = await verifiedBundle(newest);
		if (!bundle) return;
		if (plugin.settings.encryptedVaultId) { await install(bundle); return; }
		available = bundle.version;
		const fragment = new DocumentFragment();
		fragment.createSpan({ text: `Another device installed Crate ${bundle.version}. ` });
		const link = fragment.createEl('a', { text: 'Install update' });
		const notice = new Notice(fragment, 0);
		link.addEventListener('click', () => { notice.hide(); void run(installNewest); });
	};

	const publish = async () => {
		if (!enabled()) return;
		for (const path of await publishCrateUpdate(host)) plugin.syncRuntime.onRawFileChange(path);
	};

	void run(async () => {
		const version = await resumeCrateUpdate(host);
		if (version && !signal.aborted && version !== plugin.manifest.version) {
			awaitingRestart = version;
			new Notice(RESTART_MESSAGE(version), 15_000);
		}
	});
	void run(async () => {
		await syncReady;
		if (!enabled()) return;
		await plugin.syncRuntime.waitForStartupSync();
		// Install before publishing, so a device never republishes the release it is replacing.
		await offerUpdate();
		await publish();
	});
	const listener = (result: SyncResult) => {
		if ([...result.downloadedPaths, ...result.mergedPaths].some(path => isCrateUpdatePath(path, host.configDir))) void run(offerUpdate);
	};
	plugin.syncRuntime.addSyncResultListener(listener);
	plugin.register(() => plugin.syncRuntime.removeSyncResultListener(listener));

	return {
		get available() { return available; },
		get awaitingRestart() { return awaitingRestart; },
		install: () => run(installNewest),
		hasNewerRelease: async () => {
			if (!enabled()) return false;
			if (awaitingRestart) return true;
			return await newerCrateUpdate(host).catch(() => null) !== null;
		},
	};
}
