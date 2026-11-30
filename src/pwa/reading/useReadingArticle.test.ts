import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ReadingItem } from '@/reading/core/model';
import { renderHook } from '../../test/react-hooks';
import { loadReadingArticle, takeCommittedReadingArticle } from './api';
import { sha256Hex } from '@/platform/sha256';
import { cacheReadingArticle, offlineReadingImagePaths, readReadingArticle, removeReadingArticle, type ReadingCache } from './storage/storage';
import { READING_SESSION_KEY, type ReadingSession } from './session/session';
import { AUTH_TOKEN_KEY } from '../config';
import { useReadingArticle } from './useReadingArticle';

vi.mock('./session/encryption-session', () => ({ prepareReadingEncryption: vi.fn(async () => null), readingEncryptionKeys: () => null, readingNoteFolder: ({ folderPath }: { folderPath: string }) => folderPath, readingEncryptionHeaders: () => ({}) }));
vi.mock('./storage/storage', async importOriginal => ({
	...await importOriginal<typeof import('./storage/storage')>(),
	readReadingArticle: vi.fn(), cacheReadingArticle: vi.fn(async () => true), removeReadingArticle: vi.fn(async () => {}), offlineReadingImagePaths: vi.fn(async () => new Set<string>()),
}));
vi.mock('./api', async importOriginal => ({ ...await importOriginal<typeof import('./api')>(), takeCommittedReadingArticle: vi.fn() }));
vi.mock('./storage/article-history', () => ({
	openReadingArticleHistory: async (id: string) => {
		location.href = `https://example.test/notifications?section=reading&item=${id}`;
		return 'article-stack';
	},
	hasReadingArticleHistory: () => true,
	dismissReadingArticleHistory: vi.fn(),
}));

const session: ReadingSession = { id: 'session', token: 'token', generation: 'one', folderPath: 'Reading', expiresAt: 1 };
const item: ReadingItem = { crate_reading_version: 1, crate_reading_id: '12345678-1234-4123-8123-123456789abc',
	title: 'Saved article', path: 'Reading/article.md', source_url: 'https://example.test/article',
	saved_at: '2026-10-01T12:00:00Z', reading_status: 'inbox', favorite: false, tags: [], extraction_status: 'ready' };
const saved = { item, markdown: 'Verified saved article.', usedAt: 1 };
const network = vi.fn<typeof fetch>();
const reportSessionError = vi.fn();
const malformed = [
	{ reason: 'non-text Markdown', value: { item, markdown: { text: 'Unreadable' } } },
	{ reason: 'a different article ID', value: { item: { ...item, crate_reading_id: '87654321-1234-4123-8123-123456789abc' }, markdown: 'Wrong article.' } },
	{ reason: 'a path outside the folder', value: { item: { ...item, path: 'Other/article.md' }, markdown: 'Wrong folder.' } },
];

beforeEach(() => {
	vi.clearAllMocks(); network.mockReset();
	vi.mocked(readReadingArticle).mockReset().mockResolvedValue(saved);
	vi.stubGlobal('localStorage', { getItem: (key: string) => key === READING_SESSION_KEY ? JSON.stringify(session) : key === AUTH_TOKEN_KEY ? session.token : null });
	vi.stubGlobal('location', { href: 'https://example.test/notifications?section=reading' });
	vi.stubGlobal('navigator', { onLine: true });
	vi.stubGlobal('fetch', network);
	vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

function harness(remoteImages = false) {
	let cache: ReadingCache = { items: [item], issues: [], savedAt: 1 };
	const hook = renderHook(() => useReadingArticle({ session, cache, pending: [], isCurrentSession: () => true,
		reportSessionError, run: async action => action(), remoteImages }));
	return { hook, update: (next: ReadingItem) => { cache = { ...cache, items: [next] }; hook.rerender(); },
		replace: (items: ReadingItem[]) => { cache = { ...cache, items }; hook.rerender(); } };
}

it('loads a validated live article without changing its content', async () => {
	const article = { item, markdown: 'A complete online article.' };
	network.mockResolvedValue(Response.json(article));
	await expect(loadReadingArticle(session, item.crate_reading_id)).resolves.toEqual(article);
	expect(network.mock.calls[0]?.[0]).toBe(`/reading/item?id=${item.crate_reading_id}`);
});

it.each(malformed)('keeps the saved reader and offline copy when opening receives $reason', async ({ value }) => {
	network.mockResolvedValue(Response.json(value));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	expect(hook.current.reader).toMatchObject({ item, markdown: saved.markdown, availableOffline: true });
	expect(cacheReadingArticle).not.toHaveBeenCalled();
	expect(reportSessionError).toHaveBeenLastCalledWith(session, 'Showing saved copy. Reading article response is unreadable.');
});

it.each(malformed)('keeps confirmed text and cache when a background refresh receives $reason', async ({ value }) => {
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, update } = harness();
	await act(async () => { await hook.current.open(item); });
	expect(hook.current.reader?.markdown).toBe('Confirmed online text.');
	expect(cacheReadingArticle).toHaveBeenCalledOnce();
	vi.mocked(cacheReadingArticle).mockClear();
	network.mockResolvedValueOnce(Response.json(value));
	await act(async () => { update({ ...item, extraction_status: 'pending' }); });
	expect(network).toHaveBeenCalledTimes(2);
	expect(hook.current.reader?.markdown).toBe('Confirmed online text.');
	expect(cacheReadingArticle).not.toHaveBeenCalled();
	expect(reportSessionError).toHaveBeenLastCalledWith(session, 'Reading article response is unreadable.');
});

it('shows a load error without publishing invalid Markdown when no saved copy exists', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValue(Response.json(malformed[0]!.value));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	expect(hook.current.reader).toMatchObject({ item, markdown: null, availableOffline: false, error: 'Reading article response is unreadable.' });
	expect(cacheReadingArticle).not.toHaveBeenCalled();
});

it('downloads an article with a stale offline copy once', async () => {
	// The offline copy predates the extraction the library now reports.
	vi.mocked(readReadingArticle).mockResolvedValue({ ...saved, item: { ...item, extraction_status: 'pending' } });
	let respond!: (response: Response) => void;
	network.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
	const { hook } = harness();
	let opened!: Promise<void>;
	await act(async () => { opened = hook.current.open(item); });
	expect(hook.current.reader).toMatchObject({ markdown: saved.markdown, availableOffline: true });
	// Before: the stale copy's highlights also started a background refresh, a second download.
	expect(network).toHaveBeenCalledOnce();
	await act(async () => { respond(Response.json({ item, markdown: 'Current online text.' })); await opened; });
	expect(hook.current.reader).toMatchObject({ markdown: 'Current online text.' });
	expect(network).toHaveBeenCalledOnce();
});

it('keeps a saved copy the server reports unchanged, without downloading its body', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue({ ...saved, etag: '"current"' });
	network.mockResolvedValue(new Response(null, { status: 304, headers: { ETag: '"current"' } }));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	expect(new Headers(network.mock.calls[0]![1]!.headers).get('If-None-Match')).toBe('"current"');
	expect(hook.current.reader).toMatchObject({ item, markdown: saved.markdown, availableOffline: true });
	// An unchanged copy is not written again.
	expect(cacheReadingArticle).not.toHaveBeenCalled();
	expect(reportSessionError).toHaveBeenLastCalledWith(session, null);
});

it('keeps an opened article only in memory until it is saved for offline, with its ETag', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValue(Response.json({ item, markdown: 'Online text.' }, { headers: { ETag: '"revision"' } }));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	expect(new Headers(network.mock.calls[0]![1]!.headers).has('If-None-Match')).toBe(false);
	// Before: every opened article was stored on the device.
	expect(cacheReadingArticle).not.toHaveBeenCalled();
	expect(hook.current.reader).toMatchObject({ markdown: 'Online text.', availableOffline: false });
	vi.mocked(cacheReadingArticle).mockResolvedValue(true);
	await act(async () => { await hook.current.setOffline(true); });
	expect(cacheReadingArticle).toHaveBeenCalledWith(session, item, 'Online text.', { etag: '"revision"', images: { save: new Map(), keep: new Set() } });
	expect(hook.current.reader).toMatchObject({ availableOffline: true });
	await act(async () => { await hook.current.setOffline(false); });
	expect(removeReadingArticle).toHaveBeenCalledWith(session, item.crate_reading_id);
	expect(hook.current.reader).toMatchObject({ availableOffline: false });
});

it('saves the vault images an offline copy shows, downloading only those not stored yet', async () => {
	const folder = `Reading/attachments/${item.crate_reading_id}`;
	const markdown = `Text\n\n![One](attachments/${item.crate_reading_id}/1.png)\n\n![Two](attachments/${item.crate_reading_id}/2.png)\n\n![Web](https://cdn.example/3.png)\n`;
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	vi.mocked(offlineReadingImagePaths).mockResolvedValue(new Set([`${folder}/2.png`]));
	network.mockImplementation(async input => (input as string).startsWith('/reading/file')
		? new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]))
		: Response.json({ item, markdown }));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	await act(async () => { await hook.current.setOffline(true); });
	expect(network.mock.calls.map(call => call[0] as string).filter(url => url.startsWith('/reading/file'))).toEqual([`/reading/file?${new URLSearchParams({ path: `${folder}/1.png` })}`]);
	expect(cacheReadingArticle).toHaveBeenCalledWith(session, item, markdown, { images: {
		save: new Map([[`${folder}/1.png`, { type: 'image/png', data: 'iVBORwE=' }]]), keep: new Set([`${folder}/1.png`, `${folder}/2.png`]) } });
});

it('saves web images through the server when they show, and counts the ones it could not save', async () => {
	const markdown = 'Text\n\n![One](https://cdn.example/1.png)\n\n![Two](https://cdn.example/2.png)\n\n![Again](https://cdn.example/1.png)\n';
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockImplementation(async input => {
		const url = input as string;
		if (!url.startsWith('/reading/remote-image')) return Response.json({ item, markdown });
		return new URL(url, 'https://example.test').searchParams.get('url') === 'https://cdn.example/1.png'
			? new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]), { headers: { 'Content-Type': 'image/png' } })
			: Response.json({ error: 'Image is unavailable.' }, { status: 502 });
	});
	// The stored copy holds what the save wrote.
	vi.mocked(offlineReadingImagePaths).mockImplementation(async () => new Set(vi.mocked(cacheReadingArticle).mock.calls.at(-1)?.[3]?.images?.save.keys() ?? []));
	const { hook } = harness(true);
	await act(async () => { await hook.current.open(item); });
	let saving: Promise<void>;
	act(() => { saving = hook.current.setOffline(true); });
	expect(hook.current.reader).toMatchObject({ savingOffline: true });
	await act(async () => { await saving; });
	expect(network.mock.calls.map(call => call[0] as string).filter(url => url.startsWith('/reading/remote-image'))).toEqual([
		`/reading/remote-image?${new URLSearchParams({ url: 'https://cdn.example/1.png' })}`, `/reading/remote-image?${new URLSearchParams({ url: 'https://cdn.example/2.png' })}`]);
	expect(cacheReadingArticle).toHaveBeenCalledWith(session, item, markdown, { images: {
		save: new Map([['https://cdn.example/1.png', { type: 'image/png', data: 'iVBORwE=' }]]), keep: new Set(['https://cdn.example/1.png', 'https://cdn.example/2.png']) } });
	await vi.waitFor(() => expect(hook.current.reader).toMatchObject({ availableOffline: true, savingOffline: false, offlineMissing: 1 }));
});

it('counts the images a reopened offline copy lacks', async () => {
	const markdown = 'Text\n\n![One](https://cdn.example/1.png)\n\n![Two](https://cdn.example/2.png)\n';
	vi.mocked(readReadingArticle).mockResolvedValue({ item, markdown, usedAt: 1 });
	vi.mocked(offlineReadingImagePaths).mockResolvedValue(new Set(['https://cdn.example/1.png']));
	vi.stubGlobal('navigator', { onLine: false });
	const { hook } = harness(true);
	await act(async () => { await hook.current.open(item); });
	await vi.waitFor(() => expect(hook.current.reader).toMatchObject({ availableOffline: true, offlineMissing: 1 }));
});

it('stops saving web images once their total passes the offline limit', async () => {
	const big = new Uint8Array(21 * 1024 * 1024); big.set([0x89, 0x50, 0x4e, 0x47]);
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockImplementation(async input => (input as string).startsWith('/reading/remote-image')
		? new Response(big.slice(), { headers: { 'Content-Type': 'image/png' } })
		: Response.json({ item, markdown: 'Text\n\n![One](https://cdn.example/1.png)\n\n![Two](https://cdn.example/2.png)\n' }));
	const { hook } = harness(true);
	await act(async () => { await hook.current.open(item); });
	await act(async () => { await hook.current.setOffline(true); });
	// Each fits on its own, but only one fits in the 40 MiB total.
	expect(vi.mocked(cacheReadingArticle).mock.calls.at(-1)?.[3]?.images?.save.size).toBe(1);
});

it('leaves web images out of an offline copy when they do not show', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValue(Response.json({ item, markdown: 'Text\n\n![Web](https://cdn.example/1.png)\n' }));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	await act(async () => { await hook.current.setOffline(true); });
	expect(network.mock.calls.some(call => (call[0] as string).startsWith('/reading/remote-image'))).toBe(false);
});

it('reports a device out of storage instead of removing another saved copy', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValue(Response.json({ item, markdown: 'Online text.' }));
	const { hook } = harness();
	await act(async () => { await hook.current.open(item); });
	vi.mocked(cacheReadingArticle).mockRejectedValueOnce(new DOMException('Quota exceeded', 'QuotaExceededError'));
	await expect(hook.current.setOffline(true)).rejects.toThrow('out of storage');
	expect(hook.current.reader).toMatchObject({ availableOffline: false });
});

it('shows a saved copy already moved to an edited item instead of downloading it again', async () => {
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, update } = harness();
	await act(async () => { await hook.current.open(item); });
	const highlighted = { ...item, highlights: [{ start: 0, end: 9, text: 'Confirmed' }] };
	// A saved highlight refreshed the offline copy before the library reported it.
	vi.mocked(readReadingArticle).mockResolvedValue({ item: highlighted, markdown: 'Confirmed online text.', usedAt: 1, etag: '"new"' });
	await act(async () => { update(highlighted); });
	expect(network).toHaveBeenCalledOnce();
	expect(hook.current.reader).toMatchObject({ item: highlighted, markdown: 'Confirmed online text.', availableOffline: true });
});

it('shows the body its own highlight committed instead of downloading the article again', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, update } = harness();
	await act(async () => { await hook.current.open(item); });
	const highlighted = { ...item, highlights: [{ start: 0, end: 9, text: 'Confirmed' }] };
	const markdown = '==Confirmed== online text.';
	vi.mocked(takeCommittedReadingArticle).mockReturnValueOnce({ item: highlighted, etag: '"new"', markdownHash: await sha256Hex(markdown), markdown });
	await act(async () => { update(highlighted); });
	expect(network).toHaveBeenCalledOnce();
	expect(hook.current.reader).toMatchObject({ item: highlighted, markdown, etag: '"new"', availableOffline: false });
});

it('keeps the shown body when its own update left the body unchanged', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, update } = harness();
	await act(async () => { await hook.current.open(item); });
	const highlighted = { ...item, highlights: [{ start: 0, end: 0, text: 'Photo', image: 'photo.png' }] };
	vi.mocked(takeCommittedReadingArticle).mockReturnValueOnce({ item: highlighted, etag: '"new"', markdownHash: await sha256Hex('Confirmed online text.') });
	await act(async () => { update(highlighted); });
	// Hashing the shown body takes longer than one render.
	await vi.waitFor(() => expect(hook.current.reader).toMatchObject({ item: highlighted, markdown: 'Confirmed online text.', etag: '"new"' }));
	expect(network).toHaveBeenCalledOnce();
});

it('downloads the article when the committed body does not match what the reader shows', async () => {
	vi.mocked(readReadingArticle).mockResolvedValue(undefined);
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, update } = harness();
	await act(async () => { await hook.current.open(item); });
	const highlighted = { ...item, highlights: [{ start: 0, end: 9, text: 'Confirmed' }] };
	vi.mocked(takeCommittedReadingArticle).mockReturnValueOnce({ item: highlighted, etag: '"new"', markdownHash: await sha256Hex('Another body.') });
	network.mockResolvedValueOnce(Response.json({ item: highlighted, markdown: '==Confirmed== online text.' }));
	await act(async () => { update(highlighted); });
	await vi.waitFor(() => expect(hook.current.reader).toMatchObject({ item: highlighted, markdown: '==Confirmed== online text.' }));
	expect(network).toHaveBeenCalledTimes(2);
});

it('keeps the open article when a refresh lists a page without it', async () => {
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, replace } = harness();
	await act(async () => { await hook.current.open(item); });
	// Offline refreshes list nothing, and online ones list only the first inbox page.
	// Before: either closed the reader, for example right after saving a highlight offline.
	await act(async () => { replace([]); });
	expect(hook.current.reader).toMatchObject({ item, markdown: 'Confirmed online text.' });
});

it('reads the open article from the server when a refresh lists a page without it', async () => {
	network.mockResolvedValueOnce(Response.json({ item, markdown: 'Confirmed online text.' }));
	const { hook, replace } = harness();
	await act(async () => { await hook.current.open(item); });
	// An archived article confirmed as a favorite is not on the first inbox page.
	const favorite = { ...item, saved_at: '2026-10-01T12:00:00.000Z', reading_status: 'archived' as const, favorite: true };
	network.mockResolvedValueOnce(Response.json({ items: [favorite], issues: [], cursor: null }));
	// Before: the reader kept the pre-edit item, so the next edit sent stale preconditions and conflicted.
	await act(async () => { replace([]); });
	await vi.waitFor(() => expect(hook.current.reader).toMatchObject({ item: favorite, markdown: 'Confirmed online text.' }));
	expect(network.mock.calls.at(-1)?.[0] as string).toContain(`/reading/items?section=all&id=${item.crate_reading_id}`);
});

it('reopens the article named in the address from its saved copy while offline', async () => {
	vi.stubGlobal('location', { href: `https://example.test/notifications?section=reading&item=${item.crate_reading_id}` });
	vi.stubGlobal('navigator', { onLine: false });
	const cache: ReadingCache = { items: [], issues: [], savedAt: 1 };
	const hook = renderHook(() => useReadingArticle({ session, cache, pending: [], isCurrentSession: () => true,
		reportSessionError, run: async action => action(), remoteImages: false }));
	// Before: an offline reload stayed in the library because the offline cache lists nothing.
	await vi.waitFor(() => expect(hook.current.reader).toMatchObject({ item, markdown: saved.markdown, availableOffline: true }));
	expect(network).not.toHaveBeenCalled();
});
