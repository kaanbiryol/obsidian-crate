import { Setting } from 'obsidian';
import type CratePlugin from '../../plugin/CratePlugin';

/** Where a settings section renders and how it asks the settings tab to render again.
 * A section that uses only some plugin members can name them, as in
 * `SettingsSectionContext<Pick<CratePlugin, 'settings'>>`; the tab still passes the plugin. */
export interface SettingsSectionContext<P = CratePlugin> {
	containerEl: HTMLElement;
	plugin: P;
	rerender: () => void;
}

/** Renders one settings tab section; returns a cleanup when it holds subscriptions or timers. */
export type SettingsSection = (context: SettingsSectionContext) => (() => void) | void;

export function createSettingsSectionHeading(containerEl: HTMLElement, title: string): Setting {
	return new Setting(containerEl)
		.setName(title)
		.setHeading()
		.setClass('crate-settings-section-heading');
}

export function createSettingsSubsectionHeading(containerEl: HTMLElement, title: string): Setting {
	return new Setting(containerEl)
		.setName(title)
		.setHeading()
		.setClass('crate-settings-subsection-heading');
}
