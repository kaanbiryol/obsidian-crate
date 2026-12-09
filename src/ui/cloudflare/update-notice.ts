import { Notice, Platform } from 'obsidian';
import type CratePlugin from '../../plugin/CratePlugin';
import { isCloudflareServerUpdateAvailable } from '../../cloudflare/deployment/update';
import { EMBEDDED_CLOUDFLARE_ARTIFACT } from '../../cloudflare/deployment/embedded-artifacts';
import { isManagedDeploymentUrl } from '../../cloudflare/deployment/worker-origin';
import release from '../../cloudflare/server-release.json';

export async function showCloudflareServerUpdateNotice(plugin: Pick<CratePlugin, 'settings' | 'syncRuntime' | 'openSettingsTab' | 'crateUpdate'>): Promise<void> {
	const deployment = plugin.settings.cloudflareDeployment;
	if (
		!plugin.syncRuntime.isConfigured()
		|| !deployment
		|| (EMBEDDED_CLOUDFLARE_ARTIFACT.development
			&& EMBEDDED_CLOUDFLARE_ARTIFACT.development.worker !== deployment.workerName)
		|| !isCloudflareServerUpdateAvailable(deployment, EMBEDDED_CLOUDFLARE_ARTIFACT)
	) {
		return;
	}
	// The saved build records only this device's own updates. Another device may
	// have already updated the server, so a live server running this build needs no notice.
	const live = await plugin.syncRuntime.getVersionInfo().catch(() => undefined);
	if (live?.deploymentFingerprint === EMBEDDED_CLOUDFLARE_ARTIFACT.fingerprint) return;

	const revision = plugin.syncRuntime.getCachedVersionInfo()?.serverRevision
		?? (isManagedDeploymentUrl(plugin.settings)
			? deployment.lastKnownRevision : undefined);
	const serverIsNewer = revision !== undefined && revision > release.revision;
	// Another device's release will update this plugin, and its own notice says how.
	if (serverIsNewer && await plugin.crateUpdate?.hasNewerRelease()) return;
	if (Platform.isMobile) {
		// Server updates run only on desktop.
		new Notice(serverIsNewer
			? 'Your Crate server is newer than this plugin’s bundled server. Update Crate on this device.'
			: 'A Crate server update is available. Open Crate settings in Obsidian on your desktop to update it.', 15000);
		return;
	}
	const fragment = new DocumentFragment();
	fragment.createSpan({ text: serverIsNewer
		? 'Your Crate server is newer than this plugin’s bundled server. '
		: 'Review your Crate server update. ' });
	const link = fragment.createEl('a', { text: 'Open settings' });
	link.addEventListener('click', () => {
		plugin.openSettingsTab();
	});
	fragment.createSpan({ text: serverIsNewer
		? ' to review the versions. Updating this server requires a newer plugin build.'
		: ' to update or verify the Worker and web app.' });
	new Notice(fragment, 15000);
}
