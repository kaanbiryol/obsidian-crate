import { deleteBucketObjectsOrQueue } from '../maintenance/object-cleanup';
import { checkpointStatement, deletedFileStatements, publishedChangelogStatement } from './file-publication-statements';
import { FILE_PATH_MATCH, filePathArgs, fileRevisionGuard } from './file-identity';
import { descriptorColumn, encryptionWriteGuard, prepareEncryptedFileCommit } from '../encryption/state';
import { finishUploadLeases, uploadLeaseGuard } from './staging/upload-leases';
import { enqueueFileProjection } from '../notifications/projection-queue';
import { readingIndexStatements } from '../reading/library-index';
import type { CommitEffects } from './commit-effects';
import type { CommitContext } from './staging/commit-context';
import { changedRows } from '../d1/db';
import { portablePathKey } from '../../../protocol/portable-path';
import { stageMarkdownFile } from './markdown-file-staging';
import { FileVersionConflictError } from './markdown-files';
import { assertFileNamespaceAvailable, fileNamespaceGuard } from './file-namespace';
import type { FileDeletionReceipt } from './file-delete-audit';
import type { MutationAuditContext } from '../http/request-diagnostics';
import { getStoredFileRow, NEXT_SEQ_SQL } from './storage';

/** Publish `content` at a new path and delete the exact source revision in one
 * transaction, so a rename never leaves both files or neither. */
export async function writeCommittedMarkdownMove(
	bucket: R2Bucket,
	db: D1Database,
	params: {
		source: { path: string; expectedHash: string; expectedRevision: string };
		destination: { path: string; content: string };
		effects?: CommitEffects;
		audit?: MutationAuditContext;
		/** Server state the caller already read under the coordinator lock. */
		context?: CommitContext;
	},
): Promise<{ hash: string; size: number; revision: string; deletion: FileDeletionReceipt }> {
	const { source, context } = params;
	if (portablePathKey(source.path) === portablePathKey(params.destination.path)) throw new Error('A move requires two distinct paths');
	const encryption = await prepareEncryptedFileCommit(db, params.destination.path, params.destination.content, context?.encryptionState);
	const destination = await stageMarkdownFile(bucket, db, params.destination.path, params.destination.content, null, Boolean(encryption.state));
	const audit = params.audit ?? { requestId: crypto.randomUUID(), deviceId: null, clientSession: null, operationId: null };
	const deletion = `__crate__/deletions/${crypto.randomUUID()}`;
	const descriptor = descriptorColumn(encryption.descriptor);
	const namespace = fileNamespaceGuard(destination.path), lease = uploadLeaseGuard(destination.leaseId, destination.objectKey), guard = encryptionWriteGuard(encryption.state);
	const sourceMatch = `${FILE_PATH_MATCH} AND hash = ? AND storage_key = ?`;
	const sourceArgs = [...filePathArgs(source.path), source.expectedHash, source.expectedRevision];
	const published = fileRevisionGuard(destination.path, destination.objectKey);
	// Every source statement requires the new revision, so it only runs after the insert.
	const sourceStatement = (sql: string, ...args: unknown[]) => db.prepare(`${sql} WHERE ${sourceMatch} AND ${published.sql}`).bind(...args, ...sourceArgs, ...published.args);
	// The move adds and removes one file each, so the file count stays.
	const beforeDelete = [
		checkpointStatement(db),
		db.prepare(`INSERT INTO files (path, portable_path, hash, size, modified, storage_key, descriptor, live_from_seq)
			SELECT ?, ?, ?, ?, datetime('now'), ?, ?, ${NEXT_SEQ_SQL}
			WHERE EXISTS (SELECT 1 FROM files WHERE ${sourceMatch}) AND ${namespace.sql} AND ${lease.sql} AND ${guard.sql}
			ON CONFLICT(portable_path) DO NOTHING`)
			.bind(destination.path, portablePathKey(destination.path), destination.hash, destination.size, destination.objectKey, descriptor,
				...sourceArgs, ...namespace.args, ...lease.args, ...guard.args),
		publishedChangelogStatement(db, { ...destination, descriptor }),
		...await enqueueFileProjection(db, destination.path, destination.objectKey, params.destination.content, { encrypted: Boolean(encryption.state), reminderFolder: context?.reminderFolder }),
		...finishUploadLeases(db, [destination]),
		...deletedFileStatements(db, `${sourceMatch} AND ${published.sql}`, [...sourceArgs, ...published.args], deletion, audit.requestId),
	];
	const results: unknown[] = await db.batch([
		...beforeDelete,
		sourceStatement('DELETE FROM files'),
		...await enqueueFileProjection(db, source.path, null, null, { reminderFolder: context?.reminderFolder }),
		...await readingIndexStatements(db, [{ path: source.path, storageKey: null },
			{ path: destination.path, storageKey: destination.objectKey, hash: destination.hash, size: destination.size, content: params.destination.content }],
			{ policy: context?.readingPolicy, encrypted: Boolean(encryption.state) }),
		...(params.effects?.([{ path: destination.path, storageKey: destination.objectKey }]) ?? []),
	]);
	const inserted = changedRows(results[1]) === 1, removed = changedRows(results[beforeDelete.length]) === 1;
	if (inserted !== removed) throw new Error('A move committed only one file');
	if (!inserted) {
		await deleteBucketObjectsOrQueue(bucket, db, [{ storageKey: destination.objectKey, path: destination.path }]);
		await assertFileNamespaceAvailable(db, destination.path);
		const current = await getStoredFileRow(db, source.path);
		if (current?.hash !== source.expectedHash || current.storageKey !== source.expectedRevision) throw new FileVersionConflictError(source.path, current?.hash ?? null);
		throw new FileVersionConflictError(destination.path, (await getStoredFileRow(db, destination.path))?.hash ?? null);
	}
	return { hash: destination.hash, size: destination.size, revision: destination.objectKey,
		deletion: { revision: deletion, consumedRevision: source.expectedRevision, deleteRequestId: audit.requestId } };
}
