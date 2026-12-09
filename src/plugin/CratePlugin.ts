/**
 * Crate - Sync your vault to Cloudflare R2 + Reminders
 */

import { Plugin } from 'obsidian';
import type { CloudflareSavedLogin } from '../cloudflare/oauth/saved-login';
import type { CrateUpdateController } from './crate-update/sync';
import { type CloudflareDeploymentService } from '../cloudflare/deployment/service';
import {
	type RemindersSettings,
	normalizeRemindersSettings,
	useRemindersSettingsStore,
} from '../reminders/settings';
import { type ReminderBackend } from '../reminders/runtime';
import { configureLogger as configureRemindersLogger } from '../reminders/logger';
import { SyncRuntime } from '../sync/runtime/runtime';
import type { CrateSettingTab } from '../ui/settings/settings-tab';
import { configureSyncLogger } from '../sync/logger';
import { bootstrapPlugin, shutdownPlugin } from './lifecycle';
import { getPluginLifecycleSignal } from './lifecycle-state';
import { clearSettingsUiState, createSettingsUiState, type SettingsUiState } from '../ui/settings/settings-ui-state';
import { SecretStorageService } from '../sync/secret-storage';
import { keepLastGoodPluginData, loadPluginData, upgradeLoadedPluginData } from './plugin-data';
import { PLUGIN_DATA_VERSION } from './plugin-data-version';
import {
	buildPersistedCrateSettings,
	normalizeCrateSettings,
	normalizePersistedCrateSettings,
	publishSavedSettings,
	type CrateSettings,
	type PersistedCrateSettings,
} from './settings';

type PluginData = Partial<PersistedCrateSettings> & {
	reminders?: Partial<RemindersSettings>;
};

export default class CratePlugin extends Plugin {
	settings!: CrateSettings;
	secretStorage!: SecretStorageService;
	syncRuntime!: SyncRuntime;
	cloudflareDeploymentService!: CloudflareDeploymentService;
	cloudflareSavedLogin!: CloudflareSavedLogin;
	/** Releases from other devices; unset until the plugin starts or when it has no folder. */
	crateUpdate?: CrateUpdateController;
	readonly settingsUiState: SettingsUiState = createSettingsUiState();
	private settingTab?: CrateSettingTab;
	/** No plugin data existed when settings loaded, as on a fresh install. */
	firstRun = false;
	private settingsWriteQueue: Promise<void> = Promise.resolve();

	// Reminders: set while the reminders backend is loaded
	reminders?: ReminderBackend;

	get remindersSettings(): RemindersSettings {
		return useRemindersSettingsStore.getState();
	}

	async onload(): Promise<void> {
		await bootstrapPlugin(this);
	}

	onunload(): void {
		shutdownPlugin(this);
		// Preserve reminders leaves so Obsidian restores the pane in place on reload.
	}

	async loadSettings(): Promise<void> {
		const signal = getPluginLifecycleSignal(this);
		const loaded = await loadPluginData(this);
		if (signal.aborted) return;
		const data = (loaded && await upgradeLoadedPluginData(this, loaded)) as PluginData | null;
		if (signal.aborted) return;
		this.firstRun = data === null;
		this.settings = normalizeCrateSettings(data, this.app.vault.configDir);
		const remindersSettings = normalizeRemindersSettings(data?.reminders);
		useRemindersSettingsStore.setState(remindersSettings, true);
		// Saved in the background, in the shape `persist` writes, so startup does not wait for it.
		if (data) void keepLastGoodPluginData(this, { ...buildPersistedCrateSettings(this.settings), reminders: remindersSettings });
		configureSyncLogger({ enabled: this.settings.debugLogging });
		configureRemindersLogger({ prefix: 'Crate', enabled: this.settings.debugLogging });
	}

	async saveSettings(): Promise<void> {
		await this.enqueueSettingsWrite(async signal => {
			await this.persist(normalizePersistedCrateSettings(this.settings, this.app.vault.configDir));
			signal.throwIfAborted();
		});
	}

	async writeSettings(update: Partial<PersistedCrateSettings>, assertCurrent?: () => void): Promise<void> {
		const requested = { ...update };
		await this.enqueueSettingsWrite(async signal => {
			assertCurrent?.();
			const nextSettings = normalizePersistedCrateSettings(
				{ ...this.settings, ...requested },
				this.app.vault.configDir,
			);
			await this.persist(nextSettings);
			// Restore and deletion records identify remote resources, so recovery from a
			// damaged data.json must not fall back to a copy saved before them.
			if ('cloudflareRestore' in requested || 'cloudflareDeployment' in requested) {
				await keepLastGoodPluginData(this, { ...nextSettings, reminders: this.remindersSettings });
			}
			signal.throwIfAborted();
			assertCurrent?.();
			publishSavedSettings(this.settings, requested, nextSettings);
		});
	}

	async writeRemindersSettings(update: Partial<RemindersSettings> | ((current: RemindersSettings) => Partial<RemindersSettings>), assertCurrent?: () => void): Promise<void> {
		await this.enqueueSettingsWrite(async signal => {
			assertCurrent?.();
			const nextSettings = normalizeRemindersSettings({
				...this.remindersSettings,
				...(typeof update === 'function' ? update(this.remindersSettings) : update),
			});
			await this.persist(buildPersistedCrateSettings(this.settings), nextSettings);
			signal.throwIfAborted();
			assertCurrent?.();
			useRemindersSettingsStore.setState(nextSettings, true);
		});
	}

	async setDebugLogging(enabled: boolean): Promise<void> {
		await this.writeSettings({ debugLogging: enabled });
		configureSyncLogger({ enabled });
		configureRemindersLogger({ prefix: 'Crate', enabled });
	}

	clearSettingsUiState(): void {
		clearSettingsUiState(this.settingsUiState);
	}

	registerSettingsTab(settingTab: CrateSettingTab): void {
		this.settingTab = settingTab;
		this.addSettingTab(settingTab);
	}

	openSettingsTab(): boolean {
		type AppWithSettings = CratePlugin['app'] & {
			setting?: {
				open?: () => void;
				openTabById?: (id: string) => void;
			};
		};

		const settings = (this.app as AppWithSettings).setting;
		if (
			!settings
			|| typeof settings.open !== 'function'
			|| typeof settings.openTabById !== 'function'
		) {
			return false;
		}
		settings.open();
		settings.openTabById(this.manifest.id);
		return true;
	}

	getSettingsDocument(): Document | undefined {
		return this.settingTab?.containerEl.ownerDocument;
	}

	refreshSettingsTab(): void {
		this.settingTab?.update();
	}

	/** Core and reminder settings share one plugin data record, stamped with its layout version. */
	private persist(settings: PersistedCrateSettings, reminders = this.remindersSettings): Promise<void> {
		return this.saveData({ dataVersion: PLUGIN_DATA_VERSION, ...settings, reminders });
	}

	private enqueueSettingsWrite(operation: (signal: AbortSignal) => Promise<void>): Promise<void> {
		const signal = getPluginLifecycleSignal(this);
		signal.throwIfAborted();
		const run = () => {
			// A queued write can outlive the instance that requested it. Once
			// saveData is dispatched the host cannot cancel it; callers must also
			// check this signal before publishing its result to live settings.
			signal.throwIfAborted();
			return operation(signal);
		};
		const pendingWrite = this.settingsWriteQueue.then(run, run);
		this.settingsWriteQueue = pendingWrite.catch(() => undefined);
		return pendingWrite;
	}
}
