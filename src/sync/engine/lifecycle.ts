import type { SyncResult, SyncState } from '../types';
import { createAbortError, isAbortError } from '../abort';
import { retryWithBackoff, runConcurrentTasks } from '../concurrency';
import { createLogger } from '../logger';
import { errorMessage } from '../../platform/logger';

const logger = createLogger('SyncEngine');

const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1000;
const MAX_CHECK_BACKOFF_MULTIPLIER = 32;
// Local-only content checks while automatic sync is off (the default interval).
export const LOCAL_CONTENT_CHECK_INTERVAL_MS = 300_000;

export interface SyncEngineLifecycleDependencies {
	automaticSyncEnabled?(): boolean;
	apiConfigured(): boolean;
	getStatus(): SyncState['status'];
	getSyncIntervalSeconds(): number;
	getLastSeq(): number;
	getQueuedKeyCount(): number;
	/** A standard sync must compare the whole server inventory, as after a removed exclusion. */
	fullSyncRequested?(): boolean;
	/** `verifyContent: false` compares metadata only. */
	hasLocalFileChanges(verifyContent?: boolean): Promise<boolean>;
	/** Advance the rotating content check without network access. */
	verifyLocalContent?(): Promise<void>;
	/** Seconds between server checks that never sync, while automatic sync is off; 0 is off. */
	getManualCheckSeconds?(): number;
	manualCheckDue?(): void;
	checkForChanges(lastSeq: number): Promise<{ hasChanges: boolean; cursorExpired?: boolean }>;
	sync(): Promise<SyncResult>;
	onCheckSuccess(): void;
	onCheckFailure(error: unknown): void;
}

export class SyncEngineLifecycle {
	private syncInterval: ReturnType<typeof setInterval> | null = null;
	private manualCheckInterval: ReturnType<typeof setInterval> | null = null;
	private abortController = new AbortController();
	private consecutiveCheckFailures = 0;
	private lastCheckAttempt = 0;
	private checking = false;

	constructor(private dependencies: SyncEngineLifecycleDependencies) {}

	get abortSignal(): AbortSignal {
		return this.abortController.signal;
	}

	get checkFailureCount(): number {
		return this.consecutiveCheckFailures;
	}

	startPeriodicSync(): void {
		this.stopPeriodicSync();
		if (this.abortSignal.aborted) return;
		const syncIntervalSeconds = this.dependencies.getSyncIntervalSeconds();
		if (syncIntervalSeconds > 0) {
			this.syncInterval = setInterval(
				() => { void this.periodicCheck(); },
				syncIntervalSeconds * 1000,
			);
			return;
		}
		if (this.dependencies.automaticSyncEnabled?.() !== false) return;
		if (this.dependencies.verifyLocalContent) {
			this.syncInterval = setInterval(() => { void this.localContentCheck(); }, LOCAL_CONTENT_CHECK_INTERVAL_MS);
		}
		const manualCheckSeconds = this.dependencies.getManualCheckSeconds?.() ?? 0;
		if (manualCheckSeconds > 0 && this.dependencies.manualCheckDue) {
			this.manualCheckInterval = setInterval(() => this.dependencies.manualCheckDue?.(), manualCheckSeconds * 1000);
		}
	}

	private async localContentCheck(): Promise<void> {
		if (this.abortSignal.aborted || this.checking) return;
		this.checking = true;
		try { await this.dependencies.verifyLocalContent?.(); }
		catch (error) { if (!isAbortError(error)) logger.warn('Local content check failed:', errorMessage(error)); }
		finally { this.checking = false; }
	}

	settingsChanged(): void {
		this.consecutiveCheckFailures = 0;
		this.lastCheckAttempt = 0;
		this.startPeriodicSync();
	}

	async runConcurrent<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
		return runConcurrentTasks(tasks, concurrency, this.abortSignal);
	}

	async retryWithBackoff<T>(fn: () => Promise<T>): Promise<T> {
		return retryWithBackoff(fn, {
			maxRetries: MAX_RETRIES,
			baseDelayMs: RETRY_BASE_DELAY_MS,
			signal: this.abortSignal,
		});
	}

	destroy(): void {
		this.abortController.abort(createAbortError('Sync engine destroyed'));
		this.stopPeriodicSync();
	}

	async periodicCheck(): Promise<void> {
		if (this.abortSignal.aborted || this.checking) return;
		this.checking = true;
		try { await this.runPeriodicCheck(); } finally { this.checking = false; }
	}

	private async runPeriodicCheck(): Promise<void> {
		const dependencies = this.dependencies;
		if (dependencies.getStatus() === 'syncing' || dependencies.automaticSyncEnabled?.() === false) return;
		if (!dependencies.apiConfigured()) return;

		if (this.consecutiveCheckFailures > 0) {
			const multiplier = Math.min(
				2 ** (this.consecutiveCheckFailures - 1),
				MAX_CHECK_BACKOFF_MULTIPLIER,
			);
			const backoffMs = dependencies.getSyncIntervalSeconds() * 1000 * multiplier;
			if (Date.now() - this.lastCheckAttempt < backoffMs) {
				return;
			}
		}
		this.lastCheckAttempt = Date.now();

		try {
			if (!await this.syncNeeded(true)) {
				logger.debug('Periodic check: no changes');
				this.consecutiveCheckFailures = 0;
				dependencies.onCheckSuccess();
				return;
			}

			// A queue flush may have started while this check awaited; it covers these changes.
			if (dependencies.automaticSyncEnabled?.() === false || dependencies.getStatus() === 'syncing') return;
			logger.info('Periodic check: changes detected, running sync');
			const result = await dependencies.sync();
			if (result.outcome === 'cancelled') return;
			this.consecutiveCheckFailures = result.success ? 0 : this.consecutiveCheckFailures + 1;
		} catch (error) {
			if (isAbortError(error)) return;
			const failures = this.consecutiveCheckFailures + 1;
			const multiplier = Math.min(2 ** (failures - 1), MAX_CHECK_BACKOFF_MULTIPLIER);
			this.consecutiveCheckFailures = failures;
			dependencies.onCheckFailure(error);
			logger.warn(
				`Periodic check failed (attempt ${failures}, next in ~${multiplier}x interval):`,
				errorMessage(error),
			);
		}
	}

	/** Server changes, queued work or a requested full sync. `includeLocal` also walks the
	 * vault for edits its file events missed, reading content too unless `verifyContent` is false. */
	async syncNeeded(includeLocal: boolean, verifyContent = true): Promise<boolean> {
		const dependencies = this.dependencies;
		const { hasChanges, cursorExpired } = await dependencies.checkForChanges(dependencies.getLastSeq());
		// A sync walks the vault itself, so only look for missed local edits
		// when nothing else would start one.
		return hasChanges || cursorExpired === true || dependencies.getQueuedKeyCount() > 0
			|| dependencies.fullSyncRequested?.() === true || (includeLocal && await dependencies.hasLocalFileChanges(verifyContent));
	}

	private stopPeriodicSync(): void {
		if (this.syncInterval) clearInterval(this.syncInterval);
		if (this.manualCheckInterval) clearInterval(this.manualCheckInterval);
		this.syncInterval = null;
		this.manualCheckInterval = null;
	}
}
