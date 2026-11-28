import { listSharedCheckpoints, createSharedCheckpoint } from '../sync/history-checkpoints';
import { handleFileVersionPreview } from '../sync/file-versions/preview';
import { handleBatchDelete } from '../sync/batch/delete';
import { handleBatchMove } from '../sync/batch/move';
import { handleBatchUpload } from '../sync/batch/upload';
import { handleDownload, handleUpload } from '../sync/file-handlers';
import { handleCheckChanges, handleGetChanges, handleGetFileMetadata, handleGetManifest, handleSharedSettings } from '../sync/metadata-handlers';
import { handleListFileVersions, handleRestoreFileVersion } from '../sync/file-versions/handlers';
import { knownOrReadEncryptionState } from '../encryption/state';
import type { Env } from '../types';
import { maxFileBytes } from '../server/file-limit';
import { handleUploadSession } from '../sync/upload-sessions';
import { mutationAuditContext } from '../http/request-diagnostics';
import { beginInitialImport, finishInitialImport } from '../sync/import/initial-import';
import { pruneInitialImport } from '../sync/import/initial-import-prune';
import { forwardTransferRequest } from '../sync/transfer-dispatch';
import { finishInitialReminderSetup } from '../sync/import/initial-import-readiness';
import type { AuthenticatedRouteContext } from '../router';
import { TRANSFER_PATHS, wakeProjection } from '../coordinator/coordinator';

export async function handleSyncRoute(
	request: Request,
	env: Env,
	{ uploadCommitters, path, method, principal, resetGeneration, requestId, encryption }: AuthenticatedRouteContext,
): Promise<Response | null> {
	const audit = mutationAuditContext(request, principal, requestId);
	const db = env.DB;
	const bucket = env.BUCKET;
		if (path === '/sync/checkpoints' && method === 'GET') return listSharedCheckpoints(request, db);
		if (path === '/sync/checkpoints' && method === 'POST') return createSharedCheckpoint(db);
		if (path === '/sync/checkpoint' && method === 'GET') return forwardTransferRequest(request, env, TRANSFER_PATHS.historyCheckpoint);
		if (path === '/sync/checkpoint-file' && method === 'GET') return forwardTransferRequest(request, env, TRANSFER_PATHS.historyCheckpointFile);
	if (path === '/sync/import' && method === 'POST') return beginInitialImport(db, encryption ?? null, async () => {
		if (!await wakeProjection(env)) throw new Error('Unable to resume reminder setup');
	});
	if (path === '/sync/import/complete' && method === 'POST') return finishInitialImport(request, db);
	if (path === '/sync/import/readiness' && method === 'POST') return finishInitialReminderSetup(request, db);
	if (path === '/sync/import/prune' && method === 'POST') return pruneInitialImport(request, db);
	if (path === '/sync/import/upload' && (method === 'POST' || method === 'PUT')) {
		// Hashing, R2 writes and D1 publication use the existing object's CPU allowance.
		// The public Worker has already checked protocol, authorization and maintenance.
		return forwardTransferRequest(request, env, TRANSFER_PATHS.importUpload);
	}

	if (path === '/sync/check' && method === 'GET') {
		return await handleCheckChanges(request, db);
	}
	if (path === '/sync/changes' && method === 'GET') {
		return await handleGetChanges(request, db, await knownOrReadEncryptionState(db, encryption) !== null);
	}
	if (path === '/sync/manifest' && method === 'GET') {
		return await handleGetManifest(request, db);
	}
	if (path === '/sync/metadata' && method === 'POST') {
		return await handleGetFileMetadata(request, db);
	}
	if (path === '/sync/upload' && method === 'PUT') {
		return await handleUpload(request, bucket, db, uploadCommitters, encryption, resetGeneration, maxFileBytes(env));
	}
	if (__CRATE_SELF_HOSTED__ && path === '/sync/upload-session' && (method === 'POST' || method === 'PUT')) {
		return await handleUploadSession(request, bucket, db, uploadCommitters, maxFileBytes(env), await knownOrReadEncryptionState(db, encryption), resetGeneration);
	}
	if (path === '/sync/download' && method === 'GET') {
		return await handleDownload(request, bucket, db);
	}
	if (path === '/sync/batch-upload' && method === 'POST') {
		return await handleBatchUpload(request, bucket, db, uploadCommitters, encryption, resetGeneration);
	}
	if (path === '/sync/batch-download' && method === 'POST') {
		return forwardTransferRequest(request, env, TRANSFER_PATHS.batchDownload);
	}
	if (path === '/sync/batch-delete' && method === 'POST') {
		return await handleBatchDelete(request, bucket, db, audit);
	}
	if (path === '/sync/batch-move' && method === 'POST') {
		return await handleBatchMove(request, db);
	}
	if (path === '/sync/version-preview' && method === 'GET') {
		return await handleFileVersionPreview(request, bucket, db);
	}
	if (path === '/sync/versions' && method === 'GET') {
		return await handleListFileVersions(request, db);
	}
	if (path === '/sync/restore-version' && method === 'POST') {
		return await handleRestoreFileVersion(request, bucket, db);
	}
	if (path === '/settings' && (method === 'GET' || method === 'PUT')) {
		return await handleSharedSettings(request, db, await knownOrReadEncryptionState(db, encryption));
	}

	return null;
}
