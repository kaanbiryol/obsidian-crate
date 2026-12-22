import type { ApiFetch } from '../types';
import type { ReminderRecord, ReminderSourceIssue } from './types';
import { isReminderList, isScopedReminderList } from './cache/reminder-storage-validation';
import { parseReminderSourceIssues } from './cache/reminder-source-issues';
import { compareCodePoints } from '@/protocol/portable-path';
import { isPathInFolder } from '@/protocol/note-paths';
import { getProjectFromPath } from '@/reminders/core/markdownScan';
import { compareProjects } from '@/reminders/core/reminder-list';

export interface ReminderIndexingProgress {
	indexedFiles: number;
	totalFiles: number;
}

/** Validate the complete revision before either the UI or its cache accepts it. */
function parseReminderListResponse(value: unknown, folderPath: string): {
	reminders: ReminderRecord[]; projects: string[]; issues: ReminderSourceIssue[];
} | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const result = value as Record<string, unknown>;
	const issues = parseReminderSourceIssues(result.issues);
	if (!issues || !isReminderList(result.reminders, folderPath)
		|| !Array.isArray(result.projects) || !result.projects.every(project => typeof project === 'string')) return null;
	return { reminders: result.reminders, projects: result.projects, issues };
}

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');

/** A delta replaces every reminder and issue from `changedPaths` with `reminders` and
 * `issues`; other notes keep the base snapshot's. `changedProjects` lists the projects of
 * the changed paths that still exist, which replace those paths' projects in the base list.
 * Validated as strictly as a full list. */
function parseReminderDeltaResponse(value: unknown, folderPath: string): {
	changedPaths: string[]; reminders: ReminderRecord[]; changedProjects: string[]; issues: ReminderSourceIssue[];
} | null {
	if (!value || typeof value !== 'object' || Array.isArray(value) || (value as { delta?: unknown }).delta !== true) return null;
	const result = value as Record<string, unknown>;
	const { changedPaths, changedProjects } = result;
	const issues = parseReminderSourceIssues(result.issues);
	if (!isStringArray(changedPaths) || !changedPaths.every(path => isPathInFolder(path, folderPath))
		|| !isReminderList(result.reminders, folderPath) || !isStringArray(changedProjects) || !issues) return null;
	const changed = new Set(changedPaths);
	if (!result.reminders.every(reminder => changed.has(reminder.filePath)) || !issues.every(issue => changed.has(issue.path))) return null;
	const possible = new Set(changedPaths.map(path => getProjectFromPath(path, folderPath)));
	if (!changedProjects.every(project => possible.has(project))) return null;
	return { changedPaths, reminders: result.reminders, changedProjects, issues };
}

/** Reads a list response against the confirmed base. A delta is never read as a
 * full list; an unusable delta reports `dropDeltaBase` so the next read is full. */
export function readReminderListBody(body: unknown, folderPath: string,
	base: { reminders: ReminderRecord[]; projects: readonly string[]; issues?: readonly ReminderSourceIssue[] }, requestedSince: string | undefined): {
	result: { reminders: ReminderRecord[]; projects: string[]; issues: ReminderSourceIssue[] } | null;
	dropDeltaBase: boolean;
} {
	const isDelta = Boolean(body && typeof body === 'object' && (body as { delta?: unknown }).delta === true);
	if (!isDelta) return { result: parseReminderListResponse(body, folderPath), dropDeltaBase: false };
	const delta = requestedSince ? parseReminderDeltaResponse(body, folderPath) : null;
	const merged = delta ? applyReminderDelta(base.reminders, delta) : null;
	// Delta records were validated above and base records on entry; recheck only their combination.
	const result = delta && merged && isScopedReminderList(merged, folderPath)
		? { reminders: merged, projects: applyProjectChanges(base.projects, delta, folderPath), issues: applyIssueChanges(base.issues ?? [], delta) }
		: null;
	return { result, dropDeltaBase: !result };
}

/** Rebuild the full list in the server's order: notes by path, reminders by line. */
function applyReminderDelta(base: ReminderRecord[], delta: { changedPaths: string[]; reminders: ReminderRecord[] }): ReminderRecord[] {
	const changed = new Set(delta.changedPaths);
	const notes = new Map<string, ReminderRecord[]>();
	for (const reminder of [...base.filter(reminder => !changed.has(reminder.filePath)), ...delta.reminders]) {
		const note = notes.get(reminder.filePath);
		if (note) note.push(reminder); else notes.set(reminder.filePath, [reminder]);
	}
	return [...notes.keys()].sort(compareCodePoints).flatMap(path => notes.get(path)!);
}

/** Issues in the server's order: one per note, by path. */
function applyIssueChanges(base: readonly ReminderSourceIssue[], delta: { changedPaths: string[]; issues: ReminderSourceIssue[] }): ReminderSourceIssue[] {
	const changed = new Set(delta.changedPaths);
	return [...base.filter(issue => !changed.has(issue.path)), ...delta.issues].sort((left, right) => compareCodePoints(left.path, right.path));
}

/** One note is one project, so only the changed paths' projects can come or go. */
function applyProjectChanges(base: readonly string[], delta: { changedPaths: string[]; changedProjects: string[] }, folderPath: string): string[] {
	const changed = new Set(delta.changedPaths.map(path => getProjectFromPath(path, folderPath)));
	return [...new Set([...base.filter(project => !changed.has(project)), ...delta.changedProjects])].sort(compareProjects);
}

// The Worker asks for one second; a proxy that strips the header must not cause a request burst.
const DEFAULT_REMINDER_INDEX_RETRY_DELAY_MS = 1_000;
const MAX_REMINDER_INDEX_RETRY_DELAY_MS = 5_000;
const MAX_REMINDER_INDEX_TOTAL_WAIT_MS = 10 * 60_000;
/** Each reply warmed a batch, so while the remaining count falls the next batch is
 * requested sooner. The number of requests stays the same; only the wait shrinks. */
const PROGRESS_REMINDER_INDEX_RETRY_DELAY_MS = 200;

function retryDelayMs(response: Response): number {
	const seconds = Number(response.headers.get('Retry-After') ?? '');
	if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_REMINDER_INDEX_RETRY_DELAY_MS;
	return Math.min(seconds * 1000, MAX_REMINDER_INDEX_RETRY_DELAY_MS);
}

function delay(milliseconds: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

/** `first` is a response to the same request already in flight. While the server is
 * indexing, polling stops before and after each wait once `applies` reports that the
 * caller can no longer use this read. */
export async function fetchReadyReminderList(
	apiFetch: ApiFetch,
	path: string,
	headers: Headers,
	onProgress?: (remaining: number, total: number) => void,
	first?: Response | Promise<Response>,
	applies: () => boolean = () => true,
): Promise<Response> {
	const superseded = () => new Error('Reminder list request was superseded.');
	let previousRemaining: number | undefined;
	for (let totalWaitMs = 0; ;) {
		const response = await (first ?? apiFetch(path, { headers }));
		first = undefined;
		if (response.status !== 202) return response;
		const progress = await response.json() as { remainingFiles?: number; totalFiles?: number };
		const remaining = progress.remainingFiles ?? 0;
		onProgress?.(remaining, progress.totalFiles ?? 0);
		const advancing = typeof progress.remainingFiles === 'number' && (previousRemaining === undefined || remaining < previousRemaining);
		previousRemaining = remaining;
		const waitMs = advancing ? PROGRESS_REMINDER_INDEX_RETRY_DELAY_MS : retryDelayMs(response);
		if (!applies()) throw superseded();
		if (totalWaitMs + waitMs > MAX_REMINDER_INDEX_TOTAL_WAIT_MS) break;
		await delay(waitMs);
		if (!applies()) throw superseded();
		totalWaitMs += waitMs;
	}
	throw new Error('Reminder index is still preparing. Try again in a moment.');
}

/** Look up a linked page's title for the editor; lookup failures leave the link as typed. */
export async function fetchPageTitle(apiFetch: ApiFetch, url: string): Promise<string | null> {
	const response = await apiFetch('/links/title', { method: 'POST', body: JSON.stringify({ url }), signal: AbortSignal.timeout(7000) });
	if (!response.ok) return null;
	const result = await response.json() as { title?: unknown };
	return typeof result.title === 'string' ? result.title : null;
}
