import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import { buildPwaPreviewAssets } from '../support/preview/pwa-preview-assets.mjs';
import { listenPwaPreviewServer } from '../support/preview/pwa-preview-server.mjs';
import { previewEnrollmentToken } from '../support/preview/pwa-preview-fixtures.mjs';

const reminders = [
	{ id: 'today', content: 'Send the draft', description: 'Review the detailed notes and include the final changes before sending the draft to the team.', dueDate: '2026-09-26' },
	{ id: 'tomorrow', content: 'Review the launch', dueDate: '2026-09-27' },
	{ id: 'later', content: 'Book the train', dueDate: '2026-09-29' },
	{ id: 'outside-range', content: 'Plan next month', dueDate: '2026-10-20' },
	{ id: 'completed', content: 'Finished task', dueDate: '2026-09-27', completed: true },
].map(reminder => ({ revision: 'fixture', description: '', priority: 4, completed: false, project: 'Work', filePath: 'Reminders/Work.md', ...reminder }));

// Freeze calendar calculations without replacing performance, rAF, or timers.
// Playwright's clock also virtualizes those APIs, which can drive JS frames out
// of sync with native CSS transitions under load.
async function fixCalendarDate(page) {
	await page.addInitScript(time => {
		const NativeDate = Date;
		globalThis.Date = new Proxy(NativeDate, {
			construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [time], newTarget),
			apply: () => new NativeDate(time).toString(),
			get: (target, property) => property === 'now' ? () => time : Reflect.get(target, property),
		});
	}, Date.parse('2026-09-26T12:00:00Z'));
}

async function checkTodayStartup({ page, origin }, reducedMotion) {
	let response = Promise.withResolvers();
	const list = Array.from({ length: 21 }, (_, index) => ({ ...reminders[0], id: `overdue-${index}`, dueDate: '2026-09-25' }));
	await page.route('**/reminders/list?*', async route => {
		await response.promise;
		await route.fulfill({ json: { reminders: list, projects: ['Work'], issues: [] } });
	});
	await page.addInitScript(() => {
		window.startupFrames = [];
		// Slow only the native startup fade so a dropped CI frame cannot skip
		// its entire painted interval. Keyframes and reduced-motion behavior
		// still come from the application, for both cold and cached launches.
		const animate = Element.prototype.animate;
		Element.prototype.animate = function(keyframes, options) {
			const animation = animate.call(this, keyframes, options);
			if (this.matches('.pwa-reminders-view .view-header-meta, .pwa-reminders-view .pwa-schedule-switcher, .pwa-reminders-view .reminders-content')
				&& Array.isArray(keyframes) && keyframes[0]?.opacity === 0 && keyframes.at(-1)?.opacity === 1) {
				animation.playbackRate = .16;
			}
			return animation;
		};
		const sample = () => {
			const shell = document.querySelector('.pwa-reminders-view');
			if (shell) {
				const regions = ['.view-header-meta', '.pwa-schedule-switcher', '.reminders-content'].map(selector => shell.querySelector(selector));
				const cards = [...shell.querySelectorAll('[data-reminder-id]')];
				window.startupFrames.push({
					loading: shell.hasAttribute('data-pwa-loading'),
					visible: regions.map(node => getComputedStyle(node).visibility),
					opacity: regions.map(node => Number(getComputedStyle(node).opacity)),
					geometry: regions.slice(0, 2).map(node => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }),
					cards: cards.length,
					cardY: cards[0]?.getBoundingClientRect().y,
					chrome: ['.view-header-title', '.view-header-actions', '.pwa-dock'].map(selector => Number(getComputedStyle(shell.querySelector(selector)).opacity)),
				});
			}
			requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	});
	try {
		await page.goto(`${origin}/notifications?token=${previewEnrollmentToken}&folder=Reminders&tab=today`);
		await expect(page.locator('.pwa-reminders-view[data-pwa-loading]')).toBeVisible();
		await expect(page.getByRole('group', { name: 'Reminder dates' })).toBeHidden();
		await expect(page.locator('.view-header-meta')).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.startupFrames.length)).toBeGreaterThan(1);
		response.resolve();
		for (const cached of [false, true]) {
			if (cached) {
				response = Promise.withResolvers();
				await page.reload();
			}
			await expect(page.locator('.view-header-count')).toHaveText('21 reminders');
			await expect(page.locator('.view-header-overdue')).toHaveText('21 overdue');
			await expect(page.locator('[data-reminder-id]')).toHaveCount(21);
			await expect.poll(() => page.evaluate(() => window.startupFrames.filter(frame => frame.cards === 21 && frame.opacity.every(value => value === 1)).length)).toBeGreaterThan(3);
			const frames = await page.evaluate(() => window.startupFrames);
			const ready = frames.filter(frame => frame.cards === 21);
			assert.ok(frames.filter(frame => frame.loading).every(frame => frame.visible[0] === 'hidden' && frame.visible[1] === 'hidden'), 'Keep counts and dates hidden together while loading');
			assert.ok(ready.every(frame => frame.opacity.every(value => Math.abs(value - frame.opacity[0]) < .01)), 'Counts, dates, and list must fade together');
			assert.equal(ready.some(frame => frame.opacity[0] > 0 && frame.opacity[0] < 1), reducedMotion !== 'reduce', 'Respect reduced motion for cold and cached launches');
			assert.ok(frames.every(frame => frame.chrome.every(value => value === 1)), 'Title, settings, and dock stay fully painted');
			assert.ok(frames.every(frame => JSON.stringify(frame.geometry) === JSON.stringify(frames[0].geometry)), 'Keep the count row and switcher stationary');
			assert.ok(ready.every(frame => Math.abs(frame.cardY - ready[0].cardY) < 1), 'The first card must not slide during the reveal');
			if (cached) {
				await page.evaluate(() => { window.startupFrames = []; });
				list[0].content = 'Updated draft after refresh';
				response.resolve();
				await expect(page.locator('[data-reminder-id="overdue-0"]')).toContainText('Updated draft after refresh');
				await expect.poll(() => page.evaluate(() => window.startupFrames.length)).toBeGreaterThan(15);
				assert.ok(await page.evaluate(() => window.startupFrames.every(frame => frame.opacity.every(value => value === 1))), 'Background refresh must not replay the reveal');
			}
		}
	} finally { response.resolve(); }
}

async function checkScheduleFade(page, nextView, interruptWith) {
	const reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
	const samples = await page.evaluate(async ({ nextView, interruptWith, reducedMotion }) => {
		const shell = document.querySelector('.pwa-reminders-view');
		const container = shell.querySelector('.reminders-content > .pwa-tab-transition');
		const current = () => container.querySelector(':scope > .pwa-tab-panel:not([data-leaving])');
		const rect = element => { const box = element.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; };
		const chrome = [shell.querySelector('.view-header'), shell.querySelector('.pwa-schedule-switcher'), shell.querySelector('.pwa-dock')];
		const chromeRects = chrome.map(rect);
		const select = name => [...shell.querySelectorAll('.pwa-schedule-chip')].find(button => button.textContent === name).click();
		let outgoing = current(), oldText = outgoing.textContent;
		const oldRect = rect(outgoing);
		select(nextView);
		// Seek native CSS transitions so a dropped CI frame cannot skip the
		// entire dissolve. Keep reduced-motion rendering on its normal frames.
		const samples = [], animations = new Map();
		for (let time = 0; time <= 420; time += 20) {
			if (reducedMotion) await new Promise(requestAnimationFrame);
			await Promise.resolve();
			if (interruptWith && time === 80) {
				outgoing = current(); oldText = outgoing.textContent;
				select(interruptWith); interruptWith = null; samples.length = 0;
				await Promise.resolve();
			}
			if (!reducedMotion) for (const layer of container.querySelectorAll(':scope > .pwa-tab-panel')) for (const animation of layer.getAnimations()) {
				if (animation.transitionProperty !== 'opacity' || animation.playState === 'finished') continue;
				if (!animations.has(animation)) { animation.pause(); animations.set(animation, time); }
				animation.currentTime = Math.min(time - animations.get(animation), Number(animation.effect.getTiming().duration));
			}
			const incoming = current(), style = getComputedStyle(incoming);
			const opacities = [...container.querySelectorAll(':scope > .pwa-tab-panel')].map(panel => Number(getComputedStyle(panel).opacity));
			const leavingStyle = getComputedStyle(outgoing);
			samples.push({
				outgoing: outgoing.isConnected ? Number(leavingStyle.opacity) : 0,
				coverage: 1 - opacities.reduce((gap, opacity) => gap * (1 - opacity), 1),
			fading: opacities.some(opacity => opacity > .1 && opacity < .9),
				inert: !outgoing.isConnected || (outgoing.inert && outgoing.getAttribute('aria-hidden') === 'true'),
				oldContent: outgoing.textContent === oldText,
				stationary: JSON.stringify(rect(incoming)) === JSON.stringify(oldRect) && style.transform === 'none',
				chromeStable: chrome.every((element, index) => element.isConnected && getComputedStyle(element).opacity === '1' && JSON.stringify(rect(element)) === JSON.stringify(chromeRects[index])),
				transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction],
			});
		}
		for (const animation of container.getAnimations({ subtree: true })) {
			if (animations.has(animation)) animation.finish();
		}
		return samples;
	}, { nextView, interruptWith, reducedMotion });
	assert.equal(samples.some(frame => frame.fading), !reducedMotion, 'Fade only when motion is enabled');
	assert.ok(samples.every(frame => frame.coverage === 1 && frame.inert && frame.oldContent && frame.stationary && frame.chromeStable), 'Keep the background covered and content stationary, departing content inert, and chrome stable');
	assert.ok(samples.some(frame => JSON.stringify(frame.transition) === JSON.stringify(['opacity', reducedMotion ? '0s' : '0.27s', 'cubic-bezier(0.3, 0.3, 0.2, 1)'])), 'Reuse the dock tab fade');
	await expect(page.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
}

// A transition-end cleanup and a new selection can be batched into one React
// commit. Reopening the departed view must start with a fresh opaque layer.
async function checkCleanupReversal(page) {
	await expect(page.locator('.reminders-content > .pwa-tab-transition > .pwa-tab-panel:not([data-leaving])')).toHaveCSS('opacity', '1');
	const result = await page.evaluate(async () => {
		const shell = document.querySelector('.pwa-reminders-view');
		const container = shell.querySelector('.reminders-content > .pwa-tab-transition');
		const button = name => [...shell.querySelectorAll('.pwa-schedule-chip')].find(button => button.textContent === name);
		const layers = () => [...container.querySelectorAll(':scope > .pwa-tab-panel')].map(panel => ({
			view: panel.dataset.tabView, opacity: Number(getComputedStyle(panel).opacity),
		}));
		const holdCleanup = event => {
			if (event.propertyName === 'opacity' && event.target.parentElement === container) event.stopImmediatePropagation();
		};
		container.addEventListener('transitionend', holdCleanup, true);
		button('Today').click();
		await Promise.resolve();
		// Finish only the setup fade while retaining its layers. Natural rapid
		// reversals are exercised separately below; this case targets batching.
		for (const animation of container.getAnimations({ subtree: true })) {
			if (animation.transitionProperty === 'opacity' && animation.effect?.target?.parentElement === container) animation.finish();
		}
		const before = layers();
		const departed = container.querySelector('[data-tab-view="upcoming"]');
		container.removeEventListener('transitionend', holdCleanup, true);
		departed.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'opacity' }));
		button('Upcoming').click();
		await Promise.resolve();
		// Inspect the native transition itself. A delayed compositor frame can
		// otherwise consume the entire fade before the first rAF sample.
		const frames = [], animations = new Set();
		for (let time = 0; time <= 160; time += 20) {
			for (const animation of container.getAnimations({ subtree: true })) {
				if (animation.transitionProperty !== 'opacity') continue;
				if (!animations.has(animation)) { animation.pause(); animations.add(animation); }
				animation.currentTime = Math.min(time, Number(animation.effect.getTiming().duration));
			}
			frames.push(layers());
		}
		for (const animation of animations) animation.finish();
		return { before, frames };
	});
	assert.deepEqual(result.before, [{ view: 'today', opacity: 1 }, { view: 'upcoming', opacity: 0 }]);
	assert.ok(result.frames.every(frame => frame.some(layer => layer.opacity === 1)),
		`Cleanup and immediate reopening must keep an opaque tab: ${JSON.stringify(result.frames)}`);
	assert.ok(result.frames.some(frame => frame.some(layer => layer.opacity > 0 && layer.opacity < 1)),
		`Reopening after cleanup must preserve the outgoing fade: ${JSON.stringify(result.frames)}`);
	await expect(page.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
}

// Compare each screen's actual contribution to the composite, not just its own
// opacity: swapping two partly faded layers can flash while both look animated.
async function checkRapidSwitches(page, dock = false) {
	const reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
	const frames = await page.evaluate(async dock => {
		const shell = document.querySelector('.pwa-reminders-view');
		const container = shell.querySelector(dock
			? '.pwa-navigation-viewport > .pwa-tab-transition'
			: '.reminders-content > .pwa-tab-transition');
		const sequence = dock
			? ['projects', 'inbox', 'today', 'inbox', 'projects', 'today']
			: ['today', 'upcoming', 'today', 'upcoming', 'today', 'upcoming'];
		// A removed and recreated view is a new layer, even with the same view key.
		const layerIds = new WeakMap(), animationIds = new WeakMap();
		let nextLayerId = 0, nextAnimationId = 0;
		const layerId = panel => {
			if (!layerIds.has(panel)) layerIds.set(panel, ++nextLayerId);
			return `${panel.dataset.tabView}:${layerIds.get(panel)}`;
		};
		const sample = () => {
			// Reading geometry for a long scrolled list can take several frames.
			// Keep the full sampling interval; a timestamp taken only afterwards
			// understates how much native animation time elapsed between reads.
			const started = performance.now();
			const animations = [...container.querySelectorAll(':scope > .pwa-tab-panel')].flatMap(panel => panel.getAnimations());
			const nativeTimes = animations.filter(animation => animation.transitionProperty === 'opacity').map(animation => {
				if (!animationIds.has(animation)) animationIds.set(animation, ++nextAnimationId);
				return { id: animationIds.get(animation), time: Number(animation.currentTime) };
			});
			const motionRate = animations.reduce((rate, animation) => {
				if (animation.transitionProperty !== 'opacity') return rate;
				const keys = animation.effect.getKeyframes(), duration = Number(animation.effect.getTiming().duration);
				const distance = Math.abs(Number(keys.at(-1).opacity) - Number(keys[0].opacity));
				// Native CSS reversals shorten both the span and duration. The shared fade's
				// steepest slope is its start, 1 / 0.22 (below 4.6); composite weights can include every layer.
				return rate + (duration > 0 ? 4.6 * distance / duration : 0);
			}, 0);
			const panels = [...container.querySelectorAll(':scope > .pwa-tab-panel')].sort((a, b) => Number(getComputedStyle(b).zIndex) - Number(getComputedStyle(a).zIndex));
			let uncovered = 1;
			const weights = {}, cards = {};
			for (const panel of panels) {
				const opacity = Number(getComputedStyle(panel).opacity);
				weights[panel.dataset.tabView] = uncovered * opacity;
				uncovered *= 1 - opacity;
				for (const row of panel.querySelectorAll('[data-reminder-id]')) {
					const rect = row.getBoundingClientRect();
					if (rect.top >= 0 && rect.bottom <= innerHeight) cards[`${panel.dataset.tabView}:${row.dataset.reminderId}`] = [rect.y, rect.height];
				}
			}
			return { started, time: performance.now(), connected: container.isConnected, active: container.querySelector(':scope > .pwa-tab-panel:not([data-leaving])')?.dataset.tabView, motionRate, nativeTimes, weights, uncovered, cards, order: panels.map(layerId) };
		};
		const frames = [sample()], start = performance.now();
		let step = 0, lastSwitch = start;
		while (step < sequence.length || performance.now() - lastSwitch < 400) {
			if (step < sequence.length && performance.now() - start >= step * 60) {
				const view = sequence[step++];
				const button = dock ? shell.querySelector(`.pwa-dock [data-tab="${view}"]`)
					: [...shell.querySelectorAll('.pwa-schedule-chip')].find(button => button.textContent.toLowerCase() === view);
				const before = sample();
				frames.push(before);
				button.click();
				await Promise.resolve();
				frames.push(sample());
				lastSwitch = performance.now();
			}
			await new Promise(requestAnimationFrame);
			frames.push(sample());
		}
		return frames;
	}, dock);
	const geometry = new Map();
	for (let index = 0; index < frames.length; index++) {
		const frame = frames[index], previous = frames[index - 1];
		assert.equal(frame.uncovered, 0, `Rapid switching must never expose the background: ${JSON.stringify(frame)}`);
		if (reducedMotion) assert.ok(Object.values(frame.weights).every(weight => weight === 0 || weight === 1), 'Reduced motion switches without intermediate fades');
		if (previous) {
			assert.deepEqual(frame.order.filter(view => previous.order.includes(view)), previous.order.filter(view => frame.order.includes(view)), 'Retained screens must not swap paint order on reversal');
		}
		if (previous && !reducedMotion) for (const view of new Set([...Object.keys(frame.weights), ...Object.keys(previous.weights)])) {
			const change = Math.abs((frame.weights[view] ?? 0) - (previous.weights[view] ?? 0));
			// Bound travel by the actual native transitions, including shortened
			// reversals. Include measurement work and one compositor frame of skew.
			// Without a native transition, a switch still permits no visible jump.
			const rate = Math.max(previous.motionRate, frame.motionRate);
			// WebKit can resolve a pending native start retrospectively: its
			// animation clock advances farther than performance.now between reads.
			const nativeElapsed = Math.max(0, ...frame.nativeTimes.map(({ id, time }) =>
				time - (previous.nativeTimes.find(animation => animation.id === id)?.time ?? 0)));
			const elapsed = Math.max(frame.time - previous.started, nativeElapsed) + 17;
			assert.ok(change <= .04 + elapsed * rate,
				`${view} flashed by ${change.toFixed(3)} in ${(frame.time - previous.time).toFixed(1)}ms: ${JSON.stringify({ previous, frame })}`);
		}
		for (const [id, rect] of Object.entries(frame.cards)) {
			const before = geometry.get(id);
			if (before) assert.ok(rect.every((value, i) => Math.abs(value - before[i]) < 1), `${id} changed geometry during a switch: ${before} -> ${rect}`);
			geometry.set(id, rect);
		}
	}
	assert.equal(frames.some(frame => Object.values(frame.weights).some(weight => weight > 0 && weight < 1)), !reducedMotion,
		`Rapid switches must exercise the dissolve only when motion is enabled: ${JSON.stringify(frames)}`);
	assert.equal(frames.at(-1).weights[dock ? 'today' : 'upcoming'], 1, 'Settle on the latest requested screen');
	await expect(page.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
}

// Assets are immutable across scenarios; browsers, origins, routes and storage
// belong to each named test and are always released after a failure.
let previewAssets;
function scheduleScenario(engine, name, run, { reducedMotion = 'no-preference', list = reminders } = {}) {
	test(`PWA schedule ${engine.name()}: ${name}`, { timeout: 90000 }, async () => {
		previewAssets ??= buildPwaPreviewAssets();
		const { server, origin } = await listenPwaPreviewServer({ port: 0, assets: await previewAssets });
		let browser, page;
		try {
			await mkdir('test-results/schedule', { recursive: true });
			browser = await engine.launch();
			const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
				timezoneId: 'UTC', serviceWorkers: 'block', reducedMotion });
			page = await context.newPage();
			const errors = [];
			page.on('pageerror', error => errors.push(error.message));
			await fixCalendarDate(page);
			await page.route('**/reminders/list?*', route => route.fulfill({ json: { reminders: list, projects: ['Work'], issues: [] } }));
			const live = page.locator('.pwa-reminders-view:not([data-pwa-opening])');
			const chips = live.getByRole('group', { name: 'Reminder dates' });
			const chip = name => chips.getByRole('button', { name, exact: true });
			const dock = live.locator('.pwa-dock');
			const row = id => live.locator(`[data-reminder-id="${id}"]`);
			const control = chips.locator('.pwa-schedule-control');
			const open = async (tab = 'upcoming') => {
				await page.goto(`${origin}/notifications?token=${previewEnrollmentToken}&folder=Reminders&tab=${tab}&upcomingDays=7`);
				await expect(live).toBeVisible();
				await expect(live).not.toHaveAttribute('data-pwa-loading');
				await expect(chips).toBeVisible();
				await expect(chip(tab === 'today' ? 'Today' : 'Upcoming')).toHaveAttribute('aria-pressed', 'true');
				await expect(chips).toHaveCSS('opacity', '1');
				await expect(live.locator('.reminders-content')).toHaveCSS('opacity', '1');
				await expect(page.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
			};
			await run({ page, origin, live, chips, chip, dock, row, control, open, engine });
			assert.deepEqual(errors, []);
		} catch (error) {
			if (page) await page.screenshot({ path: `test-results/schedule/${engine.name()}-${name.replace(/[^a-z0-9]+/gi, '-')}-failure.png` });
			throw error;
		} finally {
			try { await browser?.close(); }
			finally { await new Promise(resolve => server.close(resolve)); }
		}
	});
}

async function checkLaunchGeometry({ page, origin, live, chips, chip, dock, initialTab }) {
	const geometry = () => page.locator('.pwa-schedule-switcher').evaluate(element => {
		const rect = node => { const box = node.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; };
		return [rect(element), ...Array.from(element.querySelectorAll('.pwa-schedule-control, .pwa-schedule-chip'), rect)];
	});

	const app = Promise.withResolvers();
	await page.route('**/notifications/app.js*', async route => { await app.promise; await route.continue(); });
	try {
		await page.goto(`${origin}/notifications?token=${previewEnrollmentToken}&folder=Reminders&tab=${initialTab}&upcomingDays=7`, { waitUntil: 'commit' });
		const opening = page.locator('.pwa-launch-splash');
		await expect(opening.locator('.pwa-schedule-switcher')).toBeHidden();
		await expect(opening.locator('.view-header-title')).toHaveText('Reminders');
		await expect(opening.locator('.pwa-schedule-chip[aria-pressed="true"]')).toHaveText(initialTab === 'today' ? 'Today' : 'Upcoming');
		const openingGeometry = await geometry();
		app.resolve();
		await expect(live).toBeVisible();
		await expect(live.locator('.view-header-title')).toHaveText('Reminders');
		assert.deepEqual(await geometry(), openingGeometry, 'Chips must not shift between the cached shell and the live app');
		await expect(chip(initialTab === 'today' ? 'Today' : 'Upcoming')).toHaveAttribute('aria-pressed', 'true');
		await expect(dock.getByRole('button', { name: 'Reminders', exact: true })).toHaveAttribute('aria-current', 'page');
		await expect(dock.locator('.pwa-dock__indicator')).toHaveCSS('opacity', '1');
		await expect(chips).toHaveCSS('opacity', '1');
	} finally { app.resolve(); await page.unroute('**/notifications/app.js*'); }
}

async function checkFiltersAndNavigation({ live, chips, chip, dock, row, open }) {
	await open();
	await expect(row('tomorrow')).toBeVisible();
	await expect(row('later')).toBeVisible();
	await expect(row('today')).toHaveCount(0);
	await expect(row('outside-range')).toHaveCount(0);
	await expect(row('completed')).toHaveCount(0);
	await expect(live.locator('.upcoming-date-header')).toHaveCount(2);
	await expect(live.locator('.view-header-count')).toHaveText('2 reminders');
	for (const name of ['Today', 'Upcoming', 'Today', 'Upcoming']) await chip(name).tap();
	await expect(chip('Upcoming')).toHaveAttribute('aria-pressed', 'true');
	await expect(chips.locator('[aria-pressed="true"]')).toHaveCount(1);
	await expect(live.locator('.pwa-tab-panel')).toHaveCount(2);
	await dock.getByRole('button', { name: 'Inbox', exact: true }).tap();
	await expect(chips).toHaveCount(0);
	await dock.getByRole('button', { name: 'Reminders', exact: true }).tap();
	await expect(chip('Today')).toHaveAttribute('aria-pressed', 'true');
	await expect(row('today')).toBeVisible();
}

async function checkContrastAndKeyboard({ page, live, chips, chip, row, control, open }) {
	await open();
	// Higher contrast adds borders to the selection. Percentage transforms
	// travel by its border box, which can differ from computed content width.
	await page.emulateMedia({ reducedMotion: 'no-preference', contrast: 'more' });
	const upcomingButton = await chip('Upcoming').elementHandle();
	await chip('Today').tap();
	await expect(row('today')).toBeVisible();
	await expect(row('tomorrow')).toBeHidden();
	await expect(live.locator('.view-header-count')).toHaveText('1 reminder');
	await expect.poll(() => control.evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element, '::after').transform).m41)).toBe(0);
	const slide = await chips.evaluate(async element => {
		const control = element.querySelector('.pwa-schedule-control');
		element.querySelector('[aria-pressed="false"]').click();
		const positions = [], start = performance.now();
		while (performance.now() - start < 260) {
			await new Promise(requestAnimationFrame);
			positions.push(new DOMMatrixReadOnly(getComputedStyle(control, '::after').transform).m41);
		}
		const style = getComputedStyle(control, '::after');
		const borders = style.boxSizing === 'border-box' ? 0 : parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
			+ parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
		return { positions, destination: parseFloat(style.width) + borders };
	});
	assert.ok(slide.positions.some(x => x > 0 && x < slide.destination), 'The shared selection must slide between segments');
	await expect.poll(() => control.evaluate(element => {
		const style = getComputedStyle(element, '::after');
		const borders = style.boxSizing === 'border-box' ? 0 : parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
			+ parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
		return Math.abs(new DOMMatrixReadOnly(style.transform).m41 - parseFloat(style.width) - borders);
	}), { message: 'The selection must settle under Upcoming' }).toBeLessThan(1);
	await page.emulateMedia({ contrast: 'no-preference' });
	await chip('Upcoming').focus();
	await page.keyboard.press('Space');
	await expect(chip('Upcoming')).toBeFocused();
	await expect(row('tomorrow')).toBeVisible();
	assert.equal(await upcomingButton.evaluate(element => element.isConnected), true, 'Switching lists must retain the chip controls');
}

async function checkResponsiveLayouts({ page, engine, live, chips, chip, control, open }) {
	await open();
	for (const theme of ['dark', 'light']) for (const width of [320, 390, 1024]) {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.setViewportSize({ width, height: 844 });
		for (const name of ['Today', 'Upcoming']) {
			await chip(name).tap();
			await expect(chip(name)).toHaveAttribute('aria-pressed', 'true');
			await expect(live.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
			await expect(chip(name)).toHaveCSS('transition-duration', '0s');
			assert.equal(await control.evaluate(element => getComputedStyle(element, '::after').transitionDuration), '0s');
			const bounds = await chips.getByRole('button').evaluateAll(buttons => buttons.map(button => {
				const rect = button.getBoundingClientRect(); return { height: rect.height, right: rect.right, left: rect.left };
			}));
			assert.ok(bounds.every(box => box.height >= 44 && box.left >= 0 && box.right <= width));
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
			await page.screenshot({ path: `test-results/schedule/${engine.name()}-${theme}-${width}-${name.toLowerCase()}.png` });
		}
	}
}

async function checkScrolledReversals({ page, live, chip, open }) {
	await open('today');
	await chip('Today').tap();
	await expect(live.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
	await live.locator('.reminders-view-scroll').evaluate(element => { element.scrollTop = 2000; });
	await expect.poll(() => live.locator('.reminders-view-scroll').evaluate(element => element.scrollTop)).toBe(2000);
	await checkRapidSwitches(page);
}

async function checkEmptyStates({ page, live, chip, open }) {
	await open();
	await expect(live.getByRole('heading', { name: 'No upcoming reminders', exact: true })).toBeVisible();
	await chip('Today').tap();
	await expect(live.getByRole('heading', { name: 'Nothing due today', exact: true })).toBeVisible();
	await expect(live.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
	await checkScheduleFade(page, 'Upcoming');
}

for (const engine of [chromium, webkit]) {
	for (const reducedMotion of ['no-preference', 'reduce']) {
		scheduleScenario(engine, `cold and cached startup, ${reducedMotion}`, fixture => checkTodayStartup(fixture, reducedMotion), { reducedMotion });
		scheduleScenario(engine, `natural schedule reversals, ${reducedMotion}`, async ({ page, open }) => {
			await open();
			await checkRapidSwitches(page);
		}, { reducedMotion });
		scheduleScenario(engine, `schedule fades, ${reducedMotion}`, async ({ page, open }) => {
			await open();
			await checkScheduleFade(page, 'Today');
			await checkScheduleFade(page, 'Upcoming');
			if (reducedMotion !== 'reduce') await checkScheduleFade(page, 'Today', 'Upcoming');
		}, { reducedMotion });
	}
	for (const initialTab of ['today', 'upcoming']) {
		scheduleScenario(engine, `${initialTab} launch shell geometry`, fixture => checkLaunchGeometry({ ...fixture, initialTab }));
	}
	scheduleScenario(engine, 'filters and dock navigation', checkFiltersAndNavigation);
	scheduleScenario(engine, 'transition cleanup and immediate reopening', async ({ page, chip, open }) => {
		// Prime the visited tab explicitly before testing batched cleanup and reopening.
		await open('today');
		await chip('Upcoming').tap();
		await expect(page.locator('.pwa-tab-panel[data-leaving]')).toHaveCount(0);
		await checkCleanupReversal(page);
	});
	scheduleScenario(engine, 'high-contrast selection and keyboard focus', checkContrastAndKeyboard);
	scheduleScenario(engine, 'rapid dock reversals', async ({ page, open }) => {
		await open('today');
		await checkRapidSwitches(page, true);
	});
	scheduleScenario(engine, 'responsive themes and accessible touch targets', checkResponsiveLayouts);
	scheduleScenario(engine, 'scrolled schedule reversals preserve card geometry', checkScrolledReversals, {
		list: Array.from({ length: 100 }, (_, index) => ({ ...reminders[0], id: `scroll-${index}`, description: index % 2 ? reminders[0].description : '' })),
	});
	scheduleScenario(engine, 'empty states preserve schedule fades', checkEmptyStates, { list: [] });
}
