import { deleteBucketObjectsOrQueue } from '../maintenance/object-cleanup';
import { checkpointStatement, fileCountStatement, publishedChangelogStatement, retainReplacedVersionStatements } from './file-publication-statements';
import { FILE_PATH_MATCH, filePathArgs, fileRevisionGuard } from './file-identity';
import { descriptorColumn, encryptionWriteGuard, prepareEncryptedFileCommit } from '../encryption/state';
import type { EncryptionServerState } from '../../../encryption/server-state';
import { finishUploadLeases, uploadLeaseGuard } from './staging/upload-leases';
import { enqueueFileProjection } from '../notifications/projection-queue';
import { readingIndexStatements } from '../reading/library-index';
import type { CommitEffects } from './commit-effects';
import type { CommitContext } from './staging/commit-context';
import { changedRows } from '../d1/db';
import { portablePathKey } from '../../../protocol/portable-path';
import { stageMarkdownFiles, type StagedMarkdownFile } from './markdown-file-staging';
import { FileVersionConflictError } from './markdown-files';
import { assertFileNamespaceAvailable, fileNamespaceGuard } from './file-namespace';
import {
	getStoredFileRow,
	NEXT_SEQ_SQL,
	type FileStorageRow,
} from './storage';

/** The replaced row, including the change that made it current. */
function getReplacedFileRow(db: D1Database, path: string): Promise<(FileStorageRow & { path: string; descriptor: string | null; liveFromSeq: number }) | null> {
	return db.prepare(`SELECT path, hash, size, storage_key AS storageKey, descriptor, live_from_seq AS liveFromSeq FROM files WHERE ${FILE_PATH_MATCH}`)
		.bind(...filePathArgs(path)).first();
}

function destinationMutation(
	db: D1Database,
	destination: StagedMarkdownFile,
	source: StagedMarkdownFile,
	encryptionState: EncryptionServerState | null,
): D1PreparedStatement {
	const destinationNamespace = fileNamespaceGuard(destination.path);
	const sourceNamespace = fileNamespaceGuard(source.path);
	const destinationLease = uploadLeaseGuard(destination.leaseId, destination.objectKey);
	const sourceLease = uploadLeaseGuard(source.leaseId, source.objectKey);
	const encryption = encryptionWriteGuard(encryptionState);
	let namespaceGuard = `${destinationNamespace.sql} AND ${sourceNamespace.sql} AND ${destinationLease.sql} AND ${sourceLease.sql} AND ${encryption.sql}`;
	const namespaceArgs = [...destinationNamespace.args, ...sourceNamespace.args, ...destinationLease.args, ...sourceLease.args, ...encryption.args];
	for (const file of [source, destination]) {
		if (file.expectedRevision) {
			const revision = fileRevisionGuard(file.path, file.expectedRevision);
			namespaceGuard += ` AND ${revision.sql}`;
			namespaceArgs.push(...revision.args);
		}
	}
	if (destination.expectedHash === null) {
		return db.prepare(`/* atomic-destination-insert */
			INSERT INTO files (path, portable_path, hash, size, modified, storage_key, descriptor, live_from_seq)
			SELECT ?, ?, ?, ?, datetime('now'), ?, ?, ${NEXT_SEQ_SQL}
			WHERE NOT EXISTS (SELECT 1 FROM files WHERE ${FILE_PATH_MATCH})
			AND EXISTS (SELECT 1 FROM files WHERE ${FILE_PATH_MATCH} AND hash = ?)
			AND ${namespaceGuard}
			ON CONFLICT(portable_path) DO NOTHING`)
			.bind(
				destination.path,
				portablePathKey(destination.path),
				destination.hash,
				destination.size,
				destination.objectKey,
				destination.descriptor ?? null,
				...filePathArgs(destination.path),
				...filePathArgs(source.path),
				source.expectedHash,
				...namespaceArgs,
			);
	}

	return db.prepare(`/* atomic-destination-update */
		UPDATE files SET hash = ?, size = ?, modified = datetime('now'), storage_key = ?, descriptor = ?, live_from_seq = ${NEXT_SEQ_SQL}
		WHERE ${FILE_PATH_MATCH} AND hash = ?
		AND EXISTS (SELECT 1 FROM files WHERE ${FILE_PATH_MATCH} AND hash = ?)
		AND ${namespaceGuard}`)
		.bind(
			destination.hash,
			destination.size,
			destination.objectKey,
			destination.descriptor ?? null,
			...filePathArgs(destination.path),
			destination.expectedHash,
			...filePathArgs(source.path),
			source.expectedHash,
			...namespaceArgs,
		);
}

function sourceMutation(
	db: D1Database,
	source: StagedMarkdownFile,
	destination: StagedMarkdownFile,
): D1PreparedStatement {
	const destinationRevision = fileRevisionGuard(destination.path, destination.objectKey);
	return db.prepare(`/* atomic-source-update */
		UPDATE files SET hash = ?, size = ?, modified = datetime('now'), storage_key = ?, descriptor = ?, live_from_seq = ${NEXT_SEQ_SQL}
		WHERE ${FILE_PATH_MATCH} AND hash = ?
		AND ${destinationRevision.sql}`)
		.bind(
			source.hash,
			source.size,
			source.objectKey,
			source.descriptor ?? null,
			...filePathArgs(source.path),
			source.expectedHash,
			...destinationRevision.args,
		);
}

export async function writeCommittedMarkdownFilePair(
	bucket: R2Bucket,
	db: D1Database,
	params: {
		source: { path: string; content: string; expectedHash: string; expectedRevision?: string };
		effects?: CommitEffects;
		destination: { path: string; content: string; expectedHash: string | null; expectedRevision?: string };
		/** Server state the caller already read under the coordinator lock. */
		context?: CommitContext;
	},
): Promise<{
	source: { hash: string; size: number };
	destination: { hash: string; size: number };
}> {
	if (params.source.path === params.destination.path) {
		throw new Error('Atomic reminder move requires two distinct files');
	}
	const { context } = params;
	const sourceEncryption = await prepareEncryptedFileCommit(db, params.source.path, params.source.content, context?.encryptionState);
	const destinationEncryption = await prepareEncryptedFileCommit(db, params.destination.path, params.destination.content, context?.encryptionState);

	const [previousSource, previousDestination] = await Promise.all([
		getReplacedFileRow(db, params.source.path),
		getReplacedFileRow(db, params.destination.path),
	]);
	// One lease names both objects. If a put fails, lease cleanup reclaims whatever was stored.
	const stagedFiles = await stageMarkdownFiles(bucket, db, [
		{ path: params.destination.path, content: params.destination.content, expectedHash: params.destination.expectedHash },
		{ path: params.source.path, content: params.source.content, expectedHash: params.source.expectedHash },
	], Boolean(sourceEncryption.state || destinationEncryption.state));

	const [destination, source] = stagedFiles as [StagedMarkdownFile, StagedMarkdownFile];
	source.expectedRevision = params.source.expectedRevision;
	destination.expectedRevision = params.destination.expectedRevision;
	source.descriptor = descriptorColumn(sourceEncryption.descriptor);
	destination.descriptor = descriptorColumn(destinationEncryption.descriptor);
	const previousVersions = [
		...(previousSource && previousSource.storageKey !== source.objectKey ? [previousSource] : []),
		...(previousDestination && previousDestination.storageKey !== destination.objectKey ? [previousDestination] : []),
	];

	// An exception may follow a committed transaction. Never reclaim those keys
	// here; the orphan sweep checks references after the uncertainty window.
	const results: unknown[] = (await db.batch([
			checkpointStatement(db),
			destinationMutation(db, destination, source, sourceEncryption.state),
			sourceMutation(db, source, destination),
			publishedChangelogStatement(db, destination),
			publishedChangelogStatement(db, source),
			...previousVersions.flatMap(previous => retainReplacedVersionStatements(db, previous, [source, destination])),
			...await enqueueFileProjection(db, source.path, source.objectKey, params.source.content, { encrypted: Boolean(sourceEncryption.state), reminderFolder: context?.reminderFolder }),
			...await enqueueFileProjection(db, destination.path, destination.objectKey, params.destination.content, { encrypted: Boolean(destinationEncryption.state), reminderFolder: context?.reminderFolder }),
			...await readingIndexStatements(db, [
				{ path: source.path, storageKey: source.objectKey, hash: source.hash, size: source.size, content: params.source.content },
				{ path: destination.path, storageKey: destination.objectKey, hash: destination.hash, size: destination.size, content: params.destination.content },
			], { policy: context?.readingPolicy, encrypted: Boolean(sourceEncryption.state || destinationEncryption.state) }),
			...(params.effects?.([source, destination].map(file => ({ path: file.path, storageKey: file.objectKey }))) ?? []),
			...fileCountStatement(db, destination.expectedHash === null ? [destination] : [], []),
			...finishUploadLeases(db, [source, destination]),
	])).slice(1);

	const destinationCommitted = changedRows(results[0]) === 1;
	const sourceCommitted = changedRows(results[1]) === 1;
	if (!destinationCommitted || !sourceCommitted) {
		if (destinationCommitted !== sourceCommitted) {
			throw new Error('Atomic reminder move committed only one file');
		}
		await deleteBucketObjectsOrQueue(bucket, db, stagedFiles.map(file => ({ storageKey: file.objectKey, path: file.path })));
		await assertFileNamespaceAvailable(db, source.path);
		await assertFileNamespaceAvailable(db, destination.path);
		const [currentSource, currentDestination] = await Promise.all([
			getStoredFileRow(db, source.path),
			getStoredFileRow(db, destination.path),
		]);
		if (currentSource?.hash !== source.expectedHash) {
			throw new FileVersionConflictError(source.path, currentSource?.hash ?? null);
		}
		throw new FileVersionConflictError(destination.path, currentDestination?.hash ?? null);
	}

	return {
		source: { hash: source.hash, size: source.size },
		destination: { hash: destination.hash, size: destination.size },
	};
}
