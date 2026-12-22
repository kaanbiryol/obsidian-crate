import { Platform, type SettingDefinitionRender } from 'obsidian';
import type CratePlugin from '../../plugin/CratePlugin';
import { canAddDeviceWithCode } from './add-device-modal';

type SettingsState = Pick<CratePlugin, 'settings' | 'remindersSettings' | 'syncRuntime' | 'cloudflareSavedLogin'>;

/** One setting in Obsidian's settings search. The settings sections render the row itself. */
interface SearchEntry {
	/** The row's name, or its button when the row is named after an account. */
	name: string;
	/** Fixed text from the row's description. */
	desc?: string;
	aliases?: string[];
	/** The disclosure that holds the row, when it has one. */
	section?: string;
	visible?: () => boolean;
}

function searchEntries(plugin: SettingsState): SearchEntry[] {
	const configured = () => plugin.syncRuntime.isConfigured();
	const deployment = () => plugin.settings.cloudflareDeployment;
	const cloudflareServer = () => Boolean(deployment()?.accountId && deployment()?.d1DatabaseId);
	const selfHosted = () => configured() && !deployment();
	const reminders = () => plugin.remindersSettings.enabled;
	const push = () => reminders() && configured() && plugin.settings.pushEnabled;

	return [
		{ name: 'Connect with Cloudflare', desc: 'Sign in to connect to', aliases: ['Server', 'Account', 'Set up sync'], visible: () => !configured() && !cloudflareServer() },
		{ name: 'Connect to your server', desc: 'All devices using this server share one vault.', aliases: ['Self-hosted', 'Server address', 'Pairing code', 'Access token'], section: 'Connect to your server', visible: () => !configured() && !deployment() },
		{ name: 'Pairing link', desc: 'Paste the pairing link from a device that is already connected.', aliases: ['Connect another device'], visible: () => !configured() },
		{ name: 'Forget saved connection', desc: 'Forget this vault’s saved server connection and sign out of Cloudflare on this device.', visible: () => !configured() && Boolean(deployment()) && !deployment()?.deletion },

		{ name: 'Sync status', desc: 'Last successful sync', aliases: ['Sync now'], visible: configured },
		{ name: 'End-to-end encryption', aliases: ['E2EE', 'Privacy', 'Recovery key'], visible: configured },
		{ name: 'Automatic sync', desc: 'sync after edits, on startup and resume, and at the chosen interval.', visible: configured },
		{ name: 'Sync delay after editing (seconds)', desc: 'wait this many seconds after a file changes before syncing.', aliases: ['Debounce'], section: 'Sync options', visible: () => configured() && plugin.settings.automaticSync },
		{ name: 'Check for remote changes', desc: 'how often to check for changes from your other devices.', aliases: ['Sync interval'], section: 'Sync options', visible: configured },
		{ name: 'Plugins and settings', desc: 'Other plugins and their settings sync with your vault.', section: 'Sync options', visible: configured },
		{ name: 'Sync Crate updates', desc: 'share the Crate version installed here with your other devices', aliases: ['Plugin updates'], section: 'Sync options', visible: configured },
		{ name: 'Excluded files and folders', desc: 'one pattern per line.', aliases: ['Ignore patterns', 'Exclusions'], section: 'Sync options', visible: configured },
		{ name: 'Preview exclusions', desc: 'Preview matching vault files, including hidden files and folders.', section: 'Sync options', visible: configured },
		{ name: 'Remove excluded server files', desc: 'Review and delete server copies matching your exclusions.', section: 'Sync options', visible: configured },
		{ name: 'Keep history for', desc: 'how long your server keeps previous file versions and saved vault states.', aliases: ['History retention', 'File versions'], section: 'Sync options', visible: configured },
		{ name: 'Crate web app', desc: 'Open it in your browser, or scan a QR code to set it up', aliases: ['PWA', 'Phone'], visible: () => Boolean(plugin.syncRuntime.getApiClient()) },

		{ name: 'Enable reminders', desc: 'pause or resume reminders and their notifications.', section: 'Reminders' },
		{ name: 'Reminders folder', desc: 'Crate scans this folder and adds hidden tracking IDs to checkbox lines.', section: 'Reminders' },
		{ name: 'Default due date', desc: 'choose the due date filled in for new reminders.', section: 'Reminders', visible: reminders },
		{ name: 'Open reminders on startup', desc: 'open the reminders view when Obsidian starts.', section: 'Reminders', visible: reminders },
		{ name: 'Default reminders tab', desc: 'the tab shown when you open the reminders view.', section: 'Reminders', visible: reminders },
		{ name: 'Upcoming range (days)', desc: 'how many days ahead to show in the upcoming view.', section: 'Reminders', visible: reminders },
		{ name: 'Push notifications', desc: 'send reminder notifications to subscribed phones and browsers.', section: 'Notifications', visible: () => reminders() && configured() },
		{ name: 'Desktop notifications', desc: 'show reminders while Obsidian is open.', section: 'Notifications', visible: () => reminders() && Platform.isDesktopApp },
		{ name: 'All-day notification time', aliases: ['Notification timezone'], section: 'Notifications', visible: () => reminders() && (configured() || Platform.isDesktopApp) },
		{ name: 'Notification folder and timezone', desc: 'set the notification folder to', section: 'Notifications', visible: push },
		{ name: 'Notification devices', desc: 'Phones and browsers set up to receive reminder push notifications.', section: 'Notifications', visible: push },
		{ name: 'Test notification', desc: 'Send a test notification to all enabled devices.', section: 'Notifications', visible: push },
		{ name: 'Enable reading', desc: 'pause or resume reading and article downloads.', aliases: ['Read later', 'Saved articles'], section: 'Reading' },
		{ name: 'Reading folder', desc: 'Notes in this folder appear in reading.', section: 'Reading' },
		{ name: 'Article images', desc: 'applies to articles saved from now on.', section: 'Reading' },
		{ name: 'Get started', desc: 'Show the setup checklist at the top of these settings.', visible: () => configured() && plugin.settings.getStartedDismissed },
		{ name: 'List style', desc: 'use flat rows or cards for reminders, projects, and saved links', aliases: ['Appearance'] },

		{ name: 'Reconnect', aliases: ['Connection', 'Cloudflare'], section: 'Account and devices', visible: () => configured() || cloudflareServer() },
		{ name: 'Disconnect this device', aliases: ['Sign out', 'Account'], section: 'Account and devices', visible: configured },
		{ name: 'Add a device', aliases: ['Pair', 'QR code'], section: 'Account and devices', visible: () => selfHosted() || (configured() && canAddDeviceWithCode(plugin)) },
		{ name: 'Connected devices and sessions', desc: 'Browsers and home screen apps appear separately, even on the same device.', section: 'Account and devices', visible: configured },
		{ name: 'Warn before R2 billing', desc: 'show a notice when R2 reaches 80% of its free allowance.', aliases: ['Cloudflare usage'], section: 'Usage', visible: () => configured() && Boolean(deployment()?.accountId) },
		{ name: 'Usage metrics', aliases: ['Cloudflare usage', 'Allowances'], section: 'Usage', visible: () => configured() && Boolean(deployment()?.accountId) },
		{ name: 'Plugin version', section: 'Server' },
		{ name: 'Bundled server', desc: 'Revision', aliases: ['Server version'], section: 'Server', visible: configured },
		{ name: 'Connected server', aliases: ['Server version', 'Check version'], section: 'Server', visible: configured },
		{ name: 'Interrupted server update', desc: 'Check an interrupted update and recover it', section: 'Server', visible: () => configured() && cloudflareServer() },
		{ name: 'Server backup recovery', aliases: ['Restore backup'], section: 'Server', visible: () => cloudflareServer() && !deployment()?.deletion },
		{ name: 'Server address', aliases: ['URL'], section: 'Server', visible: configured },
		{ name: 'Update server address', desc: 'After restarting a temporary tunnel, paste its new HTTPS address.', section: 'Server', visible: selfHosted },
		{ name: 'Server computer', aliases: ['Self-hosted'], section: 'Server', visible: selfHosted },
		{ name: 'Cloudflare dashboard', section: 'Server', visible: () => configured() && Boolean(deployment()) },
		{ name: 'Replace server files', desc: 'Replace the server copy of your vault with local files.', aliases: ['Force sync'], section: 'Server', visible: configured },
		{ name: 'Delete server and all data', section: 'Server', visible: cloudflareServer },

		{ name: 'File history', desc: 'Previous versions are kept for the period in', aliases: ['Recover deleted file'], section: 'Troubleshooting', visible: configured },
		{ name: 'Run diagnostics', desc: 'Check server compatibility, sign-in, health, and access to the synced file list.', section: 'Troubleshooting', visible: configured },
		{ name: 'Export diagnostics', desc: 'Review and copy a sync report to share with support.', section: 'Troubleshooting', visible: configured },
		{ name: 'Debug logging', desc: 'Write detailed sync and reminder logs to the developer console for troubleshooting.', section: 'Troubleshooting', visible: () => configured() || Boolean(deployment()?.d1DatabaseId) },
		{ name: 'Repair server', desc: 'Finish a deployment without deleting remote data.', section: 'Troubleshooting', visible: () => !configured() && cloudflareServer() && !deployment()?.lastDeployedVersion && !deployment()?.deletion },
	];
}

/** Search-only definitions. Their own rows stay hidden: selecting a result makes Obsidian
 * scroll to one, which opens the disclosure and shows the setting's real row instead. */
export function settingsSearchDefinitions(plugin: SettingsState, containerEl: HTMLElement): SettingDefinitionRender[] {
	return searchEntries(plugin).map(({ section, ...entry }) => ({
		...entry,
		render: ({ settingEl }) => {
			settingEl.scrollIntoView = options => { revealSetting(containerEl, entry.name, section, options); };
		},
	}));
}

function revealSetting(containerEl: HTMLElement, name: string, section: string | undefined, options?: boolean | ScrollIntoViewOptions): void {
	const open = (details: HTMLDetailsElement) => {
		if (details.open) return;
		details.open = true;
		// Sections mount on toggle, which the browser fires only later.
		details.dispatchEvent(new Event('toggle'));
	};
	const disclosure = Array.from(containerEl.querySelectorAll<HTMLDetailsElement>('.crate-settings details[data-settings-section]'))
		.find(details => details.getAttribute('data-settings-section') === section);
	if (disclosure) open(disclosure);

	const rows = Array.from(containerEl.querySelectorAll<HTMLElement>('.crate-settings .setting-item:not(.setting-item-heading)'));
	const row = rows.find(element => element.querySelector('.setting-item-name')?.textContent === name)
		?? rows.find(element => Array.from(element.querySelectorAll('button')).some(button => button.textContent === name))
		?? disclosure;
	if (!row) return;
	for (let details = row.closest('details'); details; details = details.parentElement?.closest('details') ?? null) open(details);
	row.scrollIntoView(options);
	if (Platform.isDesktopApp) row.focus({ preventScroll: true });
	// Obsidian's own highlight for a search result.
	row.addClass('is-flashing');
	window.setTimeout(() => row.removeClass('is-flashing'), 750);
}
