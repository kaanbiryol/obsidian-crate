import { ConnectionSetupError } from '../sync/connection/connection-errors';
import type CratePlugin from './CratePlugin';
import { getPluginLifecycleSignal } from './lifecycle-state';
import { requireNormalizedWorkerUrl } from '../sync/connection/worker-url';
import { exchangeSelfHostedPairingCode } from '../sync/connection/self-hosted-pairing';
import { loadEncryptionKeys } from '../sync/encryption/key-storage';
import { isSha256Hex } from '../platform/validation';
import { SELF_HOSTED_PAIRING_CODE } from '../protocol/device-pairing';
import { SECRET_KEYS } from '../platform/secret-keys';
import { verifyVaultCredential, writeSyncSettings } from './sync-connection';
import { confirmVaultReplacement } from './vault-replacement';
import { beginConnectionOperation, runningConnectionOperation } from './connection-operation';

type SelfHostedConnectionHost = Pick<CratePlugin,
	'app' | 'settings' | 'secretStorage' | 'syncRuntime' | 'cloudflareDeploymentService' | 'clearSettingsUiState' | 'writeSettings'>;

function claimConnection(plugin: object): () => void {
	const release = beginConnectionOperation(plugin, 'self-hosted');
	if (!release) throw new ConnectionSetupError('busy');
	return release;
}

/** A Quick Tunnel can change address while its persisted server stays the same.
 * Authenticate the encrypted vault before retaining its pending disk work.
 * Unencrypted connections keep normal server-change reconciliation. */
export async function updateSelfHostedServerAddress(plugin: SelfHostedConnectionHost, address: string): Promise<void> {
	if (plugin.settings.cloudflareDeployment || !plugin.syncRuntime.isConfigured()) throw new ConnectionSetupError('not-self-hosted');
	if (runningConnectionOperation(plugin) || plugin.cloudflareDeploymentService.isBusy || plugin.cloudflareDeploymentService.pendingIntent) {
		throw new ConnectionSetupError('busy');
	}
	const expected = { workerUrl: plugin.settings.workerUrl, authToken: plugin.secretStorage.get(SECRET_KEYS.AUTH_TOKEN) || '' };
	if (!expected.authToken) throw new ConnectionSetupError('missing-token');
	const workerUrl = requireNormalizedWorkerUrl(address);
	const signal = getPluginLifecycleSignal(plugin);
	signal.throwIfAborted();
	const release = claimConnection(plugin);
	try {
		if (plugin.secretStorage.get(SECRET_KEYS.ENCRYPTION_RESET)) {
			await plugin.syncRuntime.updateEncryptionResetAddress(workerUrl, signal);
			return;
		}
		await verifyVaultCredential(workerUrl, expected.authToken, signal);
		const keys = loadEncryptionKeys(plugin.secretStorage);
		if (keys) {
			await plugin.syncRuntime.updateEncryptedServerAddress(workerUrl, signal, expected);
			return;
		}
		signal.throwIfAborted();
		if (plugin.settings.cloudflareDeployment) throw new ConnectionSetupError('changed');
		await plugin.syncRuntime.applyInfrastructureConfig({ workerUrl, authToken: expected.authToken }, signal, expected);
	} finally { release(); }
}

/** Validate the server and vault credential before changing local settings. */
/** Resolves whether the server is encrypted, since syncing it first needs this device's keys. */
export async function connectSelfHostedServer(plugin: SelfHostedConnectionHost, address: string, token: string, reconnect = false): Promise<{ encrypted: boolean }> {
	const expected = { workerUrl: plugin.settings.workerUrl, authToken: plugin.secretStorage.get(SECRET_KEYS.AUTH_TOKEN) || '' };
	const assertAvailable = () => {
		if (reconnect && (plugin.settings.workerUrl !== expected.workerUrl || (plugin.secretStorage.get(SECRET_KEYS.AUTH_TOKEN) || '') !== expected.authToken)) throw new ConnectionSetupError('changed');
		if (!reconnect && plugin.syncRuntime.isConfigured()) throw new ConnectionSetupError('already-connected');
		if (plugin.settings.cloudflareDeployment) throw new ConnectionSetupError('cloudflare-saved');
		if (plugin.cloudflareDeploymentService.isBusy || plugin.cloudflareDeploymentService.pendingIntent) {
			throw new ConnectionSetupError('cloudflare-pending');
		}
	};
	assertAvailable();
	if (runningConnectionOperation(plugin)) throw new ConnectionSetupError('busy');
	const workerUrl = requireNormalizedWorkerUrl(address);
	if (reconnect && workerUrl !== requireNormalizedWorkerUrl(expected.workerUrl)) throw new ConnectionSetupError('address-update-required');
	let authToken = token.trim();
	const pairing = SELF_HOSTED_PAIRING_CODE.test(authToken);
	if (!pairing && !isSha256Hex(authToken)) throw new ConnectionSetupError('invalid-token');
	const signal = getPluginLifecycleSignal(plugin);
	signal.throwIfAborted();
	const release = claimConnection(plugin);
	try {
		if (pairing) authToken = await exchangeSelfHostedPairingCode(workerUrl, authToken, signal);
		const api = await verifyVaultCredential(workerUrl, authToken, signal);
		const encryption = await api.getEncryptionState();
		const shared = encryption ? { settings: null } : await api.getSharedSettings();
		signal.throwIfAborted();
		const replaceVault = !reconnect && await confirmVaultReplacement(plugin.app, api);
		signal.throwIfAborted();
		assertAvailable();
		plugin.clearSettingsUiState();
		await plugin.syncRuntime.applyInfrastructureConfig({ workerUrl, authToken, ...(replaceVault ? { replaceVault } : {}) }, signal, ...(reconnect ? [expected] : []));
		signal.throwIfAborted();
		if (shared.settings) {
			// Normalizing adds this device's own workspace exclusion to the server's patterns.
			await writeSyncSettings(plugin, shared.settings);
		}
		return { encrypted: Boolean(encryption) };
	} finally {
		release();
	}
}
