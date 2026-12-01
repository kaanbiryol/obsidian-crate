import { ChevronRight } from 'lucide-react';
import { Button } from '@/ui/shared/Button';
import { SettingsRow } from '../settings/SettingsRow';

export function ReadingSettings({ ready, connected, encrypted, unavailable, share, onShortcut }: {
	ready: boolean;
	connected: boolean;
	/** Save to Crate cannot encrypt or hash search terms, so encrypted vaults do not offer it. */
	encrypted: boolean;
	unavailable?: string;
	/** Android shares links to the installed web app, encrypted or not, so it has no shortcut to set up. */
	share?: 'install' | 'ready';
	onShortcut: () => void;
}) {
	const status = unavailable ?? (!ready ? 'Loading Reading settings…' : !connected ? 'Choose a Reading folder in Obsidian’s Crate settings to connect your library.' : null);
	if (share) return <SettingsRow title="Save links from other apps" description={status ?? (share === 'install'
		? 'Add Crate to your home screen, then share links to it from any app.'
		: <span>Select <strong>Share</strong> → <strong>Crate</strong> in any app to save a link.</span>)} />;
	return <>
		<Button size="touch" className="settings-navigation-row" onClick={onShortcut} disabled={!ready || !connected || encrypted}>
			<span>Save to Crate shortcut</span><ChevronRight size={16} aria-hidden="true" />
		</Button>
		{(status || encrypted) && <SettingsRow description={status ?? 'Not available in encrypted vaults. Save links here or in Obsidian.'} />}
	</>;
}
