import { validateReadingFolder } from '@/reading/settings';
import type { AuthPrincipal } from '../auth/authenticate';
import { policy, authority, canPrepareReadingHandoff, ReadingError, readingResponse } from './common';
import type { ReadingPolicy } from '@/protocol/reading-policy';
import { isSha256Hex } from '@/platform/validation';
import { sha256Hex } from '@/platform/sha256';
import { createRandomHexToken } from '@/platform/random-hex';
import { readEncryptionState } from '../encryption/state';
import type { EncryptionServerState } from '../../../encryption/server-state';
import { folderLabelIssue, readFolderLabel, saveFolderLabel } from '../encryption/folder-labels';
import { MAX_JOB_ATTEMPTS } from './extraction/jobs';
import { readingIndexScope } from './library-index';
import { FILE_FOLDER_MATCH, fileFolderArgs } from '../sync/file-identity';

export async function updatePolicy(db: D1Database, body: Record<string, unknown>) {
	const existing = await policy(db);
	if ((body.revision ?? null) !== (existing?.revision ?? null)) throw new ReadingError('Reading settings changed on another device. Refresh them first.', 409);
	if (typeof body.enabled !== 'boolean' || typeof body.folderPath !== 'string') throw new ReadingError('Choose a Reading folder and enabled state.');
	const encryption = await readEncryptionState(db);
	const labelIssue = folderLabelIssue(encryption, body.folderPath, body.folderLabel);
	if (labelIssue) throw new ReadingError(labelIssue, 428);
	const reminders = await db.prepare('SELECT folder_path FROM notification_policy WHERE id=1').first<{ folder_path: string }>();
	let folder: string;
	try { folder = validateReadingFolder(body.folderPath, reminders?.folder_path); }
	catch (error) { throw new ReadingError(error instanceof Error ? error.message : 'Choose a valid Reading folder.'); }
	if (existing && folder !== existing.folder_path) {
		// Exhausted jobs only retry a bookmark in the old folder; the new generation deletes them.
		if (existing.enabled || body.enabled || await db.prepare(`SELECT 1 FROM reading_jobs WHERE attempts < ${MAX_JOB_ATTEMPTS} UNION ALL SELECT 1 FROM reading_captures LIMIT 1`).first()) throw new ReadingError('Let pending extraction finish, then turn off article fetching before changing its folder.', 409);
	}
	const current: ReadingPolicy = { enabled: Number(body.enabled), folder_path: folder,
		generation: existing && existing.folder_path === folder ? existing.generation : crypto.randomUUID(), revision: crypto.randomUUID() };
	await db.batch([db.prepare(`INSERT INTO reading_policy(id, enabled, folder_path, generation, revision) VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, folder_path=excluded.folder_path, generation=excluded.generation, revision=excluded.revision,
      epoch=reading_policy.epoch + 1`)
		.bind(current.enabled, folder, current.generation, current.revision),
		// Jobs extract into the folder of their generation, so a new one drops the old one's.
		db.prepare('DELETE FROM reading_jobs WHERE generation != ?').bind(current.generation),
		// A new folder with no files needs no build: every commit maintains its index, so the
		// first read never rebuilds the rows those commits wrote. Rows of the previous folder are
		// removed first.
		...(existing?.generation === current.generation ? [] : [db.prepare(`UPDATE reading_policy SET index_scope = ?,
        index_cursor = CASE WHEN EXISTS (SELECT 1 FROM reading_items) THEN 'rows:0' END
      WHERE id = 1 AND NOT EXISTS (SELECT 1 FROM files WHERE ${FILE_FOLDER_MATCH})`).bind(readingIndexScope(current), ...fileFolderArgs(folder))]),
		...(encryption ? [saveFolderLabel(db, folder, body.folderLabel as string)] : [])]);
	return readingResponse({ policy: await labelledPolicy(db, current, encryption) });
}

/** Encrypted vaults store the folder by its tag; the label carries its sealed name. */
export async function labelledPolicy(db: D1Database, current: ReadingPolicy | null, encryption: EncryptionServerState | null): Promise<ReadingPolicy | null> {
	const label = current && encryption ? await readFolderLabel(db, current.folder_path) : null;
	return current && label ? { ...current, folder_label: label } : current;
}
export async function prepareHandoff(db: D1Database, principal: AuthPrincipal, body: Record<string, unknown>, origin: string) {
	if (!canPrepareReadingHandoff(principal.scope)) throw new ReadingError('Reading access is required.', 403);
	const current = await authority(db, principal);
	// The Shortcut persists this exact prepared operation in the capability. Reopening it is an exact retry.
	const prepared = await shortcutCapture(body);
	const token = createRandomHexToken(), expiresAt = Date.now() + 5 * 60_000;
	await db.prepare("INSERT INTO grants(kind, key, payload, expires_at) VALUES ('reading_handoff', ?, json_object('principal', ?, 'generation', ?, 'body', json(?)), ?)")
		.bind(await sha256Hex(token), principal.tokenId, current.generation, JSON.stringify(prepared), expiresAt).run();
	return readingResponse({ launchUrl: `${origin}/notifications/save-reading#${token}`, expiresAt });
}
/** A shared link as a capture body. A retry gets a new operation; saving a link
 * that is already saved returns its existing item. */
export async function shortcutCapture(body: Record<string, unknown>): Promise<Record<string, unknown>> {
	const { MAX_READING_TITLE_LENGTH, readingUrl } = await import('@/reading/core/model');
	const { createReminderOperationId } = await import('@/protocol/reminder-operation');
	let url: string;
	try { url = readingUrl(body.url); } catch { throw new ReadingError('Share a complete HTTP or HTTPS link.'); }
	return { url, ...(typeof body.title === 'string' ? { title: body.title.slice(0, MAX_READING_TITLE_LENGTH) } : {}),
		operationId: createReminderOperationId(Math.floor(Date.now() / 86400_000)) };
}
export async function handoffAuthority(db: D1Database, request: Request) {
	const token = request.headers.get('X-Crate-Capture') ?? '';
	if (!isSha256Hex(token)) throw new ReadingError('This save link is missing. Share the article again.', 401);
	const row = await db.prepare(`SELECT json_extract(h.payload, '$.body') AS body, json_extract(h.payload, '$.generation') AS generation,
    a.id, a.scope, a.folder_path, a.reading_generation FROM grants h
    JOIN auth_tokens a ON a.id=json_extract(h.payload, '$.principal') WHERE h.kind='reading_handoff' AND h.key=? AND h.expires_at>? AND (a.expires_at IS NULL OR a.expires_at>?)`)
		.bind(await sha256Hex(token), Date.now(), Date.now()).first<{ body: string; generation: string; id: string; scope: string; folder_path: string; reading_generation: string }>();
	if (!row || !canPrepareReadingHandoff(row.scope)) throw new ReadingError('This save link expired or its access was revoked. Share the article again.', 410);
	const principal: AuthPrincipal = { tokenId: row.id, scope: row.scope, folderPath: row.folder_path, readingGeneration: row.reading_generation };
	const current = await authority(db, principal);
	if (current.generation !== row.generation) throw new ReadingError('Reading settings changed. Share the article again.', 410);
	return { principal, current, body: JSON.parse(row.body) as Record<string, unknown> };
}
