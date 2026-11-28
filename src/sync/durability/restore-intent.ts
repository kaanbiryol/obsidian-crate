import { isRecord, isSha256Hex } from '../../platform/validation';
import { reminderOperationDay } from '../../protocol/reminder-operation';
import { isSyncRevision } from '../../protocol/sync-validation';
import type { RemoteFileVersion, RestoreFileRequest } from '../../protocol/sync-types';
import { parseFileVersions } from '../worker-api/file-versions-contract';
import { isWirePath } from '../../protocol/encrypted-path';

export interface RestoreIntent {
	request: RestoreFileRequest;
	version: RemoteFileVersion;
	phase: 'pending' | 'committed';
	/** `path` is the server path the restore request names. */
	encryptedWire?: { vaultId: string; generation: number; path: string; expectedHash: string | null; restoredHash: string };
}

export function parseRestoreIntents(value: unknown): RestoreIntent[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error('Invalid saved restores. Preserve the sync checkpoint before recovery.');
	const ids = new Set<string>();
	const keys = new Set<string>();
	return value.map((entry: unknown) => {
		if (!isRecord(entry) || !isRecord(entry.request) || (entry.phase !== 'pending' && entry.phase !== 'committed')) throw new Error('Invalid saved restore');
		const request = entry.request;
		const version = parseFileVersions({ versions: [entry.version], hasMore: false }).versions[0]!;
		if (typeof request.operationId !== 'string' || reminderOperationDay(request.operationId) === null
			|| request.path !== version.path || request.storageKey !== version.storage_key
			|| (request.expectedHash !== null && !isSha256Hex(request.expectedHash))
			|| (request.expectedHash === null ? request.expectedRevision !== null : !isSyncRevision(request.expectedRevision))
			|| ids.has(request.operationId) || keys.has(version.storage_key)) throw new Error('Invalid saved restore precondition');
		ids.add(request.operationId); keys.add(version.storage_key);
		const wire = entry.encryptedWire;
		if (wire !== undefined && (!isRecord(wire) || typeof wire.vaultId !== 'string' || !wire.vaultId
			|| typeof wire.generation !== 'number' || !Number.isSafeInteger(wire.generation) || wire.generation < 1
			|| typeof wire.path !== 'string' || !isWirePath(wire.path) || !isSha256Hex(wire.restoredHash) || (wire.expectedHash !== null && !isSha256Hex(wire.expectedHash))
			|| (wire.expectedHash === null) !== (request.expectedHash === null))) throw new Error('Invalid encrypted restore journal');
		return { version, phase: entry.phase, request: {
			operationId: request.operationId, path: version.path, storageKey: version.storage_key,
			expectedHash: request.expectedHash, expectedRevision: request.expectedRevision as string | null,
		}, ...(wire === undefined ? {} : { encryptedWire: wire as RestoreIntent['encryptedWire'] }) };
	});
}
