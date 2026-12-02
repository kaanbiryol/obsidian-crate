import { expect, it } from 'vitest';
import { isShortcutCapture, shortcutCompatibility, shortcutLaunchResponse, shortcutTransport, validateShortcutBody } from './shortcut-transport';

it('keeps native capture independent of a future general wire protocol', () => {
	const native = shortcutTransport(new Request('https://crate.example/reading/shortcut/v1/prepare', { method: 'POST', headers: { 'X-Crate-Shortcut-Revision': '2' } }))!;
	expect(shortcutCompatibility(native)).toBeNull();
});
it('does not treat unversioned requests as shortcut transport', () => {
	for (const path of ['/reading/capture', '/sync/upload', '/reading/prepare']) {
		expect(shortcutTransport(new Request(`https://crate.example${path}`, { method: 'POST', headers: { 'X-Crate-Protocol': '12' } }))).toBeNull();
	}
	for (const path of ['/reading/shortcut/v0/prepare', '/reading/shortcut/v2/prepare', '/reading/shortcut/v01/exchange']) {
		expect(shortcutTransport(new Request(`https://crate.example${path}`, { method: 'POST' })), path).toBeNull();
	}
});
it('requires a shortcut update below the minimum template revision', () => {
	expect(shortcutCompatibility({ kind: 'prepare', revision: 0 })?.code).toBe('shortcut_update_required');
	expect(shortcutCompatibility({ kind: 'exchange', revision: 1 })).toBeNull();
});
it('limits version-one capture payloads to their original semantics', () => {
	expect(() => validateShortcutBody({ url: 'https://example.com', title: 'Example' }, 'prepare')).not.toThrow();
	expect(() => validateShortcutBody({ token: 'one-use grant' }, 'exchange')).not.toThrow();
	for (const field of ['destinationFolder', 'operationId', 'fetchArticle', 'authorization']) {
		expect(() => validateShortcutBody({ url: 'https://example.com', [field]: 'unexpected' }, 'prepare')).toThrow();
	}
});
it('puts only safe versions and correlation fields into the failure launch URL', async () => {
	const request = new Request('https://crate.example/reading/shortcut/v1/prepare', { method: 'POST',
		headers: { Authorization: 'Bearer private-access', 'X-Crate-Shortcut-Revision': '2' }, body: JSON.stringify({ url: 'https://example.com/private-article' }),
	});
	const response = new Response(JSON.stringify({ code: 'reading_error', error: 'private-error', token: 'private-code', launchUrl: 'https://other.example/private-link' }), { status: 401 });
	const wrapped = await shortcutLaunchResponse(request, response, 'd'.repeat(64));
	const result = await wrapped.json() as { launchUrl: string };
	const url = new URL(result.launchUrl), diagnostic = JSON.parse(decodeURIComponent(url.hash.slice('#error='.length))) as Record<string, unknown>;
	expect(`${url.origin}${url.pathname}`).toBe('https://crate.example/notifications/save-reading');
	expect(diagnostic).toMatchObject({ stage: 'prepare', status: 401, code: 'reading_error', serverFingerprint: 'd'.repeat(64), pwaVersion: 'dev', shortcutRevision: 2 });
	expect(decodeURIComponent(result.launchUrl)).not.toContain('private');
	expect(diagnostic.requestId).toBe(wrapped.headers.get('X-Crate-Request-Id'));
	expect(wrapped.headers.get('Cache-Control')).toBe('no-store');
});
it('saves natively under the same capture payload limits', () => {
	const save = shortcutTransport(new Request('https://crate.example/reading/shortcut/v1/save', { method: 'POST', headers: { 'X-Crate-Shortcut-Revision': '2' } }));
	expect(save).toEqual({ kind: 'save', revision: 2 });
	expect(isShortcutCapture(save)).toBe(true);
	expect(isShortcutCapture({ kind: 'exchange', revision: 2 })).toBe(false);
	expect(() => validateShortcutBody({ url: 'https://example.com', title: 'Example' }, 'save')).not.toThrow();
	expect(() => validateShortcutBody({ url: 'https://example.com', operationId: 'unexpected' }, 'save')).toThrow();
});
it('marks only a saved native reply with a text receipt the shortcut can match', async () => {
	const request = () => new Request('https://crate.example/reading/shortcut/v1/save', { method: 'POST', headers: { 'X-Crate-Shortcut-Revision': '2' } });
	const reply = async (body: unknown, status = 200) => await (await shortcutLaunchResponse(request(), new Response(JSON.stringify(body), { status }))).json() as Record<string, unknown>;
	expect(await reply({ saved: true, id: 'item' })).toMatchObject({ saved: true, id: 'item', result: 'saved' });
	expect(await reply({ saved: true, alreadySaved: true, id: 'item' })).toMatchObject({ result: 'saved' });
	expect((await reply({ saved: false })).result).toBeUndefined();
	const failed = await reply({ error: 'Reading access is required.', code: 'reading_error' }, 401);
	expect(failed.result).toBeUndefined();
	expect(failed.error).toBe('Reading access is required.');
});
