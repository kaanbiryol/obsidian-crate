/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { reset } from 'cloudflare:test';
import { applySchema } from '../test-support/schema-test-harness';
import { handleListReminders } from './handlers/list';
import { writeCommittedMarkdownFile } from '../sync/markdown-files';
import { createVaultKeyBundle } from '@/encryption/key-bundle';
import { importEncryptionSecret } from '@/encryption/envelope';
import { importNotificationFingerprintKey } from '@/encryption/notification-keys';
import { importSealPrivateKey } from '@/encryption/seal-key';
import { sealFile } from '@/encryption/file-codec';
import { EncryptedReminderApi } from '@/pwa/reminders/encrypted-reminder-api';
import { REMINDER_IDENTITY_CONFLICT_ISSUE } from '@/reminders/core/reminder-list';
import { derivePathTagKey, PathTags } from '@/encryption/path-tags';

// The Worker index and the encrypted web app build their lists with one shared
// rule, so the same notes give the same reminders, projects and issues.
const notes: Record<string, string> = {
	'Inbox.md': '- [ ] First <!-- crate-id:first -->\n- [ ] Copy <!-- crate-id:shared -->\n- [ ] Copy again <!-- crate-id:shared -->\n',
	'Zeta.md': '- [x] Done <!-- crate-id:done -->\n',
	'apple.md': '# Apple\n',
	'work.md': '- [ ] Copy <!-- crate-id:shared -->\n- [ ] Work task <!-- crate-id:work -->\n',
	'Été.md': '- [ ] Summer task <!-- crate-id:summer -->\n',
	// Neither list reads the archive: its reminders, project and repeated identity stay out.
	'Archive/Inbox.md': '- [x] Archived <!-- crate-id:archived -->\n- [x] First again <!-- crate-id:first -->\n',
};

beforeEach(async () => {
	// The web app client reads its session through `window`, which workerd does not have.
	vi.stubGlobal('window', globalThis);
	await applySchema(env.DB);
});
afterEach(async () => { vi.unstubAllGlobals(); await reset(); });

async function listPlaintext(): Promise<unknown> {
	for (const [name, content] of Object.entries(notes)) await writeCommittedMarkdownFile(env.BUCKET, env.DB, `Reminders/${name}`, content, null);
	const response = await handleListReminders(new Request('https://worker.test/reminders/list?folderPath=Reminders'), env);
	expect(response.status).toBe(200);
	return response.json();
}

async function listEncrypted(): Promise<unknown> {
	const bundle = await createVaultKeyBundle();
	const pathTag = await derivePathTagKey(bundle.vaultId, bundle.vault), paths = new PathTags(pathTag);
	const keys = { version: 1 as const, vaultId: bundle.vaultId, generation: bundle.generation, folderPath: 'Reminders',
		wireFolder: await paths.wire('Reminders'), paths, pathTag, readingSearch: pathTag,
		vault: await importEncryptionSecret(bundle.vault), notifications: await importEncryptionSecret(bundle.notifications),
		notificationFingerprint: await importNotificationFingerprintKey(bundle.vaultId, bundle.notifications),
		seal: { keyId: bundle.seal.id, publicKey: bundle.seal.publicKey, privateKey: await importSealPrivateKey(bundle.seal) }, localState: 'unused' };
	const authority = { vaultId: keys.vaultId, scopeId: 'vault', key: keys.vault };
	const sealed = await Promise.all(Object.entries(notes).map(async ([name, content]) => {
		const path = `Reminders/${name}`;
		return { path, sealed: await sealFile({ path, content: new TextEncoder().encode(content), publicData: { version: 1, reminders: [] } }, authority) };
	}));
	// The server lists the notes by their tags, in tag order.
	const files = (await Promise.all(sealed.map(async ({ path, sealed }) => ({ path: await paths.wire(path), hash: sealed.hash, size: sealed.bytes.length, revision: sealed.hash, modified: '2026-11-22T00:00:00.000Z' }))))
		.sort((a, b) => a.path.localeCompare(b.path));
	const fetch = async (route: string, init?: RequestInit) => {
		if (route !== '/reminders/encrypted-files/download') {
			return Response.json({ files, generation: keys.generation, changeToken: '1'.repeat(32), deltaBase: `1.${'1'.repeat(32)}`, nextCursor: null });
		}
		const requested = (JSON.parse(init!.body as string) as { files: Array<{ path: string; revision: string }> }).files;
		return Response.json({ files: requested.map(({ path, revision }) => {
			const { bytes, hash } = sealed.find(note => note.sealed.hash === revision)!.sealed;
			return { path, revision, hash, size: bytes.length, content: new TextDecoder().decode(bytes) };
		}) });
	};
	const response = await new EncryptedReminderApi(keys, fetch).handle('/reminders/list?folderPath=Reminders');
	expect(response?.status).toBe(200);
	return response!.json();
}

it('lists the same reminders, projects and issues as the encrypted web app', async () => {
	const plaintext = await listPlaintext();
	expect(plaintext).toMatchObject({
		reminders: ['first', 'done', 'work', 'summer'].map(id => ({ id })),
		projects: ['apple', 'Été', 'Inbox', 'work', 'Zeta'],
		issues: [
			{ path: 'Reminders/Inbox.md', reason: REMINDER_IDENTITY_CONFLICT_ISSUE },
			{ path: 'Reminders/work.md', reason: REMINDER_IDENTITY_CONFLICT_ISSUE },
		],
	});
	expect(await listEncrypted()).toEqual(plaintext);
});
