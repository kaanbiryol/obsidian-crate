import assert from 'node:assert/strict';
import { chromium, webkit, expect } from '@playwright/test';
import { buildPwaPreviewAssets } from '../support/preview/pwa-preview-assets.mjs';
import { listenPwaPreviewServer } from '../support/preview/pwa-preview-server.mjs';

// Use the built production app. Only the reminder API is replaced with local,
// deterministic data; all list, navigation, editor and cache code is real.
const assets = await buildPwaPreviewAssets();
const { server, origin } = await listenPwaPreviewServer({ port: 0, assets });
const cardSelector = '.sidebar-reminder-card-wrapper';
const pageSize = 200;
const round = value => Math.round(value);
// CRATE_CAPACITY_COUNTS=40,1000 measures other sizes; at most one page skips the page checks.
const counts = (process.env.CRATE_CAPACITY_COUNTS || '1000,10000').split(',').map(Number);
// Main-thread time blocked in spans over 50 ms since `since`, so a phase's work shows apart
// from animation and network waits.
const blockedSince = (page, since) => page.evaluate(start => Math.round(globalThis.__crateLongTasks
  .filter(task => task.startTime + task.duration > start).reduce((sum, task) => sum + task.duration, 0)), since);

async function measureCapacity(browser, count) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    // WebKit has no Long Tasks API: a 10 ms timer records each gap over 50 ms as a blocked span.
    await page.addInitScript(() => {
      const tasks = globalThis.__crateLongTasks = [];
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        if (now - last > 50) tasks.push({ startTime: last, duration: now - last });
        last = now;
      }, 10);
    });
    // Operational timeout only: timing figures are diagnostic, not machine-
    // dependent pass/fail budgets. Each scenario has a finite set of actions.
    page.setDefaultTimeout(60_000);
    const reminders = Array.from({ length: count }, (_, index) => ({
      id: `capacity-${index}`, content: `Capacity reminder ${String(index + 1).padStart(5, '0')}`,
      description: `Synthetic reminder ${index + 1}`, project: 'Inbox', priority: 4,
      completed: false, filePath: 'Reminders/Inbox.md', revision: 'capacity-revision-1',
      lineNumber: index + 1,
    }));
    const payloadBytes = Buffer.byteLength(JSON.stringify({ reminders, projects: ['Inbox'], issues: [] }));
    const mutations = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/reminders/list?*', route => route.fulfill({
      json: { reminders, projects: ['Inbox'], issues: [] },
    }));
    await page.route('**/reminders/update', route => {
      const body = route.request().postDataJSON();
      mutations.push(body);
      const reminder = reminders.find(item => item.id === body.id);
      assert.ok(reminder, 'mutation must target one of the loaded reminders');
      assert.equal(body.expectedRevision, reminder.revision);
      assert.equal(body.filePath, reminder.filePath);
      Object.assign(reminder, { content: body.content, description: body.description, revision: 'capacity-revision-2' });
      return route.fulfill({ json: { success: true, reminder } });
    });

    await page.goto(`${origin}/notifications?folder=Reminders&tab=inbox`);
    const cards = page.locator(cardSelector);
    await expect(cards).toHaveCount(Math.min(count, pageSize), { timeout: 60_000 });
    await expect(cards.first()).toBeInViewport();
    const firstListBlockedMs = await blockedSince(page, 0);
    const initial = await page.evaluate(selector => {
      const cards = [...document.querySelectorAll(selector)];
      const row = cards[0].closest('[data-reminder-id]');
      return {
        firstListMs: performance.now(),
        renderedCards: cards.length,
        uniqueReminders: new Set(cards.map(card => card.closest('[data-reminder-id]').getAttribute('data-reminder-id'))).size,
        domElements: document.querySelectorAll('*').length,
        rowContentVisibility: getComputedStyle(row).contentVisibility,
      };
    }, cardSelector);
    assert.equal(initial.uniqueReminders, Math.min(count, pageSize), 'the current page must have unique reminder rows');
    const pageSelect = page.getByRole('combobox', { name: 'Active reminders page', exact: true });
    if (count > pageSize) await expect(pageSelect.locator('option')).toHaveCount(Math.ceil(count / pageSize));
    await expect(page.locator('[data-action="open-create-modal"]')).toBeVisible();

    const startedEditing = await page.evaluate(() => performance.now());
    await cards.first().click();
    // Scope editor selectors so benchmark timings do not include accessibility
    // tree scans of every reminder by the browser automation harness.
    const editor = page.locator('.pwa-modal-sheet__container--reminder[role="dialog"]');
    const title = editor.locator('[contenteditable="true"][aria-label="Reminder title"]');
    await expect(title).toBeFocused();
    await expect(title).toHaveText('Capacity reminder 00001');
    const openEditorMs = await page.evaluate(started => performance.now() - started, startedEditing);
    const openEditorBlockedMs = await blockedSince(page, startedEditing);
    await title.fill('Capacity edit confirmed');
    const startedSaving = await page.evaluate(() => performance.now());
    const refreshedAfterFirstSave = page.waitForResponse(response => new URL(response.url()).pathname === '/reminders/list');
    await editor.locator('button[data-action="save-reminder"]').click();
    await editor.waitFor({ state: 'detached' });
    const saveClosedMs = await page.evaluate(started => performance.now() - started, startedSaving);
    await expect(cards.first()).toHaveAttribute('aria-label', 'Capacity edit confirmed. Press Enter to edit reminder.');
    // Measure the visible optimistic save separately from server acknowledgement.
    const saveMs = await page.evaluate(started => performance.now() - started, startedSaving);
    const saveBlockedMs = await blockedSince(page, startedSaving);
    await expect.poll(() => mutations.length).toBe(1);
    await (await refreshedAfterFirstSave).finished();
    await expect(cards.first()).toHaveAttribute('aria-label', 'Capacity edit confirmed. Press Enter to edit reminder.');

    // Exercise a view switch away from the full list and back, then reach both
    // the middle and end of the scroll range instead of only checking row count.
    const startedNavigation = await page.evaluate(() => performance.now());
    await page.locator('[data-action="switch-tab"][data-tab="today"]').click();
    await expect(page.locator('.reminders-view.is-today')).toBeVisible();
    // The settled inbox stays mounted but hidden as `.pwa-tab-retained`.
    await expect(page.locator(`${cardSelector}:not(.pwa-tab-retained *)`)).toHaveCount(0);
    const awayMs = await page.evaluate(started => performance.now() - started, startedNavigation);
    const awayBlockedMs = await blockedSince(page, startedNavigation);
    const startedReturn = await page.evaluate(() => performance.now());
    await page.locator('[data-action="switch-tab"][data-tab="inbox"]').click();
    await expect(cards).toHaveCount(Math.min(count, pageSize), { timeout: 60_000 });
    const returnMs = await page.evaluate(started => performance.now() - started, startedReturn);
    const returnBlockedMs = await blockedSince(page, startedReturn);
    for (const index of count > pageSize ? [Math.floor(count / 2), count - 1] : []) {
      await pageSelect.focus();
      await pageSelect.selectOption(String(Math.floor(index / pageSize)));
      await expect(pageSelect).toHaveValue(String(Math.floor(index / pageSize)));
      await expect(pageSelect).toBeFocused();
      // Exiting rows remain mounted during pagination. A positional locator can
      // select an old row that detaches while Playwright is scrolling it.
      const card = page.locator(`[data-reminder-id="${reminders[index].id}"] ${cardSelector}`);
      await expect(card).toBeAttached();
      await expect(cards).toHaveCount(Math.min(pageSize, count - Math.floor(index / pageSize) * pageSize));
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeInViewport();
      await expect(card).toHaveAttribute('aria-label', `${reminders[index].content}. Press Enter to edit reminder.`);
    }
    await cards.last().click();
    await expect(title).toHaveText(reminders.at(-1).content);
    await title.fill('Last page edit confirmed');
    const refreshedAfterLastSave = page.waitForResponse(response => new URL(response.url()).pathname === '/reminders/list');
    await editor.locator('button[data-action="save-reminder"]').click();
    await editor.waitFor({ state: 'detached' });
    await expect.poll(() => mutations.length).toBe(2);
    await (await refreshedAfterLastSave).finished();
    await expect(cards.last()).toHaveAttribute('aria-label', 'Last page edit confirmed. Press Enter to edit reminder.');
    assert.equal(mutations[1].id, `capacity-${count - 1}`, 'last-page edit must retain its original reminder identity');
    // Reopen with the cached list on this device; the list request waits so the cache shows first.
    let releaseList;
    const listHeld = new Promise(resolve => { releaseList = resolve; });
    await page.unroute('**/reminders/list?*');
    await page.route('**/reminders/list?*', async route => { await listHeld; await route.fulfill({ json: { reminders, projects: ['Inbox'], issues: [] } }); });
    await page.reload();
    await expect(cards).toHaveCount(Math.min(count, pageSize), { timeout: 60_000 });
    const cachedReopen = await page.evaluate(() => ({ shownMs: performance.now(),
      blockedMs: globalThis.__crateLongTasks.reduce((sum, task) => sum + task.duration, 0) }));
    releaseList();
    assert.deepEqual(errors, [], 'large-list interactions must not throw browser errors');

    return {
      reminders: count, payloadBytes, firstListMs: round(initial.firstListMs), firstListBlockedMs,
      openEditorMs: round(openEditorMs), openEditorBlockedMs, saveClosedMs: round(saveClosedMs), saveMs: round(saveMs), saveBlockedMs,
      navigateAwayMs: round(awayMs), navigateAwayBlockedMs: awayBlockedMs, navigateBackMs: round(returnMs), navigateBackBlockedMs: returnBlockedMs,
      cachedReopenMs: round(cachedReopen.shownMs), cachedReopenBlockedMs: round(cachedReopen.blockedMs),
      renderedCards: initial.renderedCards, domElements: initial.domElements,
      rowContentVisibility: initial.rowContentVisibility,
      rendering: 'paginated', pageSize,
      viewportVirtualized: false,
    };
  } finally { await context.close(); }
}

try {
  for (const browserType of [chromium, webkit]) {
    const browser = await browserType.launch();
    try {
      for (const count of counts) {
        const result = await measureCapacity(browser, count);
        console.log(JSON.stringify({ browser: browserType.name(), ...result }));
      }
    } finally { await browser.close(); }
  }
} finally { await new Promise(resolve => server.close(resolve)); }
