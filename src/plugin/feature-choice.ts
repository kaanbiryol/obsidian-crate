import { Notice, TFile, TFolder, type TAbstractFile } from 'obsidian';
import type CratePlugin from './CratePlugin';
import type { FeaturePolicy } from '../protocol/feature-policy';
import { openFeatureChoiceModal, type FeatureChoice } from '../ui/settings/feature-choice-modal';
import { adoptSharedFeatures, featureFolder, FEATURES, requestFeatures, setSharedFeature, type Feature } from './feature-settings';

/** Markdown notes under a folder, from the vault's file index without reading them. */
function countNotes(plugin: CratePlugin, folder: string): number {
	const root = plugin.app.vault.getAbstractFileByPath(folder);
	if (!(root instanceof TFolder)) return 0;
	let count = 0;
	const pending: TAbstractFile[] = [...root.children];
	for (let file = pending.pop(); file; file = pending.pop()) {
		if (file instanceof TFolder) pending.push(...file.children);
		else if (file instanceof TFile && file.extension === 'md') count++;
	}
	return count;
}

/** After connecting, offers each feature this vault has not confirmed. The first device to
 * finish saves the choice to the server policy for every device; once saved, later devices
 * take it without asking. Finish turns the selected ones on as the settings toggle does;
 * closing changes nothing. */
export async function offerFeatureChoice(plugin: CratePlugin): Promise<void> {
	const features = (['reminders', 'reading'] as const).filter(feature => !FEATURES[feature].confirmed(plugin));
	if (!features.length) return;
	// Offline, the step still opens with this device's folders.
	const policy = await requestFeatures(plugin).catch(() => null);
	// A policy no device has saved has no revision; its defaults say nothing about other devices.
	if (policy?.revision != null) {
		await adoptSharedChoice(plugin, policy, features);
		return;
	}
	const choices: FeatureChoice[] = [];
	for (const feature of features) {
		const folder = await featureFolder(plugin, feature).catch(() => FEATURES[feature].localFolder(plugin));
		choices.push({ feature, folder, notes: countNotes(plugin, folder) });
	}
	const selected = await openFeatureChoiceModal(plugin.app, choices);
	if (!selected) return;
	for (const feature of features) {
		const enabled = selected.includes(feature);
		// Saving a feature left off too records the choice, so other devices do not ask again.
		if (!enabled && !policy?.[feature]) continue;
		try { await setSharedFeature(plugin, feature, enabled); }
		catch (error) { new Notice(`Could not turn ${enabled ? 'on' : 'off'} ${feature}: ${error instanceof Error ? error.message : 'Unknown error'}`); }
	}
	if (selected.length) plugin.refreshSettingsTab();
}

/** Confirms here the features another device already turned on for this vault. */
async function adoptSharedChoice(plugin: CratePlugin, policy: FeaturePolicy, features: readonly Feature[]): Promise<void> {
	const adopted = features.filter(feature => policy[feature]);
	if (!adopted.length) return;
	try {
		await adoptSharedFeatures(plugin, policy, adopted);
		plugin.refreshSettingsTab();
	} catch (error) {
		new Notice(`Could not turn on Crate features: ${error instanceof Error ? error.message : 'Unknown error'}`);
	}
}
