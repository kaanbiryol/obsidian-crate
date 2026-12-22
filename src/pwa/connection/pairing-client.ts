import { PAIRING_PATH, PairingEndedError, type PairingTransport } from '../../encryption/pairing/protocol';
import { validateEncryptionState, type EncryptionServerState } from '../../encryption/server-state';
import { AUTH_TOKEN_KEY, loadStoredConfig } from '../config';
import { READING_SESSION_KEY, readingSession } from '../reading/session/session';
import { capturePwaSession } from './session-generation';
import { reportExpiredConnection } from './expiration';
import { responseError } from './response-error';
import { crateProtocol, crateRequestHeaders, forgetRefusedProtocol } from './request-headers';

export function pairingConnection(feature: 'reading' | 'reminders', signal: AbortSignal) {
	const reading = readingSession();
	const token = feature === 'reading' ? reading?.token : window.localStorage.getItem(AUTH_TOKEN_KEY);
	const localFolder = feature === 'reading' ? reading?.folderPath : loadStoredConfig().folderPath;
	const readingIdentity = window.localStorage.getItem(READING_SESSION_KEY);
	const remindersToken = window.localStorage.getItem(AUTH_TOKEN_KEY);
	const sessionCurrent = capturePwaSession();
	const assertSession = () => {
		if (!token || !localFolder || !sessionCurrent() || window.localStorage.getItem(AUTH_TOKEN_KEY) !== remindersToken
			|| window.localStorage.getItem(READING_SESSION_KEY) !== readingIdentity
			|| feature === 'reminders' && loadStoredConfig().folderPath !== localFolder) throw new PairingEndedError('The app connection changed. Start again.');
	};
	const current = () => { signal.throwIfAborted(); assertSession(); };
	async function request<T>(path: string, body?: Record<string, unknown>): Promise<T> {
		current();
		const method = body ? 'POST' : 'GET';
		const headers = { ...crateRequestHeaders(token!, await crateProtocol(path, method)), 'Content-Type': 'application/json' };
		current();
		const response = await window.fetch(path, { method, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
			headers, ...(body ? { body: JSON.stringify(body) } : {}) });
		current();
		await forgetRefusedProtocol(response);
		if (response.status === 401) reportExpiredConnection(token!);
		if (!response.ok) throw Object.assign(new Error((await responseError(response, 'Could not connect. Try again.')).message), { status: response.status });
		return await response.json() as T;
	}
	const transport: PairingTransport = {
		read: id => request(`${PAIRING_PATH}${id ? `?id=${encodeURIComponent(id)}` : ''}`),
		write: body => request(PAIRING_PATH, body),
	};
	return { current, transport, localFolder: localFolder!, async cancel(id: string) {
		assertSession();
		const headers = { ...crateRequestHeaders(token!, await crateProtocol(PAIRING_PATH, 'POST')), 'Content-Type': 'application/json' };
		await window.fetch(PAIRING_PATH, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(5000),
			headers, body: JSON.stringify({ action: 'cancel', id }) });
	}, async encryption(): Promise<EncryptionServerState> {
		const result = await request<{ encryption: unknown }>(feature === 'reading' ? '/reading/encryption' : '/encryption');
		const state = result.encryption;
		try { validateEncryptionState(state); } catch { throw new Error('Invalid encrypted enrollment configuration'); }
		if (state.mode !== 'active') throw new Error('Finish encryption setup in Obsidian first.');
		return state;
	} };
}
