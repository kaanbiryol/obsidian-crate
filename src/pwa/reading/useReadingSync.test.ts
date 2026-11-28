import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderHook } from '../../test/react-hooks';
import { AUTH_TOKEN_KEY, PWA_AUTH_CHANGED_EVENT, PWA_LOGOUT_KEY } from '../config';
import { PWA_PREFERENCES_KEY } from '../settings/preferences';
import { ReadingApiError } from './api';
import type { ReadingClient } from './reading-client';
import { type ReadingCache } from './storage/storage';
import type { ReadingItem } from '@/reading/core/model';
import { READING_SESSION_KEY, type ReadingSession } from './session/session';
import type { PendingReading } from './outbox';
import { useReadingSync } from './useReadingSync';
import { useReadingSession } from './useReadingSession';
import type { ReadingConnection } from './session/useReadingConnection';

const stored = vi.hoisted(() => ({ queue: [] as PendingReading[], session: null as ReadingSession | null, sessionError: null as Error | null }));
vi.mock('./session/session', async importOriginal => ({
	...await importOriginal<typeof import('./session/session')>(),
	assertReadingSession: (session: ReadingSession) => { if (stored.session !== session) throw new Error('Session changed'); },
	isReadingSessionCurrent: (session: ReadingSession) => stored.session === session,
	readingSession: () => { if (stored.sessionError) throw stored.sessionError; return stored.session; },
}));
vi.mock('./storage/storage', async importOriginal => ({
	...await importOriginal<typeof import('./storage/storage')>(),
	readingLock: async <T>(action: () => Promise<T>) => action(),
	readingDrainLock: async <T>(action: () => Promise<T>) => action(),
	pendingReading: async () => structuredClone(stored.queue),
	readReadingDraft: async () => undefined,
	hasEarlierReadingChanges: async () => false,
	savePendingReading: async (_session: ReadingSession, value: PendingReading[]) => { stored.queue = structuredClone(value); },
	saveReadingDraft: async () => {},
}));
const request = vi.fn<(path: string, session: ReadingSession | null, body?: string) => Promise<unknown>>();
const loadLibrary = vi.fn<ReadingClient['loadLibrary']>();
const connect = vi.fn<ReadingClient['connect']>();
const client: ReadingClient = { request: request as ReadingClient['request'], loadLibrary, reloadAfterWrites: session => loadLibrary(session), connect };
const session: ReadingSession = { id: 'session', token: 'token', generation: 'one', folderPath: 'Reading', expiresAt: 1 };
const cache: ReadingCache = { items: [], issues: [], savedAt: 1 };
const resetSession = vi.fn();
const connection: ReadingConnection = { session, ready: true, lockedSession: null, verificationUnavailable: false, offlineCopy: false, retryVerification: vi.fn(async () => {}), encryptionSetupRequired: false,
	converting: false, connecting: false, connect: vi.fn(), resetSession, issue: null, error: null, connectionState: 'available' };
function renderSync(enabled = () => true, currentConnection = connection) {
	return renderHook(() => {
		const state = useReadingSession(currentConnection);
		return { ...useReadingSync(state, enabled(), client), pending: state.pending, error: state.error };
	}, () => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }));
}
beforeEach(() => {
	vi.useFakeTimers(); vi.clearAllMocks();
	stored.session = session;
	stored.sessionError = null;
	stored.queue = [{ id: 'operation', sessionId: session.id, action: 'update', intent: { id: 'article', changes: { favorite: true }, before: { favorite: false } } }];
	vi.stubGlobal('navigator', { onLine: true });
	vi.stubGlobal('location', { href: 'https://example.test/notifications' });
	connect.mockImplementation(async () => stored.session && { session: stored.session });
	loadLibrary.mockResolvedValue(cache);
	request.mockImplementation(async path => {
		if (path === '/reading/session') return { generation: session.generation, day: 20_000 };
		throw new ReadingApiError('Unavailable', 503);
	});
});
afterEach(() => vi.useRealTimers());
const sent = () => request.mock.calls.filter(([path]) => path === '/reading/update');
function storageChanged(key: string | null) {
	window.dispatchEvent(Object.assign(new window.Event('storage'), { key }));
}

it('ignores unrelated cross-tab preferences and reminder queue changes', async () => {
	const linked = session;
	stored.session = linked;
	stored.queue = [];
	renderSync(() => true, { ...connection, session: linked });
	await act(async () => {});
	connect.mockClear();
	loadLibrary.mockClear();
	request.mockClear();
	await act(async () => {
		storageChanged(PWA_PREFERENCES_KEY);
		storageChanged('crate-reminder-outbox:another-operation');
	});
	expect(connect).not.toHaveBeenCalled();
	expect(request).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();
	expect(resetSession).not.toHaveBeenCalled();
});

it.each([AUTH_TOKEN_KEY, READING_SESSION_KEY, PWA_LOGOUT_KEY, null])('still invalidates removed credentials for storage key %s', async key => {
	const rendered = renderSync(() => false);
	await act(async () => {});
	stored.session = null;
	await act(async () => storageChanged(key));
	expect(resetSession).toHaveBeenCalledOnce();
	expect(rendered.current.syncedSession).toBeNull();
	expect(stored.queue).toHaveLength(1);
	expect(connect).not.toHaveBeenCalled();
	expect(request).not.toHaveBeenCalled();
});

it('coalesces event bursts throughout enrollment checks and list refreshes', async () => {
	const linked = session;
	stored.session = linked;
	stored.queue = [];
	const checks: Array<(value: { session: ReadingSession } | null) => void> = [];
	connect.mockImplementation(() => new Promise(resolve => { checks.push(resolve); }));
	let releaseList!: (value: ReadingCache) => void;
	loadLibrary.mockImplementationOnce(() => new Promise(resolve => { releaseList = resolve; }));
	const rendered = renderSync(() => true, { ...connection, session: linked });
	await act(async () => {});
	const events = () => {
		window.dispatchEvent(new window.Event('online'));
		document.dispatchEvent(new window.Event('visibilitychange'));
		storageChanged(READING_SESSION_KEY);
		window.dispatchEvent(new window.Event(PWA_AUTH_CHANGED_EVENT));
	};
	await act(async () => events());
	expect(connect).toHaveBeenCalledOnce();
	expect(loadLibrary).not.toHaveBeenCalled();
	await act(async () => { checks[0]!({ session: linked }); });
	expect(loadLibrary).toHaveBeenCalledOnce();
	await act(async () => events());
	expect(connect).toHaveBeenCalledOnce();
	await act(async () => { releaseList(cache); });
	expect(connect).toHaveBeenCalledTimes(2);
	expect(loadLibrary).toHaveBeenCalledOnce();
	await act(async () => { checks[1]!({ session: linked }); });
	expect(connect).toHaveBeenCalledTimes(2);
	expect(loadLibrary).toHaveBeenCalledTimes(2);
	expect(rendered.current.syncedSession).toBe(linked);
});

it.each(['paused', 'unmounted', 'replaced'])('does not act on a delayed enrollment check when %s', async state => {
	const linked = session;
	stored.session = linked;
	let release!: (value: { session: ReadingSession } | null) => void;
	connect.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	let enabled = true;
	const rendered = renderSync(() => enabled, { ...connection, session: linked });
	await act(async () => {});
	await act(async () => rendered.current.refreshManually());
	if (state === 'paused') { enabled = false; rendered.rerender(); }
	else if (state === 'unmounted') rendered.unmount();
	else stored.session = { ...linked, token: 'replacement' };
	await act(async () => { release(state === 'replaced' ? null : { session: linked }); });
	expect(connect).toHaveBeenCalledOnce();
	expect(request).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();
	expect(resetSession).not.toHaveBeenCalled();
	expect(stored.queue).toHaveLength(1);
});

it('invalidates unreadable credentials during auth changes without throwing or deleting pending work', async () => {
	const rendered = renderSync(() => false);
	await act(async () => {});
	stored.sessionError = new Error('Reading sign-in could not be read.');
	await act(async () => { window.dispatchEvent(new window.Event(PWA_AUTH_CHANGED_EVENT)); });
	expect(resetSession).toHaveBeenCalledOnce();
	expect(rendered.current.error).toBe(stored.sessionError.message);
	expect(stored.queue).toHaveLength(1);
	expect(request).not.toHaveBeenCalled();
});

it('keeps every background trigger within the retry deadline and budget, allowing explicit retry', async () => {
	const rendered = renderSync();
	await act(async () => {});
	expect(sent()).toHaveLength(1);
	const original = stored.queue[0]!.body;
	await act(async () => {
		window.dispatchEvent(new window.Event('online'));
		storageChanged(READING_SESSION_KEY);
		document.dispatchEvent(new window.Event('visibilitychange'));
	});
	expect(sent()).toHaveLength(1);
	await act(async () => vi.advanceTimersByTimeAsync(1999));
	expect(sent()).toHaveLength(1);
	await act(async () => vi.advanceTimersByTimeAsync(1));
	expect(sent()).toHaveLength(2);
	await act(async () => vi.advanceTimersByTimeAsync(4000));
	expect(sent()).toHaveLength(3);
	await act(async () => vi.advanceTimersByTimeAsync(60_000));
	await act(async () => window.dispatchEvent(new window.Event(PWA_AUTH_CHANGED_EVENT)));
	expect(sent()).toHaveLength(3);
	expect(rendered.current.pending[0]?.attempts).toBe(3);
	await act(async () => rendered.current.refreshManually());
	expect(sent()).toHaveLength(4);
	expect(sent().every(([, , body]) => body === original)).toBe(true);
	rendered.unmount();
	request.mockClear(); loadLibrary.mockClear();
	window.dispatchEvent(new window.Event('online'));
	document.dispatchEvent(new window.Event('visibilitychange'));
	await vi.advanceTimersByTimeAsync(60_000);
	expect(request).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();
});

it('retains a queued manual retry when a background refresh arrives before the current refresh finishes', async () => {
	stored.queue[0] = { ...stored.queue[0]!, error: 'Unavailable', attempts: 3, retryAt: 1 };
	let release!: (cache: ReadingCache) => void;
	loadLibrary.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	const rendered = renderSync();
	await act(async () => {});
	await act(async () => rendered.current.refreshManually());
	await act(async () => window.dispatchEvent(new window.Event('online')));
	await act(async () => { release(cache); });
	expect(sent()).toHaveLength(1);
	expect(rendered.current.pending[0]?.attempts).toBe(4);
});

it('does not publish a delayed refresh or run its queued retry after unmount', async () => {
	let release!: (cache: ReadingCache) => void;
	loadLibrary.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	const rendered = renderSync();
	await act(async () => {});
	await act(async () => rendered.current.refreshManually());
	rendered.unmount();
	await act(async () => { release(cache); });
	expect(sent()).toHaveLength(1);
	expect(rendered.current.syncedSession).toBeNull();
});

it('keeps paused queues intact and resumes them without remounting a screen', async () => {
	let enabled = false;
	const rendered = renderSync(() => enabled);
	await act(async () => {});
	await act(async () => rendered.current.refreshManually());
	await act(async () => window.dispatchEvent(new window.Event('online')));
	expect(request).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();
	expect(stored.queue).toHaveLength(1);
	enabled = true; rendered.rerender();
	await act(async () => {});
	expect(sent()).toHaveLength(1);
});

it('does not start a mutation or list fetch when paused during a session check', async () => {
	let release!: (value: unknown) => void;
	request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	let enabled = true;
	const rendered = renderSync(() => enabled);
	await act(async () => {});
	enabled = false; rendered.rerender();
	await act(async () => { release({ generation: session.generation, day: 20_000 }); });
	expect(sent()).toHaveLength(0);
	expect(loadLibrary).not.toHaveBeenCalled();
	expect(stored.queue).toHaveLength(1);
	expect(rendered.current.error).toBeNull();
	expect(rendered.current.syncedSession).toBeNull();
});

it('refreshes the library on open and when shown again, never on a timer', async () => {
	stored.queue = [];
	renderSync();
	await act(async () => {});
	expect(loadLibrary).toHaveBeenCalledOnce();
	// Before: another full library load every 30 seconds while visible.
	await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
	expect(loadLibrary).toHaveBeenCalledOnce();
	await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
	expect(loadLibrary).toHaveBeenCalledTimes(2);
});

it('checks back on a newly saved link until its article arrives, then stops', async () => {
	stored.queue = [];
	const link: ReadingItem = { crate_reading_version: 1, crate_reading_id: 'saved', title: 'example.com', source_url: 'https://example.com/a', saved_at: new Date().toISOString(),
		reading_status: 'inbox', favorite: false, tags: [], extraction_status: 'pending', path: '' };
	const older = { ...link, crate_reading_id: 'older', saved_at: new Date(Date.now() - 60 * 60_000).toISOString() };
	loadLibrary.mockResolvedValue({ ...cache, items: [link, older] });
	renderSync();
	await act(async () => {});
	expect(loadLibrary).toHaveBeenCalledOnce();
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(loadLibrary).toHaveBeenCalledTimes(2);
	await act(async () => vi.advanceTimersByTimeAsync(3_000));
	expect(loadLibrary).toHaveBeenCalledTimes(3);
	loadLibrary.mockResolvedValue({ ...cache, items: [{ ...link, title: 'Saved', extraction_status: 'ready' }, older] });
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(loadLibrary).toHaveBeenCalledTimes(4);
	// The article arrived; a link saved an hour ago and still fetching costs no checks.
	await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
	expect(loadLibrary).toHaveBeenCalledTimes(4);
});

it('stops checking on a link whose article does not arrive', async () => {
	stored.queue = [];
	loadLibrary.mockResolvedValue({ ...cache, items: [{ crate_reading_version: 1, crate_reading_id: 'saved', title: 'example.com', source_url: 'https://example.com/a',
		saved_at: new Date().toISOString(), reading_status: 'inbox', favorite: false, tags: [], extraction_status: 'pending', path: '' }] });
	renderSync();
	await act(async () => {});
	await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
	// The open load, then one check at each of 2, 5, 10, 20, 40 and 80 seconds.
	expect(loadLibrary).toHaveBeenCalledTimes(7);
});

it('reuses a refresh completed within 30 seconds when shown again, but not when reconnecting', async () => {
	stored.queue = [];
	renderSync();
	await act(async () => {});
	expect(loadLibrary).toHaveBeenCalledOnce();
	// Before: every foreground reloaded the list in every tab.
	await act(async () => vi.advanceTimersByTimeAsync(29_999));
	await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
	expect(loadLibrary).toHaveBeenCalledOnce();
	await act(async () => window.dispatchEvent(new window.Event('online')));
	expect(loadLibrary).toHaveBeenCalledTimes(2);
	await act(async () => vi.advanceTimersByTimeAsync(30_000));
	await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
	expect(loadLibrary).toHaveBeenCalledTimes(3);
});

it('refreshes once when one resume fires both pageshow and visibilitychange', async () => {
	stored.queue = [];
	renderSync();
	await act(async () => {});
	expect(loadLibrary).toHaveBeenCalledOnce();
	await act(async () => vi.advanceTimersByTimeAsync(30_000));
	let release!: (cache: ReadingCache) => void;
	loadLibrary.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	// Before: a page restored from the back-forward cache was not refreshed.
	await act(async () => window.dispatchEvent(new window.Event('pageshow')));
	expect(loadLibrary).toHaveBeenCalledTimes(2);
	await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
	await act(async () => { release(cache); });
	expect(loadLibrary).toHaveBeenCalledTimes(2);
});

it('reuses the enrollment check for the drain, so one sync reads the Reading session once', async () => {
	const linked = session;
	stored.session = linked;
	connect.mockImplementation(async () => ({ session: linked, day: 20_000 }));
	request.mockImplementation(async path => {
		if (path === '/reading/update') return { library: null };
		throw new ReadingApiError('Unexpected request', 500);
	});
	renderSync(() => true, { ...connection, session: linked });
	await act(async () => {});
	expect(connect).toHaveBeenCalledOnce();
	// Before: the drain read /reading/session again behind the vault-wide coordinator.
	expect(request.mock.calls.map(([path]) => path)).not.toContain('/reading/session');
	expect((JSON.parse(sent()[0]![2]!) as { operationId: string }).operationId).toMatch(/^e1_00020000_/);
});

it('retries the encryption check instead of sending from a read-only offline copy', async () => {
	const retryVerification = vi.fn(async () => {});
	const rendered = renderSync(() => true, { ...connection, session: null, lockedSession: session, verificationUnavailable: true, offlineCopy: true, retryVerification });
	await act(async () => {});
	expect(rendered.current.pending).toHaveLength(1);
	await act(async () => window.dispatchEvent(new window.Event('online')));
	await act(async () => rendered.current.refreshManually());
	expect(retryVerification).toHaveBeenCalledTimes(2);
	expect(request).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();
});

