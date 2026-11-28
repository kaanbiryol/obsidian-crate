import { recoverRemoteMoves, type MoveContext } from '../transfer/move';
import type { SyncApiClient } from '../worker-api/client';
import type { LocalManifest } from '../manifest/manifest';
import type { SyncSettings } from '../settings';
import type { SyncWork } from '../types';
import type { EngineFileOperations } from './file-operations';
import { assertNoOpenInitialImport } from './initial-import';

const VAULT_REPLACEMENT_UNFINISHED = 'Select Sync now to finish replacing this vault with your Crate server’s contents.';

interface TransferPreflightDependencies {
	api: Pick<SyncApiClient, 'refreshFileLimit' | 'initialImport' | 'getManifest'>;
	files: Pick<EngineFileOperations, 'recoverUploads'>;
	localManifest: Pick<LocalManifest, 'getEntry' | 'getInitialImportToken'>;
	getSettings: () => Pick<SyncSettings, 'replaceVault'>;
	moveContext: () => MoveContext;
	canMoveRemoteFiles: () => boolean;
	reportWork: (work: SyncWork) => void;
}

export interface TransferPreflight {
	/** Replays interrupted uploads before any path is planned, reporting recovery progress.
	 * Every upload path recovers first, so none runs before a confirmed replacement. */
	recoverUploads: () => Promise<void>;
	/** Runs before a queue flush or a targeted reconciliation transfers anything. The local
	 * replacement check comes first, so no server request runs before it passes. */
	beforeTargetedTransfer: (options: { recover: boolean }) => Promise<void>;
}

/** The checks and recovery every transfer runs before it plans or sends anything. */
export function createTransferPreflight(d: TransferPreflightDependencies): TransferPreflight {
	const assertNoVaultReplacement = (): void => {
		if (d.getSettings().replaceVault) throw new Error(VAULT_REPLACEMENT_UNFINISHED);
	};
	const replayUploads = async (): Promise<void> => {
		await d.api.refreshFileLimit();
		await d.files.recoverUploads((current, total) => d.reportWork({ phase: 'recovering', current, total }));
		await recoverRemoteMoves(d.moveContext(), d.canMoveRemoteFiles());
	};
	return {
		recoverUploads: () => {
			assertNoVaultReplacement();
			return replayUploads();
		},
		beforeTargetedTransfer: async ({ recover }) => {
			assertNoVaultReplacement();
			await assertNoOpenInitialImport(d.api, d.localManifest);
			if (recover) await replayUploads();
		},
	};
}
