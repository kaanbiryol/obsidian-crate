# Plugin UI

Obsidian-only presentation: dialogs and the settings tab. Shared tokens, components and visual rules are in [UI styling](ui-styling.md).

## Sync status

`plugin/sync-status.ts` owns the sync indicator's lifetime. It shows a status bar item
on desktop (`ui/sync-status/status.ts`) and view header actions on mobile (see below).
The indicator appears once the sync runtime is initialized, while it initializes, or
after an initialization error. A state change and a progress tick render together once,
and a one-minute interval keeps "Synced 5m ago" current.

Both hosts render the React `StatusBarIndicator` (`ui/sync-status/StatusBarIndicator.tsx`),
which picks a state for the shared `SyncIndicator` dot; neither shows text. The label is
the element's `aria-label`, which Obsidian also shows as its tooltip. On desktop it reads
"Open sync activity. {label}." with a longer explanation for some states. Selecting the
item, or pressing Enter or Space, opens Sync activity; a mouse press keeps focus in the
editor.

| Indicator | When | Label |
|---|---|---|
| Error | The last sync failed, or conflict copies need review | "Last sync had errors"; "1 conflict" or "{N} conflicts" while idle with conflicts |
| Offline | The server cannot be reached | "Server unavailable", with the last error in the tooltip |
| Syncing | A sync runs, or startup is still checking local files | The current phase from `formatSyncProgress` in `ui/activity/progress-label.ts`, such as "Uploading 3 of 10 files"; "Checking local files…" during startup checks |
| Pending | Local changes wait to sync | "1 change pending" or "{N} changes pending" |
| Pending | With automatic sync off, the server has changes a sync would bring here and no local changes wait | "Changes on server" |
| Synced | A sync has completed | "Synced just now", "Synced 5m ago", "Synced 2h ago" |
| Cached | No sync has run yet | "Not synced yet" |

Labels come from `describeSyncStatus` in `ui/activity/activity-status.ts`, which Sync
activity uses for the same phrases; only the conflict count is added by the indicator.
Indicator styles key off the SVG's `data-visual-state`, which `useSyncIndicatorMotion`
derives from the state. The status bar element also sets `data-status`, which no
stylesheet reads.

## Sync status on mobile

Obsidian mobile hides plugin status bar items, so `ui/sync-status/header-status.ts` adds the
shared sync indicator to each main-area view header instead; selecting it opens
sync activity. On mobile a failed sync also shows one notice until a sync
succeeds again, except offline and revoked access, which have their own notices.
On every platform, a sync that rewrites files in the configuration folder asks
once per session for a restart, because Obsidian reads most settings at launch.

## Plugin dialogs

Native dialogs use `SharedModal`; React content in an Obsidian shell uses
`ModalLayout`. Both use `ModalHeader`, 16px body insets, and a 12px/16px footer.
`ui/plugin/shared-modal.ts` owns `SharedModal`, its shell classes and the native
footer/action builders with the same layout as React's `crate-modal-actions`.
Buttons use the shared action mixins and semantic
variants, with 44px touch targets. Footers stay outside scrolling content.
Encryption setup retains a stable height through loading, progress and completion;
file history, conflict review and editor/picker sheets retain their workspace sizing.
Reminder deletion also uses `ModalLayout`, including its disabled close control
while deletion is pending. Diagnostics uses `SharedModal` and the shared text field.

`ui/cloudflare/SettingsDisclosure.tsx` and `ui/plugin/settings-disclosure.ts` provide React and native
disclosure adapters, including an
inline variant for dialog sections. `_native-settings.scss` owns native `Setting`
row spacing, labels, descriptions and buttons inside shared native dialogs.
The main settings page retains its existing styles in `plugin/_settings.scss`
and `plugin-ui/_settings-alignment.scss`. Use these components and the dialog/settings tokens in `_tokens.scss`
instead of adding feature-specific row or footer geometry. Narrow dialogs stack
fields and multiple row actions; async callbacks, focus ownership and persistence
remain in the feature adapters.

## Plugin settings disclosure

Plugin settings use four top-level groups: **Sync** for connection status,
sync options, and web app access; **Features** for the matching **Reminders**,
**Reading**, and **Notifications** disclosures, where Reminders and Reading also
show without a server; **Appearance** for **List style**; and **Management** for
**Account and devices**, **Usage**, **Server**, and **Troubleshooting**. **Usage**
shows Cloudflare account metrics and allowances when an account is configured. Feature switches
live inside their disclosures. Collapsed rows summarize folder choices or status.
The web-app row has two visible actions: **Open app** and **Set up on phone** (**Set up on another device** in
Obsidian mobile). Setting up a device opens a QR dialog with **Copy link**; if clipboard
access fails, the same dialog reveals a read-only setup link.
Collapsed folder and timing summaries show current choices. Reminder display
preferences disappear when local reminders are off; folder selection stays
available. **Notifications** shows while Reminders is on. Without a server it
appears on desktop only, with **Desktop notifications** and a local all-day time;
with a server **Desktop notifications** sits under **Push notifications**.
**Appearance** shows without a server.
Reading folder selection stays available while disabled because server folder
changes require Reading to be off.

**Account and devices**, **Usage**, and **Server** mount their contents on first expansion;
the notification toggle, schedule, and device controls mount when **Notifications**
opens. The collapsed status and notification toggle check the shared server policy.
Device lists are not fetched for collapsed sections. Management sections avoid
redundant nested accordions. Saved recovery operations surface a review action
at the top; update notices remain visible outside **Server**.

Native details/summary controls support keyboard expansion. Stable section keys
preserve expansion, control focus, and scroll across settings rerenders, even
when summary values change or expanded sections mount lazily.

`CrateSettingTab` implements `getSettingDefinitions()`. One `render` definition holds
all the sections, and its cleanup saves the view and removes their listeners.
`settings-search.ts` lists every setting for Obsidian's settings search in a hidden
group; selecting a result opens the right disclosure and shows the real row. Obsidian
keeps the definitions from registration until the next `update()`, so conditions must be
`visible` functions. When adding, renaming or removing a settings row, update its entry
there. `tests/browser/plugin/settings-tab-test.mjs` fails when the two differ.

Plugin disclosure rows use the same 16px content inset as settings cards, a subtle
border, a trailing CSS chevron, and smaller secondary summaries. Section headings
use a 20px/8px spacing rhythm. Expanded controls sit inside the disclosure without
nested card backgrounds. Narrow panes stack fields and multi-button actions below
their labels; buttons retain 44px targets. All colors come from Obsidian theme
variables and native summary keyboard behavior is preserved.

Encrypted app unlock defaults to **Connect with Obsidian**, with manual recovery
behind **Use recovery key instead**. Both app sections share this view. Pairing
uses one selectable, tabular comparison code, short instructions and existing
buttons; it does not expose key text fields. The Obsidian approval uses
`SharedModal` and native `Setting` buttons. Keep the code hidden until both peers
have completed the handshake and make approval an explicit action.

## Testing notes

Choosing and running suites is covered in [testing](testing.md).

### Plugin navigation parity

After building the plugin, run
`node scripts/visual-test-run.mjs tests/visual/plugin-navigation.spec.ts tests/visual/plugin-navigation-webkit.spec.ts --workers=2`.
The Shadow DOM fixture covers the production plugin navigation shell at narrow and
wide widths, Today/Upcoming selection, project Back and retained scroll/focus,
Reading search and article return, keyboard/held dock expansion, disabled features,
rapid switching, reduced motion, and compact project sheets. Run `node tests/browser/pwa/pwa-dock-test.mjs` and
`node tests/browser/pwa/pwa-schedule-test.mjs` after rebuilding the Worker for the shared
components’ PWA adapters. Actual Obsidian panes, popout windows and mobile navbar
insets still require host/device acceptance.

### Plugin dialog consistency

After building the plugin, run `npm run test:plugin-dialogs`. It compares computed
header, body, footer, row and button geometry across native dialogs,
and exercises reminder deletion in Shadow DOM. Coverage includes Chromium/WebKit,
light/dark themes, desktop/phone/short screens, narrow dialog containers,
clipboard actions, expanded disclosures and pending-delete dismissal. The encryption
suite also checks stable loading/progress/completion geometry and recovery-key
acknowledgment. Screenshots are saved under `.generated/plugin-dialog-review/` and
`.generated/encryption-ui-review/`. CI runs it in the third editor shard.

The group also renders the production settings tab in several connection states, follows
every settings search result to its row, and checks that updates and reopening keep the
view. Screenshots are saved under `.generated/settings-tab-review/`.

Set `CRATE_PLUGIN_CSS_PATH` to an isolated plugin build's stylesheet when another
build is using `dist/`. `CRATE_OBSIDIAN_CSS_PATH` optionally overlays a locally
extracted Obsidian `app.css` in the dialog and settings harnesses. These fixtures do not replace
manual acceptance in Obsidian, community themes, or physical iOS/Android devices.
