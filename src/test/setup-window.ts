import { expect } from 'vitest';

// In a browser `window` is the global object, and PWA code reads `window.fetch` and
// `window.localStorage`. Its unit tests run in Node and stub those as plain globals, so alias
// `window` for them. Other suites keep Node's missing `window`, which React libraries check.
if (expect.getState().testPath?.includes('/src/pwa/')) {
	(globalThis as { window?: unknown }).window ??= globalThis;
}
