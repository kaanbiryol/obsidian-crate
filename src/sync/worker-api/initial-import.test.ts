import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InitialImportApi } from './initial-import';
import { INITIAL_IMPORT_CAPABILITY } from '@/protocol/initial-import';
import { syncErrorIssues } from '../issues';

// Plugin timers run through `window`, which Node does not define.
beforeEach(() => { vi.stubGlobal('window', globalThis); });

afterEach(() => vi.useRealTimers());
function harness() {
	const requestJson = vi.fn();
	const api = new InitialImportApi({ requestJson, getWorkerUrl: () => 'https://test',
		getServerInfo: async () => ({ capabilities: [INITIAL_IMPORT_CAPABILITY] }) } as never);
	return { api, requestJson };
}

it('waits for schedules before treating a vault as established', async () => {
	vi.useFakeTimers();
	const { api, requestJson } = harness();
	requestJson.mockResolvedValueOnce({ ready: false }).mockResolvedValueOnce({ ready: true });
	let finished = false;
	const waiting = api.waitUntilReady('token', new AbortController().signal).then(() => { finished = true; });
	await vi.advanceTimersByTimeAsync(500);
	expect(finished).toBe(false);
	await vi.advanceTimersByTimeAsync(500); await waiting;
	expect(await api.begin()).toBeNull();
	expect(requestJson).toHaveBeenCalledTimes(2);
});

it('preserves a completed-upload session for retry after a reminder error', async () => {
	const { api, requestJson } = harness();
	requestJson.mockResolvedValueOnce({ ready: false, error: 'Duplicate reminder identity' })
		.mockResolvedValueOnce({ import: { token: 'token', state: 'complete' } });
	await expect(api.waitUntilReady('token', new AbortController().signal)).rejects.toThrow('Files uploaded. Reminder setup needs attention');
	expect(await api.begin()).toEqual({ token: 'token', state: 'complete' });
});

it('preserves every reported note and reminder scope, and filters unsafe remote paths', async () => {
	const { api, requestJson } = harness();
	requestJson.mockResolvedValue({ ready: false, error: 'Reminder setup failed', moreIssues: true, issues: [
		{ path: 'Reminders/café: draft.md', message: 'Unsupported reminder description encoding on line 4', code: 'unsupported-description-encoding', line: 4 },
		{ path: 'Reminders/two.md', message: 'Duplicate reminder identity' },
		{ path: '../outside.md', message: 'Bad path' },
		{ path: 'invalid.md', message: 42 },
	] });
	const error = await api.waitUntilReady('token', new AbortController().signal).catch((error: unknown) => error);
	expect(syncErrorIssues(error)).toEqual([
		{ scope: 'reminders', path: 'Reminders/café: draft.md', message: 'Unsupported reminder description encoding on line 4', code: 'unsupported-description-encoding', line: 4 },
		{ scope: 'reminders', path: 'Reminders/two.md', message: 'Duplicate reminder identity' },
		{ scope: 'reminders', message: 'Bad path' },
		{ scope: 'reminders', code: 'more-reminder-issues', message: expect.stringContaining('More reminder notes') as string },
	]);
});

it('retains server errors without guessing which part of their text is a filename', async () => {
	const { api, requestJson } = harness();
	requestJson.mockResolvedValue({ ready: false, error: 'note.md: bad description' });
	const error = await api.waitUntilReady('token', new AbortController().signal).catch((error: unknown) => error);
	expect(syncErrorIssues(error)).toEqual([{ scope: 'reminders', message: 'Files uploaded. Reminder setup needs attention: note.md: bad description' }]);
});

it('stops polling when the sync is cancelled', async () => {
	vi.useFakeTimers();
	const { api, requestJson } = harness();
	requestJson.mockResolvedValue({ ready: false });
	const controller = new AbortController();
	const pending = api.waitUntilReady('token', controller.signal);
	const rejected = expect(pending).rejects.toThrow('cancelled');
	await vi.advanceTimersByTimeAsync(500); controller.abort(new Error('cancelled'));
	await vi.advanceTimersByTimeAsync(500); await rejected;
	expect(requestJson).toHaveBeenCalledOnce();
});

it('reports live remaining work while polling and skips a status without progress', async () => {
	vi.useFakeTimers();
	const { api, requestJson } = harness();
	const progress = vi.fn();
	const counts = { scanning: false, remainingFiles: 0, remainingSchedules: 42 };
	requestJson.mockResolvedValueOnce({ ready: false, progress: counts })
		.mockResolvedValueOnce({ ready: false }).mockResolvedValueOnce({ ready: true });
	const waiting = api.waitUntilReady('token', new AbortController().signal, progress);
	await vi.advanceTimersByTimeAsync(2000); await waiting;
	expect(progress).toHaveBeenCalledExactlyOnceWith(counts);
});

it('polls every second for the first minute, then every 5 seconds, and still stops within a second', async () => {
	vi.useFakeTimers();
	const { api, requestJson } = harness();
	requestJson.mockResolvedValue({ ready: false });
	const controller = new AbortController();
	const pending = api.waitUntilReady('token', controller.signal);
	const rejected = expect(pending).rejects.toThrow('cancelled');
	await vi.advanceTimersByTimeAsync(60_000);
	expect(requestJson).toHaveBeenCalledTimes(61);
	await vi.advanceTimersByTimeAsync(20_000);
	expect(requestJson).toHaveBeenCalledTimes(65);
	controller.abort(new Error('cancelled'));
	await vi.advanceTimersByTimeAsync(1000); await rejected;
	expect(requestJson).toHaveBeenCalledTimes(65);
});

it('reads the server listing once when a resumed encrypted import names many server copies', async () => {
	const requestJson = vi.fn().mockResolvedValue({ lastSeq: 1 });
	const files = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`wire/${index}.md`, { hash: 'a'.repeat(64), size: index, revision: `r${index}`, modified: '' }]));
	const readRawManifest = vi.fn(async () => ({ files }));
	const api = new InitialImportApi({ requestJson, getWorkerUrl: () => 'https://test' } as never, readRawManifest);
	api.setEncryption({} as never);
	const inventory = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`Notes/${index}.md`, { hash: 'b'.repeat(64), size: 1, revision: `r${index}` }]));
	expect(await api.finish('token', inventory)).toBe(1);
	await api.prune('token', [{ path: 'Notes/0.md', hash: 'b'.repeat(64), revision: 'r0' }]);
	expect(readRawManifest).toHaveBeenCalledOnce();
	// A revision the listing lacks is looked up again on its next use.
	await expect(api.prune('token', [{ path: 'Notes/new.md', hash: 'b'.repeat(64), revision: 'missing' }])).rejects.toThrow('Initial upload changed');
	expect(readRawManifest).toHaveBeenCalledTimes(2);
});
