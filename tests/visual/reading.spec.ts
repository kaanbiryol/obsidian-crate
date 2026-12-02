import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
	// Keep the visual gallery deterministic and avoid contacting fixture domains.
	await page.route(/^https:\/\/[^/]+\/favicon\.ico(?:\?.*)?$/, route => route.abort());
});

for (const host of ['plugin', 'pwa']) for (const theme of ['light', 'dark']) for (const width of [390, 1280]) {
	test(`reading ${host} ${theme} ${width}`, async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-09-21T12:00:00Z'));
		await page.setViewportSize({ width, height: 900 });
		await page.goto(`/?host=${host}&scene=reading&theme=${theme}`);
		const surface = page.getByTestId('visual-surface');
		await expect(page.getByRole('searchbox', { name: 'Search reading' })).toBeVisible();
		// Match the shared UI tolerance for subpixel font rasterization across macOS hosts.
		await expect(surface).toHaveScreenshot(`reading-${host}-${theme}-${width}.png`, { animations: 'disabled', maxDiffPixelRatio: 0.001 });
		expect(await surface.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
		await page.getByRole('button', { name: /The pleasure of reading slowly/ }).click();
		const article = page.locator('article.crate-reading-reader');
		await expect(article.getByRole('heading', { name: 'The pleasure of reading slowly' })).toBeVisible();
		if (host === 'plugin') {
			await expect(page.locator('.crate-reading__library')).toBeHidden();
			await expect(page.locator('.crate-reading__sidebar')).toBeHidden();
		}
		await expect(surface).toHaveScreenshot(`reading-reader-${host}-${theme}-${width}.png`, { animations: 'disabled', maxDiffPixelRatio: 0.001 });
		await expect(article.getByRole('group', { name: 'Article view' })).toHaveCount(0);
		const highlights = article.getByRole('button', { name: 'Highlights (0)', exact: true });
		await expect(highlights).toBeInViewport();
		await highlights.click();
		const highlightsDialog = page.getByRole('dialog', { name: 'Highlights', exact: true });
		await expect(highlightsDialog.getByText('Select a passage in the article to save your first highlight.')).toBeVisible();
		await highlightsDialog.getByRole('button', { name: 'Close highlights', exact: true }).click();
		await expect(highlightsDialog).toHaveCount(0);
		await article.getByRole('button', { name: 'Favorite article', exact: true }).click();
		await article.getByRole('button', { name: 'More article actions', exact: true }).click(); await article.getByRole('menuitem', { name: 'Archive', exact: true }).click();
		await article.getByRole('button', { name: 'Edit article tags' }).click();
		await page.getByRole('textbox', { name: 'Tags' }).fill('essays saved');
		await page.getByRole('button', { name: 'Save tags', exact: true }).click();
		await expect(article.getByText('#saved', { exact: true })).toBeVisible();
		await article.getByRole('button', { name: 'Back to reading' }).click();
		await page.getByRole('button', { name: 'Archive', exact: true }).click();
		await expect(page.getByText('1 saved link', { exact: true })).toBeVisible();
		await page.getByRole('searchbox', { name: 'Search reading' }).fill('essays');
		await page.getByRole('button', { name: /The pleasure of reading slowly/ }).click();
		await article.getByRole('button', { name: 'Back to reading' }).click();
		await expect(page.getByRole('button', { name: 'Archive', exact: true })).toHaveAttribute('aria-current', 'page');
		await expect(page.getByRole('searchbox', { name: 'Search reading' })).toHaveValue('essays');
	});
}

test('reading keeps the selected tab indicator in place when a reader returns immediately', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/?host=pwa&scene=reading&theme=dark&reading-back=1');
	const article = page.getByRole('button', { name: /A field guide to finding your next favorite place/ });
	const returnFromReader = async (tab: string) => {
		const frames = await page.evaluate(async () => {
			const workspace = document.querySelector<HTMLElement>('.crate-reading-workspace')!;
			const nav = workspace.querySelector<HTMLElement>('.crate-reading__mobile-nav')!;
			const sample = () => {
				const active = nav.querySelector<HTMLElement>('.pwa-dock__tab.is-active')!;
				const slider = nav.querySelector<HTMLElement>('.pwa-dock__indicator')!;
				const buttonRect = active.getBoundingClientRect(), sliderRect = slider.getBoundingClientRect();
				return { tab: active.dataset.tab, offset: Math.round(sliderRect.left + sliderRect.width / 2 - buttonRect.left - buttonRect.width / 2) };
			};
			const frames = [sample()];
			workspace.querySelector<HTMLButtonElement>('[aria-label="Back to reading"]')!.click();
			for (let frame = 0; frame < 20; frame++) {
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
				frames.push(sample());
			}
			return frames;
		});
		expect(frames.every(frame => frame.tab === tab && Math.abs(frame.offset) < 5), JSON.stringify(frames)).toBe(true);
		await expect(page.locator('.crate-reading-workspace')).toHaveAttribute('data-reader-open', 'false');
	};
	// Let the dock finish its own tap motion so only the reader return is measured.
	const selectTab = async (name: string) => {
		await page.getByRole('button', { name, exact: true }).click();
		await expect.poll(() => page.locator('.pwa-dock__indicator').evaluate(slider => {
			const active = slider.closest('.pwa-dock')!.querySelector('.pwa-dock__tab.is-active')!.getBoundingClientRect(), rect = slider.getBoundingClientRect();
			return Math.round(rect.left + rect.width / 2 - active.left - active.width / 2);
		})).toBe(0);
	};
	await selectTab('Favorites');
	await article.click();
	await returnFromReader('favorites');
	await article.click();
	await page.getByRole('button', { name: 'More article actions', exact: true }).click(); await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
	await returnFromReader('favorites');
	await selectTab('Archive');
	await article.click();
	await returnFromReader('archived');
});

for (const host of ['plugin', 'pwa']) test(`reader appearance, capture, keyboard and safe content in ${host}`, async ({ page }) => {
	const remote: string[] = [];
	page.on('request', request => { if (new URL(request.url()).hostname === 'tracking.invalid') remote.push(request.url()); });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/?host=${host}&scene=reading&theme=light`);
	await page.getByRole('button', { name: /The pleasure of reading slowly/ }).click();
	const body = page.locator('.crate-reading-reader__body');
	await expect(body.locator('img,script,iframe,svg,form,input,video,audio,style')).toHaveCount(0);
	await expect(body.locator('[onerror],[onload],[autofocus]')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'relative link' })).toHaveAttribute('href', 'https://example.com/more');
	await expect(body.locator('a[href^="javascript:"],a[href*="password"]')).toHaveCount(0);
	expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__readingAttack)).toBeUndefined();
	expect(remote).toEqual([]);
	await page.getByRole('button', { name: 'More article actions', exact: true }).click(); await page.getByRole('menuitem', { name: 'Reading appearance', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Reading appearance' });
	await expect.poll(async () => { const bounds = await sheet.boundingBox(); return bounds && Math.round(bounds.y + bounds.height); }).toBe(844);
	await expect(page.getByTestId('visual-surface')).toHaveScreenshot(`reading-appearance-${host}.png`, { animations: 'disabled', maxDiffPixelRatio: 0.001 });
	await page.getByRole('button', { name: 'Literary Serif' }).click();
	await page.getByRole('button', { name: 'Increase text size' }).click();
	await expect(page.getByRole('status', { name: 'Text size' })).toHaveText('20');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(body).toHaveCSS('font-size', '20px');
	await expect(body).toHaveCSS('font-family', /Georgia/);
	await page.getByRole('button', { name: 'Back to reading' }).click();
	await expect(page.getByRole('button', { name: /The pleasure of reading slowly/ })).toBeFocused();
	await page.getByRole('button', { name: 'Save a link', exact: true }).focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('dialog', { name: 'Save a link' })).toBeVisible();
	await page.getByLabel('Link', { exact: true }).fill('https://example.com/later');
	await page.getByRole('button', { name: host === 'plugin' ? 'Close save a link' : 'Cancel', exact: true }).click();
	await page.getByRole('button', { name: 'Save a link', exact: true }).click();
	await expect(page.getByLabel('Link', { exact: true })).toHaveValue('https://example.com/later');
	await page.getByLabel('Link', { exact: true }).focus();
	// Obsidian mobile reports the keyboard through --keyboard-height; the PWA measures the visual viewport.
	if (host === 'plugin') await page.addStyleTag({ content: ':root { --keyboard-height: 360px; }' });
	await page.evaluate(() => { Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 484 }); window.visualViewport!.dispatchEvent(new Event('resize')); });
	await expect.poll(async () => page.getByRole('dialog', { name: 'Save a link' }).evaluate((element, host) => {
		const surface = host === 'pwa' ? element.querySelector<HTMLElement>('.pwa-reading-sheet')! : element;
		const bounds = surface.getBoundingClientRect();
		let active = document.activeElement;
		while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
		return { bottom: Math.round(bounds.bottom), inset: host === 'pwa' ? getComputedStyle(surface.parentElement!).paddingBottom : element.closest<HTMLElement>('.base-modal-container')?.style.bottom, active: active?.tagName };
	// A PWA card sheet floats 8px above the keyboard.
	}, host)).toEqual({ bottom: host === 'pwa' ? 476 : 484, inset: '360px', active: 'INPUT' });
});

test('a server library loads its next page as the list nears its end', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/?host=pwa&scene=reading&theme=light&many=1&paged=1');
	const rows = page.locator('.crate-reading__open'), list = page.locator('.crate-reading__list-scroll');
	await expect(page.locator('html')).toHaveAttribute('data-reading-page-loads', '1');
	const firstPage = await list.evaluate(element => element.scrollHeight);
	await list.evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight - 2000; });
	await page.waitForTimeout(100);
	await expect(page.locator('html')).toHaveAttribute('data-reading-page-loads', '1');
	await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
	await expect(page.locator('html')).toHaveAttribute('data-reading-page-loads', '2');
	await expect.poll(() => list.evaluate(element => element.scrollHeight)).toBeGreaterThan(firstPage);
	// Only rows near the screen are drawn, however many pages have loaded.
	expect(await rows.count()).toBeLessThan(50);
	await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
});

test('a narrow Obsidian pane uses phone navigation and preserves a long list position', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto('/?host=plugin&scene=reading&theme=dark&many=1');
	await page.locator('.crate-reading-workspace').evaluate(element => { element.classList.add('reading-narrow-test'); });
	const list = page.locator('.crate-reading__list-scroll');
	await expect(page.locator('.crate-reading__open').first()).toBeVisible();
	const firstPage = await list.evaluate(element => element.scrollHeight);
	await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
	// The next page of rows extends the list.
	await expect.poll(() => list.evaluate(element => element.scrollHeight)).toBeGreaterThan(firstPage);
	const id = await page.locator('.crate-reading__open').last().getAttribute('data-reading-id');
	const target = page.locator(`.crate-reading__open[data-reading-id="${id}"]`);
	await target.scrollIntoViewIfNeeded();
	const position = await list.evaluate(element => element.scrollTop);
	await target.click();
	await expect(page.locator('.crate-reading__library')).toBeHidden();
	await expect(page.locator('.crate-reading-reader')).toBeVisible();
	await page.getByRole('button', { name: 'Back to reading' }).click();
	await expect(target).toBeFocused();
	expect(await list.evaluate(element => element.scrollTop)).toBe(position);
});
