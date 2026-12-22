import type { SettingDefinitionRender } from 'obsidian';
import { afterEach, expect, it, vi } from 'vitest';
import { FakeElement, MockSetting, createObsidianUiModule, resetObsidianUiMocks } from '../../test/fakes/obsidian-ui';

const rendered: string[] = [];
const section = (name: string) => vi.fn(() => { rendered.push(name); });

afterEach(() => {
	rendered.length = 0;
	resetObsidianUiMocks();
	vi.resetModules();
	vi.doUnmock('obsidian');
});

async function mountTab(isConfigured: boolean, reminders = true) {
	vi.doMock('obsidian', () => ({ ...createObsidianUiModule(), PluginSettingTab: class {
		readonly containerEl = new FakeElement('div');
		constructor(public readonly app: unknown, public readonly plugin: unknown) {}
	} }));
	vi.doMock('./appearance-section', () => ({ renderAppearanceSettings: section('appearance') }));
	vi.doMock('../plugin/settings-disclosure', () => ({ createSettingsDisclosure: vi.fn() }));
	vi.doMock('./infrastructure/usage-section', () => ({ renderUsageSection: section('usage') }));
	vi.doMock('./infrastructure/connection-status', () => ({ renderConnectionStatus: section('connection') }));
	vi.doMock('./infrastructure/server-selection-setting', () => ({ renderForgetServerSetting: section('forget server') }));
	vi.doMock('./infrastructure/config-section', () => ({
		renderConfigSection: section('config'), renderServerSection: section('server'), renderServerUpdateNotice: section('update notice'),
	}));
	vi.doMock('./devices-section', () => ({ renderDevicesSection: section('devices') }));
	vi.doMock('./infrastructure/self-hosted-update-notice', () => ({ renderSelfHostedUpdateNotice: section('self-hosted update notice') }));
	vi.doMock('./infrastructure/infrastructure-section', () => ({ renderInfrastructureSection: section('infrastructure'), renderServerActions: section('server actions') }));
	vi.doMock('./sync-section', () => ({ renderSyncSection: section('sync') }));
	vi.doMock('../../reminders/ui/plugin/settings-section', () => ({ renderRemindersSettings: section('reminders') }));
	vi.doMock('./notifications-section', () => ({ renderNotificationsSection: section('notifications') }));
	vi.doMock('./reminders-web-app', () => ({ renderCrateWebApp: section('web app') }));
	vi.doMock('../../reading/ui/plugin/settings-section', () => ({ renderReadingSettings: section('reading') }));
	vi.doMock('./get-started-section', () => ({ renderGetStartedSection: section('get started'), renderShowGetStartedSetting: section('show get started') }));
	vi.doMock('./settings-view-state', () => ({ captureSettingsView: vi.fn(), restoreSettingsView: vi.fn() }));
	const observe = vi.fn();
	vi.doMock('../../plugin/shared-settings-sync', () => ({ sharedSettingsSync: () => ({ observe, push: vi.fn() }) }));
	const { CrateSettingTab } = await import('./settings-tab');
	const plugin = { manifest: { version: '1.0.0' }, settings: { cloudflareDeployment: null }, remindersSettings: { enabled: reminders }, syncRuntime: { isConfigured: () => isConfigured } };
	const tab = new CrateSettingTab({} as never, plugin as never);
	const [content, search] = tab.getSettingDefinitions() as { items: SettingDefinitionRender[] }[];
	return { content: content!.items, search: search!.items, observe };
}

async function display(isConfigured: boolean, reminders = true): Promise<string[]> {
	const { content } = await mountTab(isConfigured, reminders);
	const setting = new MockSetting(new FakeElement('div'));
	Object.assign(setting.settingEl, { closest: () => null });
	for (const item of content) item.render(setting as never, {} as never);
	return rendered;
}

it('renders nothing and does not hold back shared settings until Obsidian opens the tab', async () => {
	const { observe } = await mountTab(true);
	expect(rendered).toEqual([]);
	expect(observe).not.toHaveBeenCalled();
	await display(true);
	expect(rendered).not.toEqual([]);
});

it('gives Obsidian unique search names, which it uses as row keys', async () => {
	const { content, search } = await mountTab(true);
	expect(content.map(item => item.searchable)).toEqual([false]);
	const names = search.map(item => item.name);
	expect(new Set(names).size).toBe(names.length);
});

it('shows reminders, Reading and appearance controls before a server is connected', async () => {
	const sections = await display(false);
	expect(MockSetting.instances.map(setting => setting.nameEl.textContent)).toContain('Features');
	// Without a server the notifications section holds only desktop notifications.
	expect(sections).toEqual(expect.arrayContaining(['config', 'reminders', 'notifications', 'reading', 'appearance']));
});

it('puts appearance after the features, outside the sync group', async () => {
	const sections = await display(true);
	expect(sections.indexOf('appearance')).toBe(sections.indexOf('show get started') + 1);
	expect(sections.indexOf('appearance')).toBeLessThan(sections.indexOf('infrastructure'));
});

it('keeps notifications with the feature controls once connected', async () => {
	const sections = await display(true);
	const features = sections.indexOf('reminders');
	expect(sections.slice(features, features + 3)).toEqual(['reminders', 'notifications', 'reading']);
});

it('hides notifications while Reminders is off, since the server refuses reminder settings then', async () => {
	const sections = await display(true, false);
	expect(sections).toEqual(expect.arrayContaining(['reminders', 'reading']));
	expect(sections).not.toContain('notifications');
});

it('puts the get started checklist first and its show row after the features', async () => {
	const sections = await display(false);
	expect(sections.slice(0, 3)).toEqual(['update notice', 'self-hosted update notice', 'get started']);
	expect(sections.indexOf('show get started')).toBe(sections.indexOf('reading') + 1);
});
