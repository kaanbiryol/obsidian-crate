import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPushedScreenHistory } from '../navigation/pushed-screen-history';
import { cancelDetailHistoryOpen, installDetailHistory } from '../navigation/detail-history';
import { dockDestinationIndex } from '../settings/dock-preferences';
import { createRememberedTabs, type CrateSection, type DockDestination } from '../navigation/feature-navigation';
import type { SharedFeatures } from '@/protocol/feature-policy';
import { loadPwaPreferences } from '../settings/preferences';
import { resolvePwaOpeningDestination } from '../navigation/opening-destination';
import { useSettingsOpen, useSettingsStore } from '../settings/settings-context';
import { usePwaPreferences } from '../settings/usePwaPreferences';
import { usePwaBackGesture } from './usePwaBackGesture';

const currentSection = (): CrateSection => new URL(location.href).searchParams.get('section') === 'reading' ? 'reading' : 'reminders';
const MODE_TRANSITION_FALLBACK_MS = 1_000;

/** Owns feature history, interruptible transitions and focus as one navigation lifecycle. */
export function useFeatureNavigation(features: SharedFeatures) {
	useLayoutEffect(installDetailHistory, []);
	const [launch] = useState(() => resolvePwaOpeningDestination(location.search, loadPwaPreferences().defaultScreen));
	const [section, setSection] = useState<CrateSection>(() => launch.tab === 'reading' ? 'reading' : 'reminders');
	const [destination, setDestination] = useState<DockDestination | null>(() => launch.tab === 'reading' ? { section: 'reading', tab: launch.readingTab } : null);
	const [settingsOpen] = useSettingsOpen();
	const settings = useSettingsStore();
	const [settingsNavigation] = useState(() => createPushedScreenHistory(['shortcut', 'logout', 'install'] as const));
	useEffect(() => { if (!settingsOpen) settingsNavigation.reset(); }, [settingsOpen, settingsNavigation]);
	const [shortcutLaunch] = useState(() => new URL(location.href).searchParams.get('setup') === 'shortcut');
	const openedShortcut = useRef(false);
	const { preferences } = usePwaPreferences();
	// Docks remember their tab on every switch. Keep it outside state so only the docks re-render.
	const [remembered] = useState(() => createRememberedTabs(launch.tab === 'reading' ? launch.readingTab : 'inbox'));
	const dockTabs = preferences.dockTabs;
	const sectionDockIndex = useCallback((panel: CrateSection) => {
		const { readingTab, reminderDockIndex } = remembered.get();
		return panel === 'reading' ? dockDestinationIndex(dockTabs, 'reading', readingTab) : reminderDockIndex;
	}, [remembered, dockTabs]);
	const dockIndex = useCallback(() => sectionDockIndex(section), [sectionDockIndex, section]);
	const [leavingSection, setLeavingSection] = useState<CrateSection | null>(null);
	const leavingSectionRef = useRef<CrateSection | null>(null);
	// A dock first mounted by this switch starts at the leaving dock's position.
	const enteringDockIndex = useCallback(() => leavingSectionRef.current && sectionDockIndex(leavingSectionRef.current), [sectionDockIndex]);
	// Keep the painted front layer in place through reversals. Swapping the
	// layers mid-fade would replace the current mixture with an opaque screen.
	const [frontSection, setFrontSection] = useState(section);
	const [visited, setVisited] = useState(() => new Set([section]));
	const settingsOpened = useCallback(() => {
		if (shortcutLaunch && !openedShortcut.current) {
			openedShortcut.current = true;
			const url = new URL(location.href); url.searchParams.delete('setup');
			history.replaceState(history.state, '', url);
			settingsNavigation.push('shortcut');
		}
	}, [settingsNavigation, shortcutLaunch]);
	useEffect(() => {
		// Keep launch preference resolution consistent with feature history and links.
		if (launch.tab === 'reading' && currentSection() !== 'reading') {
			const url = new URL(location.href); url.searchParams.set('section', 'reading');
			history.replaceState(history.state, '', url);
		}
	}, [launch]);
	const root = useRef<HTMLDivElement>(null), restoreFocus = useRef(false);
	usePwaBackGesture(root);
	const sectionRef = useRef(section);
	const locations = useRef<Record<CrateSection, { url: string; state: unknown }>>({
		reading: { url: '/notifications?section=reading', state: null }, reminders: { url: '/notifications', state: null },
	});
	const showSection = useCallback((next: CrateSection) => {
		const previous = sectionRef.current;
		if (next === previous) return;
		sectionRef.current = next;
		leavingSectionRef.current = previous;
		setLeavingSection(previous);
		setVisited(current => new Set([...current, next]));
		setSection(next);
	}, []);
	useLayoutEffect(() => settingsNavigation.install(() => {
		showSection(currentSection());
		settings.setOpen(true);
	}), [settings, settingsNavigation, showSection]);
	useEffect(() => {
		const navigate = () => { settings.setOpen(false); showSection(currentSection()); };
		window.addEventListener('popstate', navigate); return () => window.removeEventListener('popstate', navigate);
	}, [showSection, settings]);
	const finishSectionTransition = useCallback(() => {
		setFrontSection(section);
		leavingSectionRef.current = null;
		setLeavingSection(null);
	}, [section]);
	const finishSettledSection = useCallback(() => {
		const front = root.current?.querySelector<HTMLElement>(`[data-crate-section="${frontSection}"]`);
		if (front && Number(getComputedStyle(front).opacity) === (section === frontSection ? 1 : 0)) finishSectionTransition();
	}, [frontSection, section, finishSectionTransition]);
	useLayoutEffect(() => {
		if (!leavingSection) return;
		// Also settle reduced motion and reversals before a transition starts.
		const frame = window.requestAnimationFrame(finishSettledSection);
		const timeout = window.setTimeout(finishSectionTransition, MODE_TRANSITION_FALLBACK_MS);
		return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timeout); };
	}, [leavingSection, finishSectionTransition, finishSettledSection]);
	useEffect(() => {
		if (!restoreFocus.current || !root.current) return;
		let frame = 0;
		let attempts = 0;
		let focusedButton: HTMLElement | null = null;
		const focus = () => {
			const panel = root.current?.querySelector(`[data-crate-section="${section}"]`);
			const button = Array.from(panel?.querySelectorAll<HTMLElement>('[data-dock-active="true"], .pwa-feature-switch-button') ?? []).find(candidate => candidate.getClientRects().length > 0);
			if (!button) return false;
			if (!restoreFocus.current && (focusedButton?.isConnected || document.activeElement !== document.body)) return true;
			button.focus({ preventScroll: true });
			if (document.activeElement !== button) return false;
			restoreFocus.current = false;
			focusedButton = button;
			return true;
		};
		const retry = () => {
			if (frame) return;
			frame = window.requestAnimationFrame(() => {
				frame = 0;
				if (focus()) attempts = 0;
				else if (attempts++ < 8 && root.current?.querySelector(`[data-crate-section="${section}"] [data-dock-switcher="true"], [data-crate-section="${section}"] .pwa-feature-switch-button`)) retry();
			});
		};
		// A newly opened panel becomes visible on the next frame. Its app may
		// also replace its first button while loading, so follow that replacement.
		const observer = new MutationObserver(() => {
			if (restoreFocus.current || (focusedButton && !focusedButton.isConnected && document.activeElement === document.body)) {
				attempts = 0;
				retry();
			}
		});
		observer.observe(root.current, { childList: true, subtree: true });
		retry();
		return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
	}, [section]);
	const switchSection = useCallback((next: CrateSection) => {
		if (!features[next]) return;
		const previous = sectionRef.current;
		if (next === previous) return;
		locations.current[previous] = { url: location.pathname + location.search, state: history.state };
		history.replaceState(locations.current[next].state, '', locations.current[next].url);
		cancelDetailHistoryOpen();
		restoreFocus.current = true;
		showSection(next);
	}, [features, showSection]);
	const navigate = useCallback((next: DockDestination) => {
		// The loading header, dock and first library render share this selection.
		// Set it before entering, rather than waiting for the loaded dock's effect.
		if (next.section === 'reading') remembered.rememberReadingTab(next.tab);
		setDestination(next);
		switchSection(next.section);
	}, [remembered, switchSection]);
	const toggle = useCallback(() => { switchSection(sectionRef.current === 'reading' ? 'reminders' : 'reading'); }, [switchSection]);
	const panelStyle = (panel: CrateSection) => ({
		zIndex: panel === frontSection ? 2 : 1,
		opacity: panel === frontSection ? Number(section === frontSection) : Number(leavingSection !== null),
	});
	return {
		root, section, destination, settingsOpen, settingsNavigation, settingsOpened,
		frontSection, leavingSection, visited, panelStyle, finishSettledSection,
		switchSection, navigate, toggle, dockIndex, enteringDockIndex, remembered,
	};
}
