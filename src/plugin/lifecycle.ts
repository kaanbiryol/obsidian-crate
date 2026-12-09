import { registerSharedFeatures } from './feature-settings';
import { sharedSettingsSync } from './shared-settings-sync';
import { Notice } from "obsidian";
import { registerReading } from '../reading/register-integrations';
import { stopReading } from '../reading/runtime';
import { SecretStorageService } from "../sync/secret-storage";
import { createLogger } from "../sync/logger";
import { errorMessage } from "../platform/logger";
import { CrateSettingTab } from "../ui/settings/settings-tab";
import { activateRemindersView, initializeReminders } from "../reminders/plugin-integration";
import { ensureReminderNotificationPolicy } from "../reminders/notification-policy-sync";
import { ensureServerSetup } from "./server-setup";
import {
	initializeSyncManagers,
	registerSyncCommands,
	registerVaultSyncEventHandlers,
} from "./sync-integration";
import { ensurePluginDeviceId } from "./device-identity";
import type CratePlugin from "./CratePlugin";
import { handleCloudflareOAuthProtocol } from "./cloudflare/operations";
import { createCloudflareDeploymentService, createCloudflareSavedLogin } from './cloudflare/create-services';
import { showCloudflareServerUpdateNotice } from "../ui/cloudflare/update-notice";
import { showGetStartedNotice } from "../ui/settings/get-started-notice";
import { registerUsageWarnings } from "./cloudflare/usage-warnings";
import { usageWarningNotices } from "../ui/cloudflare/usage-warning-notice";
import { beginPluginLifecycle, endPluginLifecycle, markStartupSyncSettled, setSyncReady, startupSyncSettled } from './lifecycle-state';

import { registerCheckpointBackupCleanup } from '../sync/durability/checkpoint-backup-cleanup';
import { registerCrateUpdateSync } from './crate-update/sync';
import { SECRET_KEYS } from "../platform/secret-keys";
import { workersDevOrigin } from "../cloudflare/deployment/worker-origin";

const logger = createLogger("Plugin");

export async function bootstrapPlugin(plugin: CratePlugin): Promise<void> {
	const signal = beginPluginLifecycle(plugin);
	logger.info("Plugin loaded");

	const coreInitialized = await initializePluginCore(plugin, signal);
	if (!coreInitialized || signal.aborted) {
		return;
	}

	// Start from cached feature settings; registerSharedFeatures applies the
	// server's policy once it responds, without delaying startup when offline.
	registerCheckpointBackupCleanup(plugin, signal);
	plugin.registerSettingsTab(new CrateSettingTab(plugin.app, plugin));
	registerVaultSyncEventHandlers(plugin);
	registerReading(plugin);
	if (plugin.remindersSettings.enabled) {
		await initializePluginReminders(plugin, signal);
	}
	if (signal.aborted) return;
	// Manifest loading and startup sync wait for the workspace so they never
	// delay Obsidian's startup. The runtime reports `initializing` until then.
	const syncReady = new Promise<void>(resolve => {
		plugin.app.workspace.onLayoutReady(() => {
			if (signal.aborted) { resolve(); return; }
			void initializePluginSync(plugin, signal).finally(resolve);
		});
	});
	setSyncReady(plugin, syncReady);
	plugin.crateUpdate = registerCrateUpdateSync(plugin, signal, syncReady);
	registerSharedFeatures(plugin);
	// The notice compares the live server, which needs the API client sync creates.
	void syncReady.then(() => { if (!signal.aborted) void showCloudflareServerUpdateNotice(plugin); });
	showGetStartedNotice(plugin);
	registerUsageWarnings(plugin, usageWarningNotices(plugin), signal);
	registerSyncCommands(plugin);
	registerPluginProtocols(plugin);
	void reconcileNotificationsAfterStartupSync(plugin, signal, syncReady);
}

export function shutdownPlugin(plugin: CratePlugin): void {
	endPluginLifecycle(plugin);
	stopReading(plugin);
	plugin.syncRuntime?.destroy();
	plugin.cloudflareDeploymentService?.destroy();
	plugin.reminders?.watcher.unregister();
}

async function initializePluginCore(plugin: CratePlugin, signal: AbortSignal): Promise<boolean> {
	try {
		plugin.secretStorage = new SecretStorageService(
			plugin.app,
			() => plugin.settings?.cloudflareDeployment?.deploymentId ?? plugin.settings?.workerUrl ?? null,
		);
		await plugin.loadSettings();
		if (signal.aborted) return false;
		await restoreManagedWorkerConnection(plugin);
		if (signal.aborted) return false;
		plugin.cloudflareDeploymentService = createCloudflareDeploymentService(plugin);
		plugin.cloudflareSavedLogin = createCloudflareSavedLogin(plugin);
		initializeSyncManagers(plugin);
		ensurePluginDeviceId(plugin);
		return true;
	} catch (error) {
		if (signal.aborted) return false;
		shutdownPlugin(plugin);
		const message = errorMessage(error);
		logger.error("Plugin initialization failed:", message);
		new Notice(`Crate failed to initialize: ${message}`);
		return false;
	}
}

async function restoreManagedWorkerConnection(plugin: CratePlugin): Promise<void> {
	const deployment = plugin.settings?.cloudflareDeployment;
	if (
		plugin.settings?.workerUrl
		|| !deployment?.workersSubdomain
		|| !plugin.secretStorage.has(SECRET_KEYS.AUTH_TOKEN)
	) {
		return;
	}

	await plugin.writeSettings({
		workerUrl: workersDevOrigin(deployment.workerName, deployment.workersSubdomain),
	});
}

async function initializePluginSync(plugin: CratePlugin, signal: AbortSignal): Promise<void> {
	try {
		if (plugin.syncRuntime.isConfigured()) {
			await plugin.syncRuntime.initialize();
			// The API client exists only now, so the pull during onload could not reach the server.
			if (!signal.aborted) void sharedSettingsSync(plugin).pull();
		}
	} catch (error) {
		if (signal.aborted) return;
		const message = errorMessage(error);
		logger.error("Sync initialization failed:", message);
		new Notice(`Crate sync failed to start: ${message}`);
	}
}

async function reconcileNotificationsAfterStartupSync(plugin: CratePlugin, signal: AbortSignal, syncReady: Promise<void>): Promise<void> {
	try {
		await syncReady;
		if (signal.aborted) return;
		const startupSyncRan = await plugin.syncRuntime.waitForStartupSync();
		if (signal.aborted) return;
		// Desktop notifications waited for this sync, so they see reminders other devices completed or moved.
		markStartupSyncSettled(plugin);
		plugin.reminders?.notifications.refresh();
		// Once per start, after the first sync, so an offline or busy startup does not report setup problems.
		void ensureServerSetup(plugin);
		if (!plugin.remindersSettings.enabled || !plugin.reminders) return;
		// Sync writes visible notes through the vault, so the watcher saw each
		// change; scans deferred while syncing are flushed instead of a full reload.
		if (startupSyncRan) {
			await plugin.reminders.index.flushDeferredScans();
		}
		if (signal.aborted) return;
		await ensureReminderNotificationPolicy(plugin);
	} catch (error) {
		if (signal.aborted) return;
		logger.warn("Failed to refresh reminders after startup sync:", errorMessage(error));
		if (!startupSyncSettled(plugin)) { markStartupSyncSettled(plugin); plugin.reminders?.notifications.refresh(); }
	}
}

function registerPluginProtocols(plugin: CratePlugin): void {
	plugin.registerObsidianProtocolHandler("crate-cloudflare-oauth", (params) => {
		void handleCloudflareOAuthProtocol(plugin, params);
	});
	plugin.registerObsidianProtocolHandler("crate-pair", (params) => {
		void import('./device-pairing').then(({ handleDevicePairingProtocol }) => handleDevicePairingProtocol(plugin, params));
	});
	plugin.registerObsidianProtocolHandler("crate-reminders", (params) => {
		if (!plugin.remindersSettings.enabled) {
			new Notice("Reminders are unavailable. Check your folder in Crate settings.");
			plugin.openSettingsTab();
			return;
		}
		void activateRemindersView(plugin, params.project || undefined).catch((error: unknown) => {
			logger.error("Failed to open reminders:", errorMessage(error));
			new Notice("Could not open reminders. Please try again.");
		});
	});
}

async function initializePluginReminders(plugin: CratePlugin, signal: AbortSignal): Promise<void> {
	try {
		await initializeReminders(plugin);
	} catch (error) {
		if (signal.aborted) return;
		const message = errorMessage(error);
		logger.error("Reminders initialization failed:", message);
		new Notice(`Reminders failed to initialize: ${message}`);
	}
}
