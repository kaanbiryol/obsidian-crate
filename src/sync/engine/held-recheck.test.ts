import { describe, expect, it, vi } from 'vitest';
import { createTestSettings } from '@/test/factories/settings';
import { pendingChangeKey } from '../pending/pending-change';
import { HeldRecheck, MAX_HELD_RECHECK_PATHS, resolveHeldPaths } from './held-recheck';

function setup(overrides: Parameters<typeof createTestSettings>[0] = {}) {
	let settings = createTestSettings(overrides);
	const persist = vi.fn(async () => {});
	const recheck = new HeldRecheck(() => settings, persist);
	return { recheck, persist, get settings() { return settings; }, replaceSettings: (next: typeof settings) => { settings = next; } };
}

describe('resolveHeldPaths', () => {
	it('holds a rename source with its held destination', () => {
		const held = resolveHeldPaths([pendingChangeKey('upload', 'new.md'), pendingChangeKey('delete', 'gone.md')], { 'old.md': 'new.md', 'other.md': 'free.md' });
		expect([...held].sort()).toEqual(['gone.md', 'new.md', 'old.md']);
	});
});

describe('HeldRecheck', () => {
	it('saves held paths sorted and skips an unchanged save', async () => {
		const h = setup();
		await h.recheck.rememberHeldPaths(new Set(['b.md', 'a.md']), true);
		expect(h.settings.heldRecheckPaths).toEqual(['a.md', 'b.md']);
		expect(h.recheck.recheckDue()).toBe(true);
		await h.recheck.rememberHeldPaths(new Set(['a.md', 'b.md']), true);
		expect(h.persist).toHaveBeenCalledOnce();
	});

	it('keeps earlier paths after a failed sync and drops them after a successful one', async () => {
		const h = setup({ heldRecheckPaths: ['earlier.md'] });
		await h.recheck.rememberHeldPaths(new Set(['now.md']), false);
		expect(h.settings.heldRecheckPaths).toEqual(['earlier.md', 'now.md']);
		await h.recheck.rememberHeldPaths(new Set(), true);
		expect(h.settings.heldRecheckPaths).toBeUndefined();
		expect(h.recheck.recheckDue()).toBe(false);
	});

	it('falls back to a full sync request beyond the recheck limit', async () => {
		const h = setup();
		const held = new Set(Array.from({ length: MAX_HELD_RECHECK_PATHS + 1 }, (_, index) => `note-${index}.md`));
		await h.recheck.rememberHeldPaths(held, true);
		expect(h.settings.heldRecheckPaths).toBeUndefined();
		expect(h.settings.fullSyncRequested).toBe(true);
		expect(h.persist).toHaveBeenCalledOnce();
	});

	it('completes only the full sync requests made before it was read', async () => {
		const h = setup();
		expect(h.recheck.pendingFullSyncRequest()).toBeNull();
		await h.recheck.requestFullSync();
		const stale = h.recheck.pendingFullSyncRequest()!;
		await h.recheck.requestFullSync();
		stale.complete();
		expect(h.settings.fullSyncRequested).toBe(true);
		h.recheck.pendingFullSyncRequest()!.complete();
		expect(h.settings.fullSyncRequested).toBeUndefined();
	});

	it('reads the settings the owner holds when called', async () => {
		const h = setup();
		await h.recheck.requestFullSync();
		const request = h.recheck.pendingFullSyncRequest()!;
		h.replaceSettings(createTestSettings({ fullSyncRequested: true }));
		request.complete();
		expect(h.settings.fullSyncRequested).toBeUndefined();
	});
});
