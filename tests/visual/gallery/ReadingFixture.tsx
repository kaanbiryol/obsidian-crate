import { useEffect, useMemo, useRef, useState } from 'react';
import { ReadingLibraryPanel, type ReadingLibraryProps } from '@/reading/ui/ReadingLibrary';
import { ReadingReader } from '@/reading/ui/Reader';
import type { ReadingItem } from '@/reading/core/model';
import type { SyncIndicatorState } from '@/ui/shared/SyncIndicator';
import type { ReadingLibrarySource } from '@/reading/ui/useLibraryPages';
import { ReadingDialog, ReadingDialogHost } from '@/reading/ui/ReadingDialog';
import { PluginReadingDialog } from '@/reading/ui/plugin/ObsidianReadingDialog';
import { SaveLinkDialog } from '@/reading/ui/plugin/SaveLinkDialog';
import { SaveLinkForm } from '@/reading/ui/SaveLinkForm';

const initial: ReadingItem[] = [{
	crate_reading_version: 1, crate_reading_id: '67de6c50-c70c-4c85-93f2-a048d9f33b1a',
	title: 'The pleasure of reading slowly', source_url: 'https://example.com/essays/reading',
	saved_at: '2026-09-21T10:00:00.000Z', reading_status: 'inbox', favorite: false, tags: ['essays', 'reading'],
	extraction_status: 'ready', capture_method: 'web-clipper', path: 'Reading/Essay.md', author: 'Alex Reader',
}, {
	crate_reading_version: 1, crate_reading_id: '93142f91-1b7c-4c68-bbdc-17ec70d34c75',
	title: 'A field guide to finding your next favorite place', source_url: 'https://journal.example.org/places',
	saved_at: '2026-09-20T11:00:00.000Z', reading_status: 'inbox', favorite: true, tags: [],
	extraction_status: 'pending', capture_method: 'url', path: 'Reading/Place.md',
}];
initial.push(...[
	['Good design is as little design as possible', 'https://design.example.org/less', 'design'],
	['The art of paying attention', 'https://essays.example.org/attention', 'essays'],
	['A small guide to doing less, better', 'https://journal.example.org/less', 'ideas'],
	['On walking without a destination', 'https://outside.example.org/walking', 'life'],
].map(([title, source_url, tag], index): ReadingItem => ({ ...initial[0]!, title: title!, source_url: source_url!, tags: [tag!], author: undefined,
	crate_reading_id: `5a2786df-f5da-4937-b9c3-83db99c88cc${index}`, saved_at: `2026-09-${index < 2 ? '20' : '18'}T0${9 - index}:00:00.000Z`, path: `Reading/Article-${index}.md`, favorite: index === 1,
})));
const videos: ReadingItem[] = [
	{ ...initial[0]!, title: 'A day at the museum', author: 'The curious channel', source_url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw&t=42s', capture_method: 'url' },
	{ ...initial[1]!, title: 'youtu.be', source_url: 'https://youtu.be/aqz-KE-bpKQ?t=30', extraction_status: 'unavailable', favorite: false },
	{ ...initial[2]!, title: 'youtube.com', source_url: 'https://youtube.com/shorts/ScMzIvxBSi4', extraction_status: 'pending', capture_method: 'url' },
];
// The web app reports each article's sync state; `reader-sync=<state>` shows the others.
const SYNC_LABELS: Record<string, string> = { synced: 'All changes synced', syncing: 'Syncing 1 change', pending: '1 change waiting to sync', error: 'Couldn’t sync 1 change', offline: 'Offline: 1 change waiting to sync' };
const readerSync = () => { const state = new URLSearchParams(location.search).get('reader-sync') ?? 'synced'; return { state: state as SyncIndicatorState, label: SYNC_LABELS[state] ?? state }; };
// A link capture whose article text could not be saved.
const failedArticle: ReadingItem = { ...initial[1]!, title: 'x.com', source_url: 'https://x.com/ada/status/1', extraction_status: 'unavailable', favorite: false };
// A link capture whose article text is still being saved.
const pendingArticle: ReadingItem = { ...initial[1]!, title: 'journal.example.org', source_url: 'https://journal.example.org/new', favorite: false };
const body = `A good article deserves more than a passing glance. Save something that catches your attention, and return when you have a little time.

## Make room for the interesting things

There is no finish line. Read at your own pace, keep what you love, and let the rest go.

- A collection of thoughtful essays
- Ideas to come back to
- Notes that stay yours

> Leave yourself a little space to think.

Here is a [relative link](/more), and a code sample:

\`\`\`js
const reading = ['one good thing', 'another'];
\`\`\`

| Source | Status |
| --- | --- |
| Web clipper | Saved |

<img src="https://tracking.invalid/pixel" onerror="window.__readingAttack = true">
<script>window.__readingAttack = true;</script>
<iframe src="https://tracking.invalid/embed"></iframe>
<svg onload="window.__readingAttack = true"></svg>
[Unsafe link](javascript:alert(1))
<a href="https://user:password@example.com/private">Embedded credentials</a>
<form action="https://tracking.invalid"><input autofocus name="name"></form>
`;

// `many` lists 250 rows that repeat six links; `rows=<count>` sets the count and gives each row its own link, to profile long libraries.
// With `highlight-library`, `rows` gives each of those rows a highlight.
function manyItems(): ReadingItem[] {
	const rows = Number(new URLSearchParams(location.search).get('rows'));
	return Array.from({ length: rows || 250 }, (_, i) => {
		const item = initial[i % initial.length]!;
		return { ...item, title: `Saved essay ${i + 1}`, crate_reading_id: `67de6c50-c70c-4c85-93f2-${i.toString().padStart(12, '0')}`, ...(rows ? { source_url: `${item.source_url}/${i + 1}` } : {}) };
	});
}

export function ReadingFixture({ onAdd, renderNavigation, renderLibraryContent, listStyle, pwaActions = false }: { listStyle?: ReadingLibraryProps['listStyle']; onAdd: () => void;
	/** Match the PWA reader, which also offers offline copies and deletion. */
	pwaActions?: boolean; renderNavigation?: ReadingLibraryProps['renderNavigation']; renderLibraryContent?: ReadingLibraryProps['renderLibraryContent'] }) {
	const videoFixture = new URLSearchParams(location.search).has('reading-video');
	const immediateReaderReturn = new URLSearchParams(location.search).has('reading-back');
	const [items, setItems] = useState(() => videoFixture ? videos : new URLSearchParams(location.search).has('highlight-library') ? (new URLSearchParams(location.search).has('rows') ? manyItems() : initial.slice(0, 3)).map((item, index) => ({ ...item, highlights: [{ start: 0, end: 14, text: 'A good article', note: index === 0 ? 'Revisit this idea' : undefined, createdAt: `2026-09-${String(Math.max(1, 23 - index)).padStart(2, '0')}T10:00:00Z` }] })) : new URLSearchParams(location.search).has('empty') ? [] : new URLSearchParams(location.search).has('many') ? manyItems() : new URLSearchParams(location.search).has('vault-note') ? [{ ...initial[0]!, title: 'A vault note', source_url: '' }] : new URLSearchParams(location.search).has('fetching') ? [{ ...initial[1]!, crate_reading_id: 'fetching', title: 'journal.example.org', source_url: 'https://journal.example.org/new' }, initial[1]!] : initial);
	const [article, setArticle] = useState<ReadingItem | null>(() => new URLSearchParams(location.search).has('reader-failed') ? failedArticle : new URLSearchParams(location.search).has('reader-pending') ? pendingArticle : new URLSearchParams(location.search).has('reader') ? initial[0]! : null);
	const [adding, setAdding] = useState(false), [url, setUrl] = useState('');
	const [savedOffline, setSavedOffline] = useState(true);
	const [mounted, setMounted] = useState(true);
	const updateCount = useRef(0);
	// `paged` lists the library through server-sized pages, like the PWA.
	const source = useMemo<ReadingLibrarySource | undefined>(() => new URLSearchParams(location.search).has('paged') ? {
		load: async ({ cursor }) => {
			document.documentElement.dataset.readingPageLoads = String(Number(document.documentElement.dataset.readingPageLoads ?? 0) + 1);
			const start = Number(cursor ?? 0), end = start + 50;
			return { items: items.slice(start, end), cursor: end < items.length ? String(end) : null };
		},
		loadTags: async () => [], revision: items, present: listed => listed,
	} : undefined, [items]);
	useEffect(() => {
		if (!new URLSearchParams(location.search).has('reader-action-lifetime')) return;
		const replace = () => setArticle({ ...initial[0]!, crate_reading_id: initial[1]!.crate_reading_id, title: 'A newly saved article' });
		const unmount = () => setMounted(false);
		window.addEventListener('reading-replace-article', replace);
		window.addEventListener('reading-unmount', unmount);
		return () => { window.removeEventListener('reading-replace-article', replace); window.removeEventListener('reading-unmount', unmount); };
	}, []);
	const update = async (item: ReadingItem, changes: Partial<ReadingItem>) => {
		if (new URLSearchParams(location.search).has('reader-delayed-update')) {
			const request = ++updateCount.current;
			document.documentElement.dataset.readingUpdateCalls = String(request);
			await new Promise<void>((resolve, reject) => {
				const settle = (event: Event) => {
					const result = (event as CustomEvent<string | null | { request: number; outcome: string }>).detail;
					if (result && typeof result === 'object' && result.request !== request) return;
					window.removeEventListener('reading-settle-update', settle);
					if ((result && typeof result === 'object' ? result.outcome : result) === 'fail') reject(new Error('Could not save article.')); else resolve();
				};
				window.addEventListener('reading-settle-update', settle);
			});
		}
		setItems(items => items.map(current => current.crate_reading_id === item.crate_reading_id ? { ...current, ...changes } : current)); setArticle(current => current?.crate_reading_id === item.crate_reading_id ? { ...current, ...changes } : current); };
	if (!mounted) return null;
	return <><ReadingLibraryPanel listStyle={listStyle} renderNavigation={renderNavigation} renderLibraryContent={renderLibraryContent} source={source} snapshot={{ items, issues: [], loading: false, error: null }} onAdd={() => { onAdd(); setAdding(true); }}
		onOpen={async item => { setArticle(item); }} onRefresh={async () => {}}
		activeId={article?.crate_reading_id} readerMotion={immediateReaderReturn ? 'none' : renderNavigation ? 'slide' : undefined} reader={article && <ReadingReader floatingHighlights item={article} syncStatus={pwaActions ? readerSync() : undefined} onRetry={article === failedArticle ? async () => {} : undefined} markdown={article === failedArticle || article === pendingArticle ? '' : videoFixture ? (article.extraction_status === 'ready' ? 'My notes: revisit the sculpture gallery.' : '') : body + (article.source_url ? '' : '\n[absolute link](https://example.com/more)')} status={videoFixture ? "Details available offline" : "Available offline"} onBack={() => setArticle(null)} onUpdate={changes => update(article, changes)} onSaveComplete={() => { document.documentElement.dataset.readingSaveCompletions = String(Number(document.documentElement.dataset.readingSaveCompletions ?? 0) + 1); }} onEdit={() => {}}
			{...pwaActions && { savedOffline, onOfflineChange: async (keep: boolean) => setSavedOffline(keep), onDelete: async () => { setItems(current => current.filter(item => item.crate_reading_id !== article.crate_reading_id)); setArticle(null); } }} />} />
		{adding && (new URLSearchParams(location.search).get('host') === 'plugin' ? <ReadingDialogHost.Provider value={PluginReadingDialog}><SaveLinkDialog variant={innerWidth > 600 ? 'centered' : 'bottom-sheet'} url={url} onUrl={setUrl} saving={false} onClose={() => setAdding(false)} onSave={() => setAdding(false)} /></ReadingDialogHost.Provider> : <ReadingDialog title="Save a link" onClose={() => setAdding(false)}><SaveLinkForm url={url} onUrl={setUrl} onSave={() => setAdding(false)} onCancel={() => setAdding(false)} saving={false} /></ReadingDialog>)}
	</>;
}
