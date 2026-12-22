/**
 * Settings tab for Crate configuration
 */

import { renderAppearanceSettings } from './appearance-section';
import { createSettingsDisclosure } from '../plugin/settings-disclosure';
import { createSettingsSectionHeading, type SettingsSection } from './section-helpers';
import { renderUsageSection } from './infrastructure/usage-section';
import { renderConnectionStatus } from './infrastructure/connection-status';
import { App, PluginSettingTab, Setting, type SettingDefinitionItem } from 'obsidian';
import type CratePlugin from '../../plugin/CratePlugin';
import { renderForgetServerSetting } from './infrastructure/server-selection-setting';
import { renderConfigSection, renderServerSection, renderServerUpdateNotice } from './infrastructure/config-section';
import { renderDevicesSection } from './devices-section';
import { renderSelfHostedUpdateNotice } from './infrastructure/self-hosted-update-notice';
import { renderServerSetupNotice } from './server-setup-notice';
import { renderInfrastructureSection, renderServerActions } from './infrastructure/infrastructure-section';
import { renderSyncSection } from './sync-section';
import { renderRemindersSettings } from '../../reminders/ui/plugin/settings-section';
import { renderNotificationsSection } from './notifications-section';
import { renderCrateWebApp } from './reminders-web-app';
import { renderReadingSettings } from '../../reading/ui/plugin/settings-section';
import { captureSettingsView, restoreSettingsView } from './settings-view-state';
import { settingsSearchDefinitions } from './settings-search';
import { sharedSettingsSync } from '../../plugin/shared-settings-sync';
import { clearSettingsRequests } from './settings-ui-state';
import { renderGetStartedSection, renderShowGetStartedSetting } from './get-started-section';

export class CrateSettingTab extends PluginSettingTab {
	plugin: CratePlugin;
	private cleanupFns: (() => void)[] = [];
	private readonly sharedSettings: ReturnType<typeof sharedSettingsSync>;
	private contentEl?: HTMLElement;
	private viewState?: ReturnType<typeof captureSettingsView>;

	constructor(app: App, plugin: CratePlugin) {
		super(app, plugin);
		this.plugin = plugin;
		this.sharedSettings = sharedSettingsSync(plugin);
	}

	/** Obsidian keeps these from registration until the next `update()`, also while settings
	 * are closed, so anything that depends on current settings is a predicate or a render. */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{ type: 'group', items: [{ name: 'Crate', searchable: false, render: setting => this.renderContent(setting) }] },
			{ type: 'group', cls: 'crate-settings-search', items: settingsSearchDefinitions(this.plugin, this.containerEl) },
		];
	}

	/** Renders every section into one row, so sections keep their own disclosures and layout. */
	private renderContent({ settingEl, infoEl }: Setting): () => void {
		this.sharedSettings.observe();

		// The row and its group only hold the sections; without these classes they add no styling.
		infoEl.hide();
		settingEl.removeClass('setting-item');
		settingEl.closest('.setting-items')?.removeClass('setting-items');
		settingEl.closest('.setting-group')?.removeClass('setting-group');
		// Obsidian reuses the row between updates and clears only its controls.
		if (this.contentEl?.parentElement !== settingEl) this.contentEl = settingEl.createDiv({ cls: 'crate-settings' });
		const containerEl = this.contentEl;
		containerEl.empty();

		const isConfigured = this.plugin.syncRuntime.isConfigured();
		// A deployment's management stays reachable while this device is disconnected.
		const showInfrastructure = isConfigured || Boolean(this.plugin.settings.cloudflareDeployment?.d1DatabaseId);

		this.renderSection(renderServerUpdateNotice, containerEl);
		this.renderSection(renderServerSetupNotice, containerEl);
		this.renderSection(renderSelfHostedUpdateNotice, containerEl);
		this.renderSection(renderGetStartedSection, containerEl);

		if (!isConfigured) {
			new Setting(containerEl).setName('Plugin version').setDesc(this.plugin.manifest.version);
			this.renderSection(renderConfigSection, containerEl);
			this.renderSection(renderForgetServerSetting, containerEl);
		}
		if (isConfigured) {
			createSettingsSectionHeading(containerEl, 'Sync');
			this.renderSection(renderConnectionStatus, containerEl);
			this.renderSection(renderSyncSection, containerEl);
			this.renderSection(renderCrateWebApp, containerEl);
		}

		// Reminders and Reading work without a server, so they can be turned on before connecting.
		createSettingsSectionHeading(containerEl, 'Features');
		this.renderSection(renderRemindersSettings, containerEl.createDiv({ cls: 'crate-reminders-settings' }));
		// Notifications are reminder settings, which the server refuses while Reminders is off.
		// Without a server the section holds only Obsidian's desktop notifications.
		if (this.plugin.remindersSettings.enabled) this.renderSection(renderNotificationsSection, containerEl);
		this.renderSection(renderReadingSettings, containerEl);
		this.renderSection(renderShowGetStartedSetting, containerEl);
		// List style covers reminders and Reading, which work without a server.
		this.renderSection(renderAppearanceSettings, containerEl);

		if (showInfrastructure) {
			createSettingsSectionHeading(containerEl, 'Management');
		}

		if (isConfigured) {
			createSettingsDisclosure(containerEl, 'Account and devices', {
				summary: this.plugin.settings.cloudflareDeployment?.accountName ?? 'Connection and sessions',
				onOpen: accountEl => {
					this.renderSection(context => renderConfigSection(context, false), accountEl);
					this.renderSection(renderDevicesSection, accountEl);
				},
			});
			if (this.plugin.settings.cloudflareDeployment?.accountId) {
				createSettingsDisclosure(containerEl, 'Usage', {
					summary: 'Cloudflare account usage and allowances',
					onOpen: content => {
						this.renderSection(renderUsageSection, content);
					},
				});
			}
			const serverEl = createSettingsDisclosure(containerEl, 'Server', {
				summary: 'Versions, backups, and management',
				onOpen: content => {
					this.renderSection(renderServerSection, content);
					this.renderSection(context => renderServerActions({ ...context, isConfigured }), content);
				},
			});
			if (this.plugin.settings.cloudflareRestore && this.plugin.settings.cloudflareRestore.phase !== 'complete') {
				const attention = new Setting(containerEl).setName('Server recovery needs attention')
					.setDesc('Review the saved server recovery operation.');
				attention.addButton(button => button.setButtonText('Review recovery').onClick(() => {
					const details = serverEl.parentElement as HTMLDetailsElement;
					details.open = true;
					details.dispatchEvent(new Event('toggle'));
					details.querySelector('summary')?.focus();
				}));
				containerEl.prepend(attention.settingEl);
			}
		}

		if (showInfrastructure) {
			this.renderSection(context => renderInfrastructureSection({ ...context, isConfigured }), containerEl);
		}
		if (this.viewState) restoreSettingsView(this.containerEl, this.viewState);

		return () => {
			this.viewState = captureSettingsView(this.containerEl);
			this.cleanup();
		};
	}

	private renderSection(section: SettingsSection, containerEl: HTMLElement): void {
		const cleanup = section({ containerEl, plugin: this.plugin, rerender: () => this.update() });
		if (cleanup) this.cleanupFns.push(cleanup);
	}

	hide(): void {
		void this.sharedSettings.push();
		this.cleanup();
		clearSettingsRequests(this.plugin.settingsUiState);
	}

	private cleanup(): void {
		for (const fn of this.cleanupFns) {
			fn();
		}
		this.cleanupFns = [];
	}
}
