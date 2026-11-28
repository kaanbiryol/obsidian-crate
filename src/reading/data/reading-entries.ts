import { READING_DUPLICATE_ID_ISSUE } from '../core/inventory';
import type { ReadingItem } from '../core/model';

interface ReadingIssue { path: string; message: string }
/** One note as the library last loaded it. */
export interface ReadingEntry {
	/** The revision it was loaded at; an entry without one loads again on the next full scan. */
	revision?: string;
	item?: ReadingItem;
	issue?: string;
	/** Properties came from the host's frontmatter cache; the note itself was not read. */
	cached: boolean;
}
export interface ReadingSnapshot { items: ReadingItem[]; issues: ReadingIssue[]; loading: boolean; error: string | null }

const newestFirst = (a: ReadingItem, b: ReadingItem) => b.saved_at.localeCompare(a.saved_at) || a.crate_reading_id.localeCompare(b.crate_reading_id);

/** Every loaded note's entry, with the newest-first item list and the paths per Reading ID. */
export class ReadingEntries {
	// Each note's item keeps its identity while the note is unchanged.
	private entries = new Map<string, ReadingEntry>();
	// Every listed item, newest first, kept in order as single notes change.
	private sorted: ReadingItem[] = [];
	// Paths per Reading ID; an ID with several paths is a duplicate.
	private idPaths = new Map<string, Set<string>>();

	get(path: string): ReadingEntry | undefined { return this.entries.get(path); }
	paths(): string[] { return [...this.entries.keys()]; }
	/** Sets an entry without reindexing; call `rebuild` after a batch. */
	put(path: string, entry: ReadingEntry): void { this.entries.set(path, entry); }
	/** Removes an entry without reindexing; call `rebuild` after a batch. */
	remove(path: string): void { this.entries.delete(path); }
	clear(): void { this.entries.clear(); this.sorted = []; this.idPaths.clear(); }
	/** Replaces one note's entry, keeping the sorted list and duplicate IDs current. */
	apply(path: string, entry: ReadingEntry | undefined): void {
		const previous = this.entries.get(path)?.item;
		if (previous) {
			const index = this.sorted.indexOf(previous);
			if (index >= 0) this.sorted.splice(index, 1);
			const paths = this.idPaths.get(previous.crate_reading_id);
			paths?.delete(path);
			if (paths?.size === 0) this.idPaths.delete(previous.crate_reading_id);
		}
		if (!entry) {
			this.entries.delete(path);
			return;
		}
		this.entries.set(path, entry);
		if (!entry.item) return;
		const item = entry.item;
		let low = 0, high = this.sorted.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (newestFirst(this.sorted[middle]!, item) <= 0) low = middle + 1; else high = middle;
		}
		this.sorted.splice(low, 0, item);
		const paths = this.idPaths.get(item.crate_reading_id) ?? new Set<string>();
		paths.add(path);
		this.idPaths.set(item.crate_reading_id, paths);
	}
	/** Rebuilds the sorted list and duplicate IDs from every entry in one pass. */
	rebuild(): void {
		this.sorted = []; this.idPaths.clear();
		for (const [path, entry] of this.entries) {
			if (!entry.item) continue;
			this.sorted.push(entry.item);
			const paths = this.idPaths.get(entry.item.crate_reading_id) ?? new Set<string>();
			paths.add(path);
			this.idPaths.set(entry.item.crate_reading_id, paths);
		}
		this.sorted.sort(newestFirst);
	}
	/** The library's cards and issues, or undefined when they equal `previous`'s loaded list. */
	snapshot(previous: ReadingSnapshot, background: ReadonlyMap<string, string>, captureErrors: ReadonlyMap<string, string>): ReadingSnapshot | undefined {
		// A note the background work could not check or import shows its reason instead of a card.
		const unique = this.sorted.filter(item => this.idPaths.get(item.crate_reading_id)?.size === 1 && !background.has(item.path));
		const issues: ReadingIssue[] = [...captureErrors].map(([path, message]) => ({ path, message }));
		for (const [path, entry] of this.entries) {
			const message = background.get(path) ?? entry.issue;
			if (message) issues.push({ path, message });
		}
		for (const [path, entry] of this.entries) if (entry.item && (this.idPaths.get(entry.item.crate_reading_id)?.size ?? 0) > 1) issues.push({ path, message: READING_DUPLICATE_ID_ISSUE });
		// Rescans after unrelated changes find the same notes; keep listeners quiet.
		if (previous.loading || previous.error !== null || previous.items.length !== unique.length || previous.issues.length !== issues.length
			|| previous.items.some((item, index) => item !== unique[index])
			|| previous.issues.some((issue, index) => issue.path !== issues[index]!.path || issue.message !== issues[index]!.message)) {
			return { items: unique, issues, loading: false, error: null };
		}
		return undefined;
	}
}
