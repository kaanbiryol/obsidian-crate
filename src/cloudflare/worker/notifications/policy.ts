import { validateReadingFolder } from '@/reading/settings';
import { FILE_FOLDER_MATCH, fileFolderArgs } from '../sync/file-identity';
import type { NotificationPolicy } from '../../../protocol/notification-policy';
import { changedRows } from '../d1/db';
import { corsResponse } from '../http/cors';
import { parseJsonObject } from '../http/request-validation';
import { parseFolderPath } from '../reminders/requests';
import { knownOrReadEncryptionState, readEncryptionState } from '../encryption/state';
import { folderLabelIssue, readFolderLabel, saveFolderLabel } from '../encryption/folder-labels';
import type { EncryptionServerState } from '../../../encryption/server-state';
import { REMINDER_CACHE_PARSER_VERSION } from '../reminders/cache/types';

const FOLDER_SCOPED_TABLES = ['auth_tokens', 'push_subscriptions'] as const;

/** Columns of `notification_policy` as `notificationPolicyFromRow` reads them. */
export const NOTIFICATION_POLICY_COLUMNS = 'enabled, folder_path, timezone, all_day_time, revision';
export interface NotificationPolicyRow { enabled: number | null; folder_path: string | null; timezone: string | null; all_day_time: string | null; revision: string | null }

/** A missing row, or a LEFT JOIN that found none, is no policy. */
export function notificationPolicyFromRow(row: NotificationPolicyRow | null): NotificationPolicy | null {
	return row?.revision != null ? { enabled: row.enabled !== 0, folderPath: row.folder_path!, timezone: row.timezone!, allDayTime: row.all_day_time, revision: row.revision } : null;
}

export async function getNotificationPolicy(db: D1Database): Promise<NotificationPolicy | null> {
	return notificationPolicyFromRow(await db.prepare(`SELECT ${NOTIFICATION_POLICY_COLUMNS} FROM notification_policy WHERE id = 1`)
		.first<NotificationPolicyRow>());
}

/** For clients: an encrypted vault's policy also carries the folder's sealed name. */
async function labelledNotificationPolicy(db: D1Database, encryption: EncryptionServerState | null): Promise<NotificationPolicy | null> {
	const policy = await getNotificationPolicy(db);
	const label = policy && encryption ? await readFolderLabel(db, policy.folderPath) : null;
	return policy && label ? { ...policy, folderLabel: label } : policy;
}

/** `loaded` is the encryption state authentication returned; a change reads it again. */
export async function handleNotificationPolicy(request: Request, db: D1Database, loaded?: EncryptionServerState | null): Promise<Response> {
	if (request.method === 'GET') return corsResponse({ policy: await labelledNotificationPolicy(db, await knownOrReadEncryptionState(db, loaded)) });
	const parsed = await parseJsonObject(request);
	if (!parsed.ok) return parsed.response;
	const { timezone, allDayTime, expectedRevision, enabled = true } = parsed.value;
	const folder = parseFolderPath(parsed.value.folderPath);
	if (typeof enabled !== 'boolean' || !folder || typeof timezone !== 'string' || !(allDayTime === null || typeof allDayTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(allDayTime))) {
		return corsResponse({ error: 'Valid folderPath, timezone and allDayTime required' }, 400);
	}
	try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { return corsResponse({ error: 'Invalid timezone' }, 400); }
	const encryption = await readEncryptionState(db);
	const labelIssue = folderLabelIssue(encryption, folder, parsed.value.folderLabel);
	if (labelIssue) return corsResponse({ error: labelIssue }, 428);
	const reading = await db.prepare('SELECT folder_path FROM reading_policy WHERE id=1').first<{ folder_path: string }>();
	if (reading) { try { validateReadingFolder(reading.folder_path, folder); } catch { return corsResponse({ error: 'Choose separate Reading and reminders folders.' }, 400); } }
	const revision = crypto.randomUUID();
	const mutation = request.method === 'POST'
		? db.prepare('INSERT INTO notification_policy (id, folder_path, timezone, all_day_time, revision, enabled) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').bind(folder, timezone, allDayTime, revision, enabled ? 1 : 0)
		: db.prepare('UPDATE notification_policy SET folder_path = ?, timezone = ?, all_day_time = ?, revision = ?, enabled = ? WHERE id = 1 AND revision = ?').bind(folder, timezone, allDayTime, revision, enabled ? 1 : 0, typeof expectedRevision === 'string' ? expectedRevision : '');
	// Web app sessions, their push subscriptions and unused setup links follow a
	// changed folder. These run first, while the policy still names the old one.
	const previous = '(SELECT folder_path FROM notification_policy WHERE id = 1 AND revision = ?)';
	const expected = typeof expectedRevision === 'string' ? expectedRevision : '';
	// Within one folder, a note verified by this parser with no reminder sources projects
	// nothing under any timezone, all-day time or toggle, so it needs no job. A changed
	// folder queues every note. A policy that changed since this read fails the update below.
	const prior = request.method === 'PUT' ? await getNotificationPolicy(db) : null;
	const sameFolder = prior?.revision === expected && prior.folderPath === folder;
	const withoutSources = sameFolder ? `AND NOT EXISTS (SELECT 1 FROM reminder_source_state s WHERE s.file_path = files.path
          AND s.file_revision = files.storage_key AND s.verified = 1 AND s.parser_version = ?
          AND NOT EXISTS (SELECT 1 FROM reminder_sources r WHERE r.file_path = files.path))` : '';
	const follow = request.method === 'PUT' ? [...FOLDER_SCOPED_TABLES.map(table => db.prepare(`UPDATE ${table} SET folder_path = ?
    WHERE folder_path = ${previous} AND folder_path != ?
      ${table === 'auth_tokens' ? "AND scope = 'reminders'" : ''}`).bind(folder, expected, folder)),
	db.prepare(`UPDATE grants SET payload = json_set(payload, '$.folderPath', ?) WHERE kind = 'web_enrollment'
    AND json_extract(payload, '$.folderPath') = ${previous} AND json_extract(payload, '$.folderPath') != ?`).bind(folder, expected, folder)] : [];
	const results = await db.batch([...follow, mutation,
		...(encryption ? [saveFolderLabel(db, folder, parsed.value.folderLabel as string)] : []),
		db.prepare('DELETE FROM notification_file_retries WHERE EXISTS (SELECT 1 FROM notification_policy WHERE revision = ?)').bind(revision),
		// Every note in the folder that may hold reminders and every projected file, each written
		// once. Projection rows carry no policy revision: this job is what withholds their authority.
		db.prepare(`INSERT INTO notification_projection_jobs (path, job_token)
      SELECT path, ? FROM (SELECT path FROM files WHERE ${FILE_FOLDER_MATCH} AND lower(path) LIKE '%.md' ${withoutSources}
        UNION SELECT file_path FROM reminder_projections WHERE file_path IS NOT NULL)
      WHERE EXISTS (SELECT 1 FROM notification_policy WHERE revision = ?)
      ON CONFLICT(path) DO UPDATE SET job_token = excluded.job_token, last_error = NULL`)
			.bind(revision, ...fileFolderArgs(folder), ...(sameFolder ? [REMINDER_CACHE_PARSER_VERSION] : []), revision),
		db.prepare(`DELETE FROM maintenance_state WHERE key LIKE 'reminder_source_scan_%'
      AND EXISTS (SELECT 1 FROM notification_policy WHERE revision = ?)`).bind(revision),
	]);
	if (request.method === 'PUT' && changedRows(results[follow.length]) !== 1) return corsResponse({ error: 'Notification settings changed on another device. Refresh before saving.' }, 409);
	return corsResponse({ policy: await labelledNotificationPolicy(db, encryption) });
}
