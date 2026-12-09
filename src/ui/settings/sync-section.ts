import { Notice, Setting } from 'obsidian';
import { errorMessage } from '../../platform/logger';
import type { CrateSettings } from '../../plugin/settings-types';
import { createSettingsDisclosure } from '../plugin/settings-disclosure';
import { renderSyncInterval } from './sync-interval';
import { renderEncryptionSection } from './encryption/encryption-section';
import { renderExclusionsSetting } from './exclusions-setting';
import { bindCommittedText, configureIntegerInput, parseSettingInteger } from './input-helpers';
import { MAX_TIMER_SECONDS } from '../../protocol/shared-settings';
import { writeSyncSettings } from '../../plugin/sync-connection';
import { addHistoryRetentionDropdown } from './history-retention-setting';
import type { SettingsSectionContext } from './section-helpers';

export function renderSyncSection(context: SettingsSectionContext): () => void {
	const { containerEl, plugin, rerender } = context;
	const cleanup = renderEncryptionSection(containerEl, plugin);
	const persistSettings = async (update: Partial<CrateSettings>): Promise<boolean> => {
		try {
			await writeSyncSettings(plugin, update);
			return true;
		} catch (error) {
			new Notice(`Failed to save sync settings: ${errorMessage(error)}`);
			rerender();
			return false;
		}
	};


	new Setting(containerEl)
		.setName('Automatic sync')
		.setDesc('This device · sync after edits, on startup and resume, and at the chosen interval. Turning this off lets a running sync finish.')
		.addToggle(toggle => toggle
			.setValue(plugin.settings.automaticSync)
			.onChange(async automaticSync => {
				if (await persistSettings({ automaticSync })) rerender();
			}));

	const update = plugin.crateUpdate;
	if (update?.awaitingRestart) {
		new Setting(containerEl)
			.setName(`Crate ${update.awaitingRestart} installed`)
			.setDesc('Restart Obsidian to apply the update from another device.');
	} else if (update?.available) {
		new Setting(containerEl)
			.setName(`Crate ${update.available} is ready to install`)
			.setDesc('Another device installed this version. Install it here, then restart Obsidian.')
			.addButton(button => button
				.setButtonText('Install')
				.setCta()
				.onClick(async () => {
					button.setDisabled(true);
					await update.install();
					rerender();
				}));
	}

	const options = createSettingsDisclosure(containerEl, 'Sync options', { summary: plugin.settings.automaticSync ? `After edits: ${plugin.settings.debounceDelay}s · Interval: ${plugin.settings.syncInterval}s` : 'Excluded files' });

	if (plugin.settings.automaticSync) {
		new Setting(options)
			.setName('Sync delay after editing (seconds)')
			.setDesc('This device · when automatic sync is on, wait this many seconds after a file changes before syncing. Set to 0 to sync immediately.')
			.addText(text => {
				text.setValue(String(plugin.settings.debounceDelay));
				configureIntegerInput(text, 0, MAX_TIMER_SECONDS);
				bindCommittedText(text, () => String(plugin.settings.debounceDelay), async value => {
					if (await persistSettings({ debounceDelay: Number(value) })) rerender();
				}, value => parseSettingInteger(value, 0, MAX_TIMER_SECONDS) !== null);
			});
	}

	renderSyncInterval(options, () => plugin.settings.syncInterval, async syncInterval => {
		if (await persistSettings({ syncInterval })) rerender();
	});

	new Setting(options)
		.setName('Plugins and settings')
		.setDesc('Other plugins and their settings sync with your vault. Settings can contain credentials or device-specific values; exclude any files you want to keep local below. Restart Obsidian after syncing to load changes. Crate settings and sync state stay local.');

	new Setting(options)
		.setName('Sync Crate updates')
		.setDesc('This device · share the Crate version installed here with your other devices, and install a newer version they share. Without encryption, you confirm each install. Restart Obsidian to apply an update.')
		.addToggle(toggle => toggle
			.setValue(plugin.settings.syncCrateUpdates)
			.onChange(async syncCrateUpdates => { await persistSettings({ syncCrateUpdates }); }));

	renderExclusionsSetting(options, plugin, async ignorePatterns => {
		await persistSettings({ ignorePatterns });
	});

	addHistoryRetentionDropdown(new Setting(options)
		.setName('Keep history for')
		.setDesc('All devices · how long your server keeps previous file versions and saved vault states. Longer periods use more storage on your server.'), plugin);
	return cleanup;
}
