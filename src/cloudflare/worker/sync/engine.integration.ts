/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { reset } from 'cloudflare:test';
import { applySchema } from '../test-support/schema-test-harness';
import { SyncTestDevice } from '../test-support/sync-engine-test-harness';
import { createConflictReview } from '../../../sync/conflict/review';

const devices: SyncTestDevice[] = [];
beforeEach(async () => {
	vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
	await applySchema(env.DB);
});
afterEach(async () => {
	for (const device of devices.splice(0)) device.close();
	vi.unstubAllGlobals();
	await reset();
});

async function device(id: string): Promise<SyncTestDevice> {
	const result = new SyncTestDevice(id, env);
	devices.push(result);
	await result.authorize();
	await result.open();
	return result;
}

async function sync(device: SyncTestDevice) {
	const result = await device.engine.sync();
	expect(result.errors, `${device.id}: ${JSON.stringify(result)}`).toEqual([]);
	expect(result.success).toBe(true);
	return result;
}

async function replicas(path: string, content: string | ArrayBuffer) {
	const first = await device('first');
	first.disk.write(path, content);
	await sync(first);
	const second = await device('second');
	const third = await device('third');
	await sync(second);
	await sync(third);
	await sync(first);
	return [first, second, third] as const;
}

async function expectConvergence(replicas: readonly SyncTestDevice[], expected: Record<string, string>) {
	for (const replica of replicas) await sync(replica);
	for (const replica of replicas) {
		expect(replica.disk.paths()).toEqual(Object.keys(expected).sort());
		expect(Object.keys(replica.checkpoint().files).sort()).toEqual(Object.keys(expected).sort());
		for (const [path, content] of Object.entries(expected)) expect(replica.disk.text(path)).toBe(content);
	}
	const remote = await replicas[0]!.api.getManifest();
	expect(Object.keys(remote.files).sort()).toEqual(Object.keys(expected).sort());
	for (const [path, content] of Object.entries(expected)) {
		expect(new TextDecoder().decode((await replicas[0]!.api.downloadFile(path)).content)).toBe(content);
	}
}

describe('multiple real sync engines across Worker and storage boundaries', () => {
	it.each(['existing callout', 'introduced fence'].flatMap(kind => [false, true].map(reversed => ({ kind, reversed }))))('preserves both authored $kind versions across conflict, restart and retry (reversed: $reversed)', async ({ kind, reversed }) => {
		const path = `note-${reversed}.md`;
		const base = kind === 'existing callout' ? '> [!example]\n> ```yaml\n> name: example\n> ```\n' : 'name: example\n';
		const clients = await replicas(path, base);
		const variants = kind === 'existing callout' ? [base.replace('> name: example', '> enabled: true\n> name: example'),
			base.replace('> name: example', '> name: example\n> enabled: false')]
			: ['```yaml\nenabled: true\nname: example\n```\n', '```yaml\nname: example\nenabled: false\n```\n'];
		if (reversed) variants.reverse();
		clients[0].disk.write(path, variants[0]!);
		clients[1].disk.write(path, variants[1]!);
		await sync(clients[0]);
		const result = await clients[1].engine.sync();
		expect(result.merged).toBe(0);
		expect(new TextDecoder().decode((await clients[0].api.downloadFile(path)).content)).toBe(variants[0]);
		const conflict = clients[1].engine.getActiveConflicts()[0]!;
		expect(conflict).toBeDefined();
		expect(clients[1].disk.text(conflict.conflictPath)).toBe(variants[1]);
		expect(clients[1].disk.text(path)).toBe(variants[0]);
		const paths = clients[1].disk.paths();
		clients[1].close();
		await clients[1].open();
		await clients[1].engine.sync();
		expect(clients[1].disk.paths()).toEqual(paths);
		expect(clients[1].disk.text(conflict.conflictPath)).toBe(variants[1]);
		await sync(clients[2]);
		expect(clients[2].disk.text(path)).toBe(variants[0]);
	});
	it.each(['current', 'both'] as const)('honors %s for an incoming binary review across the next sync', async choice => {
		const original = new Uint8Array([255, 1]).buffer, incoming = new Uint8Array([255, 2]).buffer;
		const [first, second] = await replicas('image.bin', original);
		first.disk.write('image.bin', incoming);
		await sync(first);
		await second.engine.sync();
		const record = second.engine.getActiveConflicts()[0]!;
		const review = await createConflictReview({ vault: second.disk.vault } as never, '.obsidian/plugins/crate', record,
			() => false, () => second.engine.markConflictResolved(record.conflictPath), {
				beforeBinaryReplace: path => second.engine.prepareRecoverableReplacement(path), beforeKeepLocal: () => second.engine.acceptIncomingConflictBaseline(record),
			});
		await second.engine.runConflictResolution(() => review.resolve(choice));
		expect(second.engine.getPendingKeys()).toContain('image.bin');
		second.close();
		await second.open();
		await sync(second);
		expect(second.disk.read('image.bin')).toEqual(original);
		expect((await first.api.downloadFile('image.bin')).content).toEqual(original);
		expect(second.engine.getActiveConflicts()).toEqual([]);
		if (choice === 'both') {
			const copy = second.disk.paths().find(path => path !== 'image.bin')!;
			expect(second.disk.read(copy)).toEqual(incoming);
			expect((await first.api.downloadFile(copy)).content).toEqual(incoming);
		}
	});
	it.each(['before-choice', 'before-sync'] as const)('preserves a newer server edit arriving %s during incoming review', async when => {
		const original = new Uint8Array([255, 1]).buffer, incoming = new Uint8Array([255, 2]).buffer, newer = new Uint8Array([255, 3]).buffer;
		const [first, second] = await replicas('image.bin', original);
		first.disk.write('image.bin', incoming);
		await sync(first);
		await second.engine.sync();
		const record = second.engine.getActiveConflicts()[0]!;
		const review = await createConflictReview({ vault: second.disk.vault } as never, '.obsidian/plugins/crate', record,
			() => false, () => second.engine.markConflictResolved(record.conflictPath), {
				beforeBinaryReplace: path => second.engine.prepareRecoverableReplacement(path), beforeKeepLocal: () => second.engine.acceptIncomingConflictBaseline(record),
			});
		if (when === 'before-sync') await second.engine.runConflictResolution(() => review.resolve('current'));
		first.disk.write('image.bin', newer);
		await sync(first);
		if (when === 'before-choice') {
			await expect(second.engine.runConflictResolution(() => review.resolve('current'))).rejects.toThrow('server file changed');
			expect(second.disk.read(record.conflictPath)).toEqual(incoming);
		} else {
			// The newer edit waits for review without failing the sync.
			const result = await second.engine.sync();
			expect(result).toMatchObject({ success: true, errors: [] });
			expect(result.issues).toContainEqual(expect.objectContaining({ path: 'image.bin', code: 'incoming-review' }));
		}
		expect(second.disk.read('image.bin')).toEqual(original);
		expect((await first.api.downloadFile('image.bin')).content).toEqual(newer);
		expect(second.engine.getActiveConflicts().length).toBeGreaterThan(0);
	});
	it('recovers after a crash between trash and binary replacement without publishing a delete', async () => {
		const original = new Uint8Array([255, 1]).buffer, incoming = new Uint8Array([255, 2]).buffer;
		const [first, second] = await replicas('image.bin', original);
		first.disk.write('image.bin', incoming);
		await sync(first);
		await second.engine.sync();
		const record = second.engine.getActiveConflicts()[0]!;
		expect(record).toBeDefined();
		const engine = second.engine;
		const review = await createConflictReview({ vault: second.disk.vault } as never, '.obsidian/plugins/crate', record,
			() => false, () => engine.markConflictResolved(record.conflictPath), {
				beforeBinaryReplace: path => engine.prepareRecoverableReplacement(path), beforeKeepLocal: () => engine.acceptIncomingConflictBaseline(record),
			});
		const create = vi.spyOn(second.disk.vault, 'createBinary').mockRejectedValueOnce(new Error('Interrupted before creation'));
		try {
			await expect(engine.runConflictResolution(() => review.resolve('saved'))).rejects.toThrow('Interrupted before creation');
			expect(second.disk.trash.get('image.bin')).toEqual(original);
			expect(second.checkpoint().files['image.bin']).toBeUndefined();
			expect(second.disk.has('image.bin')).toBe(false);
		} finally { create.mockRestore(); }
		second.close();
		await second.open();
		await sync(second);
		expect(second.disk.read('image.bin')).toEqual(incoming);
		expect((await first.api.downloadFile('image.bin')).content).toEqual(incoming);
		expect(second.requests).not.toContain('POST /sync/batch-delete');
	});
	it.each(['alpha', 'beta'])('keeps competing frontmatter intact when %s arrives first', async firstTag => {
		const base = '---\ntitle: Note\n---\n\nBody\n';
		const clients = await replicas('note.md', base);
		const first = base.replace('title: Note', `title: Note\ntags: [${firstTag}]`);
		const second = base.replace('title: Note', `title: Note\ntags: [${firstTag === 'alpha' ? 'beta' : 'alpha'}]`);
		clients[0].disk.write('note.md', first);
		clients[1].disk.write('note.md', second);
		await sync(clients[0]);
		const result = await clients[1].engine.sync();
		expect(result.merged).toBe(0);
		expect(new TextDecoder().decode((await clients[0].api.downloadFile('note.md')).content)).toBe(first);
		const contents = clients[1].disk.paths().map(path => clients[1].disk.text(path));
		expect(contents).toContain(first);
		expect(contents).toContain(second);
		await clients[1].engine.sync();
		expect(clients[1].disk.paths().map(path => clients[1].disk.text(path))).toEqual(contents);
	});
	it('retains literal prototype filenames across client synchronization and checkpoint restart', async () => {
		const first = await device('first');
		for (const path of ['__proto__', 'constructor', 'toString']) first.disk.write(path, `content:${path}`);
		await sync(first);
		const second = await device('second');
		await sync(second);
		second.close();
		await second.open();
		await expectConvergence([first, second], {
			['__proto__']: 'content:__proto__', constructor: 'content:constructor', toString: 'content:toString',
		});
		first.disk.remove('__proto__');
		await sync(first);
		await expectConvergence([first, second], { constructor: 'content:constructor', toString: 'content:toString' });
	});

	it('merges disconnected edits from three restarted devices and converges', async () => {
		const original = '# Shared\n\nAlpha\n\nBeta\n\nGamma\n';
		const clients = await replicas('note.md', original);
		for (const client of clients) client.close();
		clients[0].disk.write('note.md', original.replace('Alpha', 'Alpha from first'));
		clients[1].disk.write('note.md', original.replace('Beta', 'Beta from second'));
		clients[2].disk.write('note.md', original.replace('Gamma', 'Gamma from third'));
		const merged = [];
		for (const client of clients) {
			await client.open();
			merged.push((await sync(client)).merged);
		}
		expect(merged).toEqual([0, 1, 1]);
		await expectConvergence(clients, {
			'note.md': '# Shared\n\nAlpha from first\n\nBeta from second\n\nGamma from third\n',
		});
	});

	it.each(['delete-first', 'edit-first'])('preserves an offline edit through an edit/delete race (%s)', async order => {
		const clients = await replicas('note.md', 'original\n');
		const [deleting, editing] = clients;
		deleting.close();
		editing.close();
		deleting.disk.remove('note.md');
		editing.disk.write('note.md', 'edited offline\n');
		await deleting.open();
		await editing.open();
		for (const client of order === 'delete-first' ? [deleting, editing] : [editing, deleting]) await sync(client);
		await expectConvergence(clients, { 'note.md': 'edited offline\n' });
	});

	it('retains the renamed copy and concurrent edits at the original path', async () => {
		const clients = await replicas('note.md', 'original\n');
		const [renaming, editing] = clients;
		renaming.close();
		editing.close();
		renaming.disk.rename('note.md', 'renamed.md');
		editing.disk.write('note.md', 'edited original while offline\n');
		await renaming.open();
		await editing.open();
		await sync(renaming);
		await sync(editing);
		await expectConvergence(clients, {
			'note.md': 'edited original while offline\n', 'renamed.md': 'original\n',
		});
	});

	it('recovers a committed upload after interruption and ignores its late response after restart', async () => {
		const clients = await replicas('note.md', 'original\n');
		const [interrupted, observer] = clients;
		const previousCheckpoint = interrupted.checkpoint();
		interrupted.disk.write('note.md', 'committed before the connection stopped\n');
		const paused = interrupted.pauseNextUploadResponse();
		const syncing = interrupted.engine.sync();
		await paused.committed;
		interrupted.close();
		await syncing;
		expect(interrupted.checkpoint()).toEqual(previousCheckpoint);
		expect(new TextDecoder().decode((await observer.api.downloadFile('note.md')).content))
			.toBe('committed before the connection stopped\n');
		await interrupted.open();
		await sync(interrupted);
		const resumedCheckpoint = interrupted.checkpoint();
		paused.release();
		await Promise.resolve();
		await expectConvergence(clients, { 'note.md': 'committed before the connection stopped\n' });
		expect(interrupted.checkpoint()).toEqual(resumedCheckpoint);
	});

	it('keeps both byte sequences and one review copy when binary edits conflict across retries', async () => {
		const clients = await replicas('image.bin', new Uint8Array([0, 1]).buffer);
		const [first, second] = clients;
		first.disk.write('image.bin', new Uint8Array([0, 2]).buffer);
		second.disk.write('image.bin', new Uint8Array([0, 3]).buffer);
		await sync(first);
		const result = await second.engine.sync();
		// The review copy is reported without failing the sync.
		expect(result).toMatchObject({ success: true, errors: [] });
		expect(result.issues).toContainEqual(expect.objectContaining({ path: 'image.bin', code: 'incoming-review', message: expect.stringContaining('Incoming file saved') as string }));
		const copy = second.disk.paths().find(path => path !== 'image.bin');
		expect(copy).toBeDefined();
		expect(new Uint8Array(second.disk.read('image.bin'))).toEqual(new Uint8Array([0, 3]));
		expect(new Uint8Array(second.disk.read(copy!))).toEqual(new Uint8Array([0, 2]));
		await second.engine.sync();
		expect(second.disk.paths()).toEqual([copy!, 'image.bin'].sort());
		expect(second.engine.getActiveConflicts()).toHaveLength(1);
		expect(new Uint8Array((await first.api.downloadFile('image.bin')).content)).toEqual(new Uint8Array([0, 2]));
	});

	it('downloads every remote change after sync stops between incremental download batches', async () => {
		const [first, second] = await replicas('seed.md', 'seed\n');
		for (let index = 0; index < 150; index++) first.disk.write(`note-${index}.md`, `note ${index}\n`);
		await sync(first);
		const create = second.disk.vault.createBinary.bind(second.disk.vault);
		let creates = 0;
		let releaseFirstBatch!: () => void;
		const firstBatchHeld = new Promise<void>(resolve => { releaseFirstBatch = resolve; });
		vi.spyOn(second.disk.vault, 'createBinary').mockImplementation(async (path, content) => {
			// Stop sync once both batches in flight are writing their files: no request is
			// pending and the third batch has not started.
			if (++creates === 1) await firstBatchHeld;
			else if (creates === 2) { second.close(); releaseFirstBatch(); }
			return create(path, content);
		});
		const cursor = second.settings.lastSeq;
		const stopped = await second.engine.sync();
		expect(stopped.outcome).toBe('cancelled');
		expect(stopped.downloaded).toBeLessThan(150);
		expect(second.settings.lastSeq).toBe(cursor);
		await second.engine.waitForIdle();
		await second.open();
		await sync(second);
		expect(second.disk.paths()).toEqual(first.disk.paths());
		expect(Object.keys(second.checkpoint().files).sort()).toEqual(first.disk.paths());
	});

	it('downloads server files under a removed exclusion after incremental syncs passed them, across a restart', async () => {
		const writer = await device('writer');
		writer.disk.write('note.md', 'visible\n');
		await sync(writer);
		const reader = await device('reader');
		reader.settings.ignorePatterns = [...reader.settings.ignorePatterns, 'Archive/'];
		reader.engine.updateSettings(reader.settings);
		await sync(reader);
		await writer.disk.vault.createFolder('Archive');
		writer.disk.write('Archive/old.md', 'archived\n');
		await sync(writer);
		// Incremental sync skips the excluded change but moves the cursor past it.
		await sync(reader);
		expect(reader.disk.has('Archive/old.md')).toBe(false);

		const persist = vi.fn(async () => {});
		reader.hooks.persistSettings = persist;
		reader.settings.ignorePatterns = reader.settings.ignorePatterns.filter(pattern => pattern !== 'Archive/');
		reader.engine.updateSettings(reader.settings);
		await vi.waitFor(() => expect(persist).toHaveBeenCalled());
		expect(reader.settings.fullSyncRequested).toBe(true);
		// A restarted engine cannot see the removal, so the saved request drives the full sync.
		reader.close();
		await reader.engine.waitForIdle();
		await reader.open();
		await sync(reader);
		expect(reader.disk.text('Archive/old.md')).toBe('archived\n');
		expect(reader.settings.fullSyncRequested).toBeUndefined();
		expect(Object.keys(reader.checkpoint().files).sort()).toEqual(['Archive/old.md', 'note.md']);
	});
});
