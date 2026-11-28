import type { MoveRemoteFiles } from '../transfer/move';
import type { PlannedContent } from './planned-content';
import type { TAbstractFile, Vault } from "obsidian";
import type { ChangelogEntry, FileEntry, MutationFailure } from '../../protocol/sync-types';
import type { SyncIssue, SyncResult, SyncWork } from '../types';
import type { PreparedUpload } from '../transfer/types';
import type { DownloadRequest } from '../transfer/download';
import type { DiffApplyOutcome } from '../transfer/types';
import type { PendingKey } from '../pending/pending-change';
import type { UploadPreparedFilesOptions } from '../transfer/upload';
import type { VaultFile } from '../local/file-discovery';
import type { InitialConfigPull } from '../manifest/initial-config-pull-state';
import type { LocalManifestView } from '../manifest/manifest';
import type { SyncSettings } from '../settings';

/** What reconciliation decided for one path. */
interface ReconcileDecisionBase {
	path: string;
	remoteRevision?: string;
}

export type FileDiff =
	| (ReconcileDecisionBase & {
		action: 'upload';
		localHash: string;
		remoteHash?: string;
		cause: 'local-created' | 'local-edited' | 'remote-deleted';
	})
	| (ReconcileDecisionBase & {
		action: 'download';
		localHash?: string;
		remoteHash: string;
		cause: 'remote-created' | 'remote-edited' | 'local-deleted';
	})
	| (ReconcileDecisionBase & {
		action: 'conflict';
		localHash: string;
		remoteHash: string;
		cause: 'concurrent-create' | 'concurrent-edit';
	})
	| (ReconcileDecisionBase & {
		action: 'delete';
		remoteHash: string;
		cause: 'local-deleted';
	})
	| (ReconcileDecisionBase & {
		action: 'delete-local';
		localHash: string;
		cause: 'remote-deleted';
	});

export type UploadDiff = Extract<FileDiff, { action: 'upload' }>;
export type DownloadDiff = Extract<FileDiff, { action: 'download' }>;
export type ConflictDiff = Extract<FileDiff, { action: 'conflict' }>;

/** The server files one plan reconciles against, and the changelog cursor they match. */
export interface RemoteManifest {
	files: Record<string, FileEntry>;
	lastSeq?: number;
}

interface PlannerManifest {
	getEntry(path: string): Readonly<FileEntry> | undefined;
	getAllPaths(): string[];
	getManifest(): LocalManifestView;
	setEntry(path: string, entry: FileEntry): void;
	removeEntry(path: string): void;
	save(): Promise<void>;
	/** Where a file renamed since its last acknowledged upload now lives. */
	renameDestination?(path: string): string | undefined;
}

interface PlannerApi {
	getChanges(since: number): Promise<{
		changes: ChangelogEntry[];
		lastSeq: number;
		hasMore: boolean;
		cursorExpired?: boolean;
		/** Where the next page starts when filtering left out entries; defaults to the last change. */
		nextSince?: number;
	}>;
	downloadFile(path: string): Promise<{ content: ArrayBuffer; contentType: string; size: number; hash: string; revision?: string }>;
	batchDelete(paths: string[], expectedHashes?: Record<string, string>, expectedRevisions?: Record<string, string>): Promise<{
		success: boolean;
		deleted: string[];
		errors?: MutationFailure[];
	}>;
}

export interface LocalChangeScan {
	changes: Array<{ path: string; hash: string }>;
	discoveredPaths: ReadonlySet<string>;
	/** Local files left out of sync, such as those over the size limit. */
	skipped?: SyncIssue[];
}

export interface LocalDiffPlannerContext {
	signal: AbortSignal;
	pendingKeys?: ReadonlySet<string>;
	plannedContent?: PlannedContent;
	vault: Vault;
	localManifest: PlannerManifest;
	shouldIgnore(path: string): boolean;
	verifyContent(files: VaultFile[]): Promise<boolean>;
	runConcurrent<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]>;
	/** Whether uploads are encrypted, which limits how deep a synced file can be. */
	encrypted(): boolean;
	/** The largest file this device syncs with its server. */
	maxFileBytes(): number;
}

export interface IncrementalSyncPlannerContext {
	reportWork?(work: SyncWork): void;
	signal: AbortSignal;
	settings: Readonly<Pick<SyncSettings, 'lastSeq'>>;
	setLastSeq(value: number): void;
	/** Saves sync settings now, such as a cursor reset that must survive a restart mid-sync. */
	persistSettings?(): Promise<void>;
	vault: Vault;
	fileManager: {
		trashFile(file: TAbstractFile): Promise<void>;
	};
	/** The engine's journaled file operations. */
	files: PlannerApi;
	localManifest: PlannerManifest;
	shouldIgnore(path: string): boolean;
	getLocalChanges(onUnchanged?: (path: string) => void): Promise<LocalChangeScan>;
	getLocalDeletes(discoveredPaths: ReadonlySet<string>): Promise<string[]>;
	/** Publishes the downloading phase itself. */
	parallelDownloadAndSaveFiles(requests: DownloadRequest[], result: SyncResult, onProcessed?: () => void, onFailure?: (failure: MutationFailure) => void): Promise<void>;
	/** Moves an unchanged local file to a remote rename's new path; false when it cannot. */
	moveUnchangedLocalFile?(from: string, to: string, expectedHash: string, revision?: string): Promise<boolean>;
	/** Moves local renames of unchanged files on the server; returns those it did not move. */
	moveRemoteFiles?: MoveRemoteFiles;
	canMoveRemoteFiles?(): boolean;
	processDiff(
		diff: FileDiff,
		localFiles: Record<string, FileEntry>,
		result: SyncResult,
	): Promise<DiffApplyOutcome>;
	prepareUploadFromPath(path: string): Promise<PreparedUpload | null>;
	uploadPreparedFiles(
		prepared: PreparedUpload[],
		result: SyncResult,
		options: UploadPreparedFilesOptions,
	): Promise<void>;
	reconcileVersionConflicts(keys: PendingKey[], result: SyncResult): Promise<void>;
	/** Paths whose incoming version is saved for review. */
	awaitingReviewPaths?(): string[];
	/** Paths an earlier sync left unchecked, whose remote changes the cursor may be past. */
	heldRecheckPaths?(): readonly string[];
	getRemoteEntries(paths: string[]): Promise<Record<string, FileEntry>>;
	/** The largest file this device syncs with its server. */
	maxFileBytes(): number;
}

export interface FullSyncPlannerContext {
	initialConfigPull?: {
		firstSync: boolean;
		get(): InitialConfigPull | undefined;
		save(state: InitialConfigPull): Promise<void>;
	};
	signal: AbortSignal;
	plannedContent?: PlannedContent;
	vault: Vault;
	localManifest: PlannerManifest;
	shouldIgnore(path: string): boolean;
	/** Paths this sync leaves alone at the user's request. `shouldIgnore` skips them too,
	 * but their baselines stay, since the planner never read their local files. */
	isHeld?(path: string): boolean;
	runConcurrent<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]>;
	/** Whether uploads are encrypted, which limits how deep a synced file can be. */
	encrypted(): boolean;
	/** The largest file this device syncs with its server. */
	maxFileBytes(): number;
}

export interface FullSyncPlan {
	issues?: import('../types').SyncIssue[];
	localFiles: Record<string, FileEntry>;
	diffs: FileDiff[];
	uploadDiffs: UploadDiff[];
	downloadDiffs: DownloadDiff[];
	remainingDiffs: FileDiff[];
}
