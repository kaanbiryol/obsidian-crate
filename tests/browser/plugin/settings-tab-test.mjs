import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';
import { obsidianDomHelpers, obsidianDialogModule, hostStyles } from '../support/obsidian-dialog-fixture.mjs';
import { obsidianSettingsModule } from '../support/obsidian-settings-fixture.mjs';

// Renders the production settings tab and sections, and checks that Obsidian's settings
// search lists every row they render and leads to it.
const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
    import { settingsWindow } from 'obsidian';
    import { CrateSettingTab } from './src/ui/settings/settings-tab';
    import { DEFAULT_SETTINGS } from './src/plugin/settings-types';
    import { DEFAULT_REMINDERS_SETTINGS } from './src/reminders/settings';
    import { createSettingsUiState } from './src/ui/settings/settings-ui-state';
    ${obsidianDomHelpers}
    const cloudflare = { accountId: 'account', accountName: 'Example account', workerName: 'crate', workerUrl: 'https://crate.example.workers.dev',
      d1DatabaseId: 'database', d1DatabaseName: 'crate', r2BucketName: 'crate', lastDeployedVersion: '1', lastKnownRevision: 1 };
    window.mount = ({ configured = false, deployment = null, reminders = true, settings = {} }) => {
      document.body.replaceChildren();
      document.body.createDiv({cls:'modal mod-settings mod-sidebar-layout'}).createDiv({cls:'modal-content vertical-tabs-container'}).createDiv({cls:'vertical-tab-content-container'});
      const listeners = new Set();
      const api = {
        listTokens: async () => ({ tokens: [] }),
        getHostStatus: async () => null,
        getPushSubscriptions: async () => ({ subscriptions: [] }),
        getNotificationPolicy: async () => ({ policy: null }),
        getSharedSettings: async () => ({ settings: null }),
      };
      const state = window.state = { configured, listeners };
      const plugin = window.plugin = {
        app: { vault: { configDir: '.obsidian' } }, manifest: { version: '1.0.0' },
        settings: { ...DEFAULT_SETTINGS, workerUrl: configured ? 'https://crate.example.workers.dev' : '', getStartedDismissed: true,
          cloudflareDeployment: deployment ? { ...cloudflare, ...deployment } : null, ...settings },
        remindersSettings: { ...DEFAULT_REMINDERS_SETTINGS, enabled: reminders, confirmed: true },
        settingsUiState: createSettingsUiState(),
        secretStorage: { get: () => null },
        cloudflareSavedLogin: { connected: true, snapshot: null },
        syncRuntime: { isConfigured: () => state.configured, getApiClient: () => state.configured ? api : null,
          getState: () => ({ status: 'idle', pendingChanges: 0, lastSync: null, lastError: null }),
          addStateChangeListener: fn => listeners.add(fn), removeStateChangeListener: fn => listeners.delete(fn),
          getVersionInfo: async () => { throw new Error('offline'); }, getCachedVersionInfo: () => null },
        writeSettings: async update => { Object.assign(plugin.settings, update); },
        writeRemindersSettings: async update => { Object.assign(plugin.remindersSettings, update); },
      };
      const tab = window.tab = new CrateSettingTab(plugin.app, plugin);
      settingsWindow.add(tab);
    };
    window.settingsWindow = settingsWindow;
  ` },
  bundle: true, write: false, format: 'iife', platform: 'browser', loader: { '.scss': 'empty' }, alias: { '@': './src' }, external: ['electron'],
  banner: { js: 'const noFiles = () => ({});' }, define: { 'import.meta.glob': 'noFiles' },
  plugins: [{ name: 'obsidian-host', setup(builder) {
    builder.onResolve({ filter: /^(obsidian|virtual:crate-cloudflare-artifacts)$/ }, args => ({ path: args.path, namespace: 'host' }));
    builder.onLoad({ filter: /.*/, namespace: 'host' }, args => ({ contents: args.path === 'obsidian'
      ? `${obsidianDialogModule}${obsidianSettingsModule}
        export const Platform = window.platform;`
      : `export const artifactFingerprint='fixture',selfHostedFingerprint='fixture',artifactVersion='1',d1SchemaGzipBase64='',d1SchemaSha256='',workerBundleGzipBase64='',workerBundleSha256='';` }));
  } }],
});
const css = await readFile(process.env.CRATE_PLUGIN_CSS_PATH ?? 'dist/styles.css', 'utf8');
const obsidianCss = process.env.CRATE_OBSIDIAN_CSS_PATH ? await readFile(process.env.CRATE_OBSIDIAN_CSS_PATH, 'utf8') : '';
const settingsStyles = '.vertical-tab-content-container{height:100dvh;width:100vw}.vertical-tab-content{height:100%;overflow-y:auto;padding:24px}.modal.mod-settings{width:100vw;height:100dvh}';
const output = '.generated/settings-tab-review';
await mkdir(output, { recursive: true });

const states = {
  'new vault': {},
  'reminders off': { reminders: false },
  'disconnected Cloudflare server': { deployment: {} },
  'unfinished Cloudflare server': { deployment: { lastDeployedVersion: null } },
  'Cloudflare server': { configured: true, deployment: {}, settings: { automaticSync: true, pushEnabled: true } },
  'self-hosted server': { configured: true, settings: { pushEnabled: false } },
};
// Rows whose name is the connected account; search finds them by their button instead.
const accountRows = ['Example account', 'Connected to Crate'];
// Fields and buttons of one connection form, found through the form or its button.
const formRows = ['Server address', 'Pairing code or access token', 'Connection'];
// Shown at the top only while it applies; it is not a setting.
const notices = ['Cloudflare update available', 'Check server version'];

await Promise.all([chromium, webkit].map(async browserType => {
  const browser = await browserType.launch();
  try {
    await Promise.all([[1100, 900], [390, 844]].map(async ([width, height]) => {
      const phone = width < 700;
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, reducedMotion: 'reduce' });
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.route('https://settings-ui.test/**', route => route.fulfill({ contentType: 'text/html', body: `<html><head><style>${hostStyles}${settingsStyles}</style><style>${obsidianCss}</style><style>${css}</style></head><body class="theme-light ${phone ? 'is-mobile is-phone' : ''}"></body></html>` }));
      await page.goto('https://settings-ui.test/');
      await page.evaluate(phone => { window.platform = { isMobile: phone, isDesktopApp: !phone }; }, phone);
      await page.addScriptTag({ content: outputFiles[0].text });

      for (const [name, state] of Object.entries(states)) {
        const label = `${browserType.name()} ${width}px ${name}`;
        await page.evaluate(state => window.mount(state), state);
        assert.equal(await page.evaluate(() => window.tab.containerEl.childElementCount), 0, `${label}: registering the tab renders nothing`);

        const results = await page.evaluate(() => window.settingsWindow.results(window.tab).map(({ name, desc }) => ({ name, desc: desc ?? '' })));
        for (const result of results) {
          // Reopen each time so earlier results have not already mounted the row's disclosure.
          const found = await page.evaluate(({ name }) => {
            const { settingsWindow, tab } = window;
            if (settingsWindow.active) settingsWindow.close();
            tab.viewState = undefined;
            settingsWindow.select(tab, name);
            const row = tab.containerEl.querySelector('.is-flashing');
            if (!row) return null;
            const { top, bottom, height } = row.getBoundingClientRect();
            return { name: row.querySelector('.setting-item-name')?.textContent, buttons: [...row.querySelectorAll('button')].map(button => button.textContent),
              desc: row.querySelector('.setting-item-description')?.textContent ?? '', visible: height > 0 && top >= 0 && bottom <= innerHeight, focused: document.activeElement === row };
          }, result);
          assert.ok(found, `${label}: ${result.name} leads to a row`);
          assert.ok(found.name === result.name || found.buttons.includes(result.name), `${label}: ${result.name} leads to its own row, not ${found.name}`);
          assert.ok(found.desc.includes(result.desc), `${label}: ${result.name} is described as "${found.desc}"`);
          assert.ok(found.visible, `${label}: ${result.name} is in view`);
          assert.equal(found.focused, !phone, `${label}: ${result.name} takes focus on desktop only`);
        }

        const rendered = await page.evaluate(() => {
          for (let closed; (closed = [...document.querySelectorAll('.crate-settings details:not([open])')]).length;) {
            for (const details of closed) { details.open = true; details.dispatchEvent(new Event('toggle')); }
          }
          return [...document.querySelectorAll('.crate-settings .setting-item:not(.setting-item-heading)')]
            .filter(row => row.getClientRects().length).map(row => row.querySelector('.setting-item-name').textContent);
        });
        const names = results.map(result => result.name);
        assert.deepEqual(rendered.filter(row => !names.includes(row) && ![...accountRows, ...formRows, ...notices].includes(row)), [], `${label}: search lists every row`);
        assert.equal(await page.evaluate(() => { const el = document.querySelector('.vertical-tab-content'); return el.scrollWidth > el.clientWidth + 1; }), false, `${label}: no horizontal overflow`);
        await page.screenshot({ path: `${output}/${browserType.name()}-${width}-${name.replaceAll(' ', '-')}.png` });
      }

      // A server connected while settings are closed: Obsidian does not ask for definitions again.
      await page.evaluate(() => window.mount({}));
      assert.deepEqual(await page.evaluate(() => {
        const listed = () => window.settingsWindow.results(window.tab).some(def => def.name === 'Automatic sync');
        const before = listed(); window.state.configured = true; return [before, listed()];
      }), [false, true], 'Search follows the connection without an update');

      // An update keeps the open disclosure, focus and scroll, and leaves one set of listeners.
      await page.evaluate(() => window.mount({ configured: true, deployment: {}, settings: { automaticSync: true } }));
      await page.evaluate(() => { window.view = () => ({ focused: document.activeElement?.closest('.setting-item')?.querySelector('.setting-item-name')?.textContent,
        open: [...document.querySelectorAll('.crate-settings details[open]')].map(details => details.dataset.settingsSection),
        scroll: window.tab.containerEl.scrollTop, listeners: window.state.listeners.size, contents: document.querySelectorAll('.crate-settings').length }); });
      await page.evaluate(() => {
        window.settingsWindow.select(window.tab, 'Default reminders tab');
        [...document.querySelectorAll('.setting-item')].find(row => row.querySelector('.setting-item-name').textContent === 'Default reminders tab').querySelector('select').focus();
      });
      // Compared in one task, before sections load their server answers and change height.
      const [before, after] = await page.evaluate(() => { window.tab.update(); const before = window.view(); window.tab.update(); return [before, window.view()]; });
      assert.equal(before.focused, 'Default reminders tab');
      assert.deepEqual(before.open, ['Reminders']);
      assert.deepEqual(after, before, 'Updating keeps the settings view');
      await page.evaluate(() => window.settingsWindow.close());
      assert.equal(await page.evaluate(() => window.state.listeners.size), 0, 'Closing settings removes listeners');
      await page.evaluate(() => window.settingsWindow.open(window.tab));
      assert.deepEqual((await page.evaluate(() => window.view())).open, before.open, 'Reopening settings keeps open disclosures');

      assert.deepEqual(errors, []);
      await page.close();
    }));
  } finally { await browser.close(); }
}));
console.log('Plugin settings tab: Chromium/WebKit, desktop and phone, every rendered row found through settings search, updates and reopening passed. Synthetic Obsidian host; no server requests.');
