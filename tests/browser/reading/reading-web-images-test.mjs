import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

// The real sanitizer needs a browser DOM. Web images either load from their website or, with
// `loadRemote`, wait for the host, which may show an offline copy.
const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
  import { renderReadingContent, READING_IMAGE_PATH_ATTRIBUTE } from './src/reading/ui/reading-content';
  window.images = options => Array.from(renderReadingContent('![Saved](attachments/1.png)\\n\\n![Web](https://cdn.example/2.png)\\n',
    'https://example.invalid/article', undefined, { notePath: 'Reading/Article.md', ...options }).querySelectorAll('img'),
    image => ({ path: image.getAttribute(READING_IMAGE_PATH_ATTRIBUTE), src: image.getAttribute('src'), referrer: image.getAttribute('referrerpolicy') }));
` }, bundle: true, write: false, format: 'iife', target: 'es2022', alias: { '@': './src' }, define: { __CRATE_SELF_HOSTED__: 'false' } });

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/*', route => route.request().url() === 'https://reader.test/'
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }) : route.abort());
  await page.goto('https://reader.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const saved = { path: 'Reading/attachments/1.png', src: null, referrer: null };
  assert.deepEqual(await page.evaluate(() => window.images({ remote: true })), [saved, { path: null, src: 'https://cdn.example/2.png', referrer: 'no-referrer' }]);
  assert.deepEqual(await page.evaluate(() => window.images({ remote: true, loadRemote: true })), [saved, { path: 'https://cdn.example/2.png', src: null, referrer: 'no-referrer' }]);
  // Without Load from the website, web images never show, whoever loads them.
  assert.deepEqual(await page.evaluate(() => window.images({ remote: false, loadRemote: true })), [saved]);
} finally { await browser.close(); }
console.log('Reading web images render through the host only with loadRemote.');
