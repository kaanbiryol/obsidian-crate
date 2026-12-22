import { createContext, useContext, useEffect, useState } from 'react';
import { AUTH_TOKEN_KEY } from './config';
import { readingSession } from './reading/session/session';
import { parseFeaturePolicy, type ReadingImageMode, type SharedFeatures as ServerFeatures } from '@/protocol/feature-policy';

/** The shared switches, and how Reading shows images; a missing `readingImages` means `remote`. */
type SharedFeatures = ServerFeatures & { readingImages?: ReadingImageMode };
function parseSharedFeatures(value: unknown): SharedFeatures | null {
	// The cached copy has no revision; only the server's answer carries one.
	const policy = parseFeaturePolicy(value && typeof value === 'object' ? { revision: null, ...value } : value);
	return policy && { reading: policy.reading, reminders: policy.reminders, ...(policy.readingImages ? { readingImages: policy.readingImages } : {}) };
}
import { FOREGROUND_REFRESH_GAP_MS } from './shell/app-resume';

const CACHE_KEY = 'crate-shared-features';
const defaults: SharedFeatures = { reading: true, reminders: true };
// Data refreshes can repeat often; paused responses always check immediately.
const REFRESH_INTERVAL_MS = 5 * 60_000;
const refreshListeners = new Set<(immediate: boolean) => void>();
/** Re-read the shared policy after a data refresh, or at once after a paused response. */
export function requestSharedFeaturesRefresh(immediate = false): void {
	for (const listener of refreshListeners) listener(immediate);
}
export const SharedFeaturesContext = createContext(defaults);
export const useSharedFeatures = () => useContext(SharedFeaturesContext);
export function useServerFeatures(): SharedFeatures {
	const [features, setFeatures] = useState<SharedFeatures>(() => {
		try {
			if (!window.localStorage.getItem(AUTH_TOKEN_KEY) && !readingSession()?.token) return defaults;
			const value = parseSharedFeatures(JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? 'null'));
			if (value) return value;
		} catch { /* Storage may be unavailable. */ }
		return defaults;
	});
	useEffect(() => {
		let alive = true, busy = false, checkedAt = 0;
		const refresh = async () => {
			if (busy) return;
			busy = true;
			checkedAt = Date.now();
			try {
				const token = window.localStorage.getItem(AUTH_TOKEN_KEY) ?? readingSession()?.token;
				if (!token) return;
				const response = await window.fetch('/features', { cache: 'no-store', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}` } });
				if (!response.ok) return;
				const value = parseSharedFeatures(await response.json());
				const currentToken = window.localStorage.getItem(AUTH_TOKEN_KEY) ?? readingSession()?.token;
				if (alive && currentToken === token && value) {
					const serialized = JSON.stringify(value);
					if (window.localStorage.getItem(CACHE_KEY) !== serialized) window.localStorage.setItem(CACHE_KEY, serialized);
					setFeatures(current => current.reading === value.reading && current.reminders === value.reminders && current.readingImages === value.readingImages ? current : value);
				}
			} catch { /* Keep confirmed state while offline. */ }
			finally { busy = false; }
		};
		const requested = (immediate: boolean) => {
			if (immediate || Date.now() - checkedAt >= REFRESH_INTERVAL_MS) void refresh();
		};
		// Returning to the app or reconnecting checks; there is no timer. Foregrounding
		// repeats quickly, so it reuses a recent check; reconnecting always checks.
		const focused = () => { if (Date.now() - checkedAt >= FOREGROUND_REFRESH_GAP_MS) void refresh(); };
		const online = () => { void refresh(); };
		void refresh();
		refreshListeners.add(requested);
		window.addEventListener('focus', focused); window.addEventListener('online', online);
		return () => { alive = false; refreshListeners.delete(requested); window.removeEventListener('focus', focused); window.removeEventListener('online', online); };
	}, []);
	return features;
}
