import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { PWA_ASSET_VERSION } from '@/pwa/shell/version';
import { makeApiFetch } from './api-fetch';
import { onConnectionExpired } from './expiration';
import type { ConnectionIssue } from './issues';
import { AUTH_TOKEN_KEY, PWA_FOLDER_CHANGED_EVENT, loadStoredConfig, parseStartTab } from '../config';
import { reminderEncryptionSnapshot, subscribeReminderEncryption } from '../reminders/encryption-session';
import { reminderTransport } from '../reminders/reminder-transport';
import { usePwaBootstrap } from './usePwaBootstrap';
import { usePwaSessionLifecycle } from './usePwaSessionLifecycle';
import { usePwaPreferences } from '../settings/usePwaPreferences';
import { useReadingConnection } from '../reading/session/useReadingConnection';
import { useSettingsOpen } from '../settings/settings-context';
import { useSharedFeatures } from '../shared-features';
import { useSyncFeedback } from '../sync/SyncFeedback';
import type { StartTab } from '../types';
import { registerPwaServiceWorker } from '../service-worker-registration';

/** Owns authentication, enrollment, encryption readiness and logout for one Crate app. */
function useConnection() {
	const [authority, setAuthority] = useState(() => ({ token: window.localStorage.getItem(AUTH_TOKEN_KEY) }));
	const setAuthToken = useCallback<Dispatch<SetStateAction<string | null>>>(next => {
		setAuthority(current => ({ token: typeof next === 'function' ? next(current.token) : next }));
	}, []);
	const [bootstrapped, setBootstrapped] = useState(false);
	const [enrolled, setEnrolled] = useState(false);
	const [config, setConfig] = useState(loadStoredConfig);
	const [error, reportError] = useState<ConnectionIssue | null>(null);
	const [selectedProject, setSelectedProject] = useState<string | null>(null);
	const { preferences } = usePwaPreferences();
	const [startTab, setStartTab] = useState<StartTab>(() => parseStartTab(preferences.defaultScreen) ?? 'today');
	const [launchReminderId, setLaunchReminderId] = useState<string | null>(null);
	const [, setSettingsOpen] = useSettingsOpen();
	const showToast = useSyncFeedback();
	const resets = useRef(new Set<() => void>());
	const registerReset = useCallback((reset: () => void) => { resets.current.add(reset); return () => { resets.current.delete(reset); }; }, []);
	const resetView = useCallback(() => { for (const reset of resets.current) reset(); }, []);
	const pushCleanup = useRef<() => Promise<void>>(async () => {});
	const registerPushCleanup = useCallback((cleanup: () => Promise<void>) => {
		pushCleanup.current = cleanup;
		return () => { if (pushCleanup.current === cleanup) pushCleanup.current = async () => {}; };
	}, []);
	const disablePushNotifications = useCallback(() => pushCleanup.current(), []);
	const handleUnauthorizedRef = useRef<() => void>(() => undefined);
	const apiFetch = useMemo(() => makeApiFetch(authority.token, () => handleUnauthorizedRef.current(), reminderTransport), [authority]);
	const lifecycle = usePwaSessionLifecycle({ apiFetch, resetView, disablePushNotifications, handleUnauthorizedRef,
		setAuthToken, setConfig, reportError, setSettingsOpen, showToast });
	usePwaBootstrap({ authToken: authority.token, suspendLocalSession: lifecycle.suspendLocalSession,
		setAuthToken, setBootstrapped, setEnrolled, setConfig, reportError, setLaunchReminderId, setSelectedProject, setStartTab, showToast });
	useEffect(() => {
		// Folder-scoped views, caches and pending changes reload for the new folder.
		const follow = () => { resetView(); setConfig(loadStoredConfig()); };
		window.addEventListener(PWA_FOLDER_CHANGED_EVENT, follow);
		return () => window.removeEventListener(PWA_FOLDER_CHANGED_EVENT, follow);
	}, [resetView]);
	const encryption = useSyncExternalStore(subscribeReminderEncryption, reminderEncryptionSnapshot);
	// Finish app enrollment before Reading uses its credential.
	const reading = useReadingConnection(useSharedFeatures().reading, enrolled, authority);

	useEffect(() => onConnectionExpired(token => {
		if (window.localStorage.getItem(AUTH_TOKEN_KEY) === token) handleUnauthorizedRef.current();
	}), []);

	useEffect(() => {
		if (!bootstrapped) return;
		const reportVersion = () => navigator.serviceWorker?.controller?.postMessage({ type: 'CRATE_CLIENT_VERSION', version: PWA_ASSET_VERSION });
		navigator.serviceWorker?.addEventListener('controllerchange', reportVersion);
		document.addEventListener('visibilitychange', reportVersion);
		void registerPwaServiceWorker().then(reportVersion).catch((cause: unknown) => {
			showToast('error', `Offline support could not start: ${cause instanceof Error ? cause.message : String(cause)}`);
		});
		return () => {
			navigator.serviceWorker?.removeEventListener('controllerchange', reportVersion);
			document.removeEventListener('visibilitychange', reportVersion);
		};
	}, [bootstrapped, showToast]);

	return { authority, authToken: authority.token, apiFetch, bootstrapped, config, error, encryption, reading,
		selectedProject, setSelectedProject, startTab, launchReminderId, setLaunchReminderId,
		registerReset, registerPushCleanup, ...lifecycle };
}

const ConnectionContext = createContext<ReturnType<typeof useConnection> | null>(null);
export function AppConnectionProvider({ children }: { children: ReactNode }) {
	const connection = useConnection();
	return <ConnectionContext.Provider value={connection}>{children}</ConnectionContext.Provider>;
}
export function useAppConnection() {
	const connection = useContext(ConnectionContext);
	if (!connection) throw new Error('Crate connection must be mounted above its features');
	return connection;
}
export function useConnectionReset(reset: () => void) {
	const { registerReset } = useAppConnection();
	useLayoutEffect(() => registerReset(reset), [registerReset, reset]);
}
