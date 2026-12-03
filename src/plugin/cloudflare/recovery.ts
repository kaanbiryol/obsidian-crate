import { Notice, Platform } from 'obsidian';
import type CratePlugin from '../CratePlugin';
import { beginCloudflareOperation } from './operation-guard';
import { openCloudflareDeploymentModal } from '../../ui/cloudflare/deployment-modal';
import { CloudflareReauthorizationRequired } from '../../cloudflare/oauth/client';
import { DeploymentRecoveryRequiredError } from '../../cloudflare/deployment/fence';
import { DESKTOP_ONLY_SERVER_CHANGE } from '../../cloudflare/deployment/server-changes';

export async function checkAndRecoverUpdate(plugin: CratePlugin, onUpdate: () => void): Promise<void> {
	if (Platform.isMobile) {
		new Notice(DESKTOP_ONLY_SERVER_CHANGE);
		return;
	}
	const signal = beginCloudflareOperation(plugin, 'A Cloudflare operation is still running. Wait for its result before checking recovery.');
	if (!signal) return;
	const progress = openCloudflareDeploymentModal(plugin.app, 'update', plugin.getSettingsDocument(), signal);
	progress.setWorking('Checking server update', 'Checking Cloudflare and the interrupted operation. Keep Obsidian open until this check finishes.');
	try {
		const result = await plugin.cloudflareDeploymentService.recoverUpdate();
		if (signal.aborted) return;
		plugin.refreshSettingsTab();
		if (result.status === 'blocked') {
			progress.fail(result.title ?? 'Could not recover update yet', result.message, undefined, {
				technicalDetails: result.diagnostics,
				dismissLabel: 'Cancel',
				action: { label: 'Check again', onClick: () => { void checkAndRecoverUpdate(plugin, onUpdate); } },
			});
		} else if (result.status === 'completed') {
			progress.succeed('Server updated', result.message);
		} else if (result.status === 'current') {
			progress.succeed('Server is up to date', result.message);
		} else {
			progress.succeed('Server update checked', result.message, {
				action: { label: 'Update server', onClick: onUpdate },
			});
		}
	} catch (error) {
		if (signal.aborted) return;
		progress.fail('Could not check the server', error instanceof CloudflareReauthorizationRequired
			? 'Your Cloudflare login needs renewing. Reconnect your Cloudflare account in settings, then select Check and recover update again.'
			: error instanceof DeploymentRecoveryRequiredError
			? 'The interrupted update could not be completed. Its lock remains held. Review the technical details before checking again.'
			: 'The check could not finish. Reconnect to the network and check again. If a recovery request reached Cloudflare, the next check will inspect its result.',
		undefined, { technicalDetails: error instanceof Error ? error.message : 'Unknown recovery error' });
	}
}
