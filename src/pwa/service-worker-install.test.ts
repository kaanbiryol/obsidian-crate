import { expect, it, vi } from 'vitest';
import { Script } from 'node:vm';
import { build } from 'esbuild';

// The worker runtime uses service worker types, so it is compiled like the push test.
const runtime = await build({
	entryPoints: [new URL('./service-worker/runtime.ts', import.meta.url).pathname],
	bundle: true, write: false, format: 'iife', globalName: 'crateServiceWorker', platform: 'browser', target: 'es2022',
});

const chunks = Array.from({ length: 74 }, (_, index) => `/notifications/assets/chunk-${index.toString(36).padStart(8, 'A')}.js`);

/** Runs one install against in-memory caches holding `previous` from an earlier version. */
async function install(chunkUrls: string[], previous: string[], failing?: string, scriptVersion = 'v2', servedVersion = (_url: string) => 'v2') {
	const stores = new Map<string, Map<string, Response>>([['crate-reminders-shell-v1', new Map(previous.map(url => [url, new Response(url)]))]]);
	let inFlight = 0, peak = 0;
	const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
		inFlight += 1; peak = Math.max(peak, inFlight);
		await new Promise(resolve => setTimeout(resolve, 1));
		inFlight -= 1;
		return new Response(url, { status: url === failing ? 503 : 200, headers: { 'X-Crate-Asset-Version': servedVersion(url) } });
	});
	const caches = {
		open: async (name: string) => {
			const store = stores.get(name) ?? new Map<string, Response>();
			stores.set(name, store);
			return { put: async (url: string, response: Response) => { store.set(url, response); } };
		},
		match: async (url: string) => [...stores.values()].find(store => store.has(url))?.get(url),
	};
	const handlers = new Map<string, (event: unknown) => void>();
	new Script(`${runtime.outputFiles[0]!.text}\ncrateServiceWorker.initialize(self, config);`).runInNewContext({
		self: { addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
			location: { href: `https://crate.example/notifications/sw.js?v=${scriptVersion}` } },
		config: { version: 'v2', chunkUrls }, fetch, caches, Response, URL, setTimeout, TextEncoder, TextDecoder,
	});
	let work!: Promise<unknown>;
	handlers.get('install')!({ waitUntil: (promise: Promise<unknown>) => { work = promise; } });
	const result = await work.then(() => 'installed', (error: Error) => error.message);
	return { result, fetched: fetch.mock.calls.map(([url]) => url), init: new Map(fetch.mock.calls.map(([url, options]) => [url, options] as const)), peak, cached: stores.get('crate-reminders-shell-v2')! };
}

it('reuses unchanged hashed chunks from an earlier version and downloads the rest in parallel', async () => {
	const changed = ['/notifications/assets/chunk-NEW00001.js', '/notifications/assets/chunk-NEW00002.js'];
	const { result, fetched, peak, cached } = await install([...chunks.slice(2), ...changed], chunks);
	expect(result).toBe('installed');
	// Before: all 82 files, one at a time. Versioned files always come from the network.
	expect(fetched).toHaveLength(10);
	expect(fetched.filter(url => url.includes('chunk-'))).toEqual(changed);
	expect(peak).toBe(4);
	expect(cached.size).toBe(82);
});

it('still fails the install when any asset is unavailable', async () => {
	const { result } = await install(chunks, [], chunks[10]);
	expect(result).toBe(`Offline asset unavailable: ${chunks[10]}`);
});

it('bypasses the HTTP cache only for the unversioned shell', async () => {
	// The page already loaded immutable hashed and versioned assets before registering.
	const { init } = await install(chunks.slice(0, 2), []);
	expect(init.get('/notifications')).toEqual({ cache: 'reload' });
	expect([...init].filter(([url, options]) => url !== '/notifications' && options !== undefined)).toEqual([]);
	expect(init.size).toBe(10);
});

it('refuses to install a version its registration did not request', async () => {
	const { result, fetched, cached } = await install(chunks, [], undefined, 'v1');
	expect(result).toBe('This app version was not requested by the update flow.');
	expect(fetched).toEqual([]);
	expect(cached).toBeUndefined();
});

it('refuses assets that a server still on the previous version answered', async () => {
	// While a deploy propagates, caching them reopens the old app after the update.
	for (const stale of ['/notifications', '/notifications/app.js?v=v2', '/notifications/manifest.json?v=v2']) {
		const { result, cached } = await install(chunks.slice(0, 2), [], undefined, 'v2', url => url === stale ? 'v1' : 'v2');
		expect(result).toBe(`Offline asset is from another app version: ${stale}`);
		expect(cached.has(stale)).toBe(false);
	}
});

it('accepts a content-hashed chunk from either version', async () => {
	const { result } = await install(chunks.slice(0, 2), [], undefined, 'v2', url => url === chunks[0] ? 'v1' : 'v2');
	expect(result).toBe('installed');
});
