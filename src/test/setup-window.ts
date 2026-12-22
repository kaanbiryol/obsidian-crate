import { expect } from 'vitest';

// In a browser `window` and `self` are the global object, and PWA code reads `window.fetch`,
// `window.localStorage` and, where the service worker shares it, `self.setTimeout`. Its unit
// tests run in Node and stub those as plain globals, so alias both names for them. Other
// suites keep Node's missing `window`, which React libraries check.
if (expect.getState().testPath?.includes('/src/pwa/')) {
	const scope = globalThis as { window?: unknown; self?: unknown };
	scope.window ??= globalThis;
	scope.self ??= globalThis;
}
