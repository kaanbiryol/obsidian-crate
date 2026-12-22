---
title: Vault sync
description: Keep your Obsidian vault in sync, review pending changes, and understand what Crate transfers.
---

Crate keeps the same vault on all your Obsidian devices, through a server you own. Your notes stay ordinary files on each device, so you can stop using Crate at any time and keep everything.

Just connected? Start with [your first sync](/docs/getting-started/first-sync/). After that, run **Crate: Sync now** whenever you like, or let Crate sync for you.

:::note[Using encryption?]
A few sync behaviors change in an [encrypted vault](/docs/features/encryption/). For example, renaming a file uploads it again and files can be at most 36 folders deep. See [Sync and storage](/docs/features/encryption/#sync-and-storage).
:::

## Sync automatically

Turn on **Settings → Crate → Sync → Automatic sync**. Crate then syncs a few seconds after you edit, when Obsidian starts or comes back to the foreground, and when it notices changes from your other devices.

Automatic sync is a per-device setting, so turn it on for each device where you want it.

:::note[Keep Obsidian open on mobile]
Phones pause apps in the background, and sync pauses with them. Before switching devices, let sync finish on the first one.
:::

<details>
<summary>Fine-tune timing</summary>

Under **Sync → Sync options**:

| Setting | What it does |
| --- | --- |
| **Sync delay after editing (seconds)** | Shown while **Automatic sync** is on. How long Crate waits after you stop typing. The default is 5 seconds; 0 syncs right away. |
| **Check for remote changes** | How often your Obsidian devices look for edits from each other. It applies to all devices. The default is every 5 minutes. **Off** stops these checks, but edits, startup, and resume still sync. With **Automatic sync** off, this setting stays available and changes found show as **Changes on server** instead of syncing. |

</details>

## Take a break from syncing

- **Sync only when you ask:** turn off **Automatic sync**. A sync that is already running still finishes.
- **Stop right now:** select **Stop sync** on the **Pending** tab of Sync activity, or run **Crate: Stop sync**. This also turns off automatic sync on this device until you turn it back on.

The web app and reminder notifications keep working either way, because they use your server directly.

## See what's about to sync

Run **Crate: Show sync activity** and open **Pending** to see every file waiting to sync. Select a file to see what you changed since this device last synced it.

Each plugin shows as one row with its name, such as **Dataview** marked **Plugin updated**, so another device never gets only part of a plugin. Its settings show as a separate row.

![Sync activity with one pending note, showing the line that changed since the last sync](../../../assets/screenshots/crate-sync-pending.png)

The button below the list sends the checked files and gets changes from your other devices. Its label tells you what it will do, such as **Sync 3 files**, and it reads **Stop sync** while a sync runs.

To hold a file back, uncheck it. It stays on this device, untouched by changes from other devices, until a later sync. This applies only to that one sync: **Crate: Sync now** and automatic sync always send everything. With automatic sync on, the list has no checkboxes, so turn it off first if you want to choose exactly what goes.

<details>
<summary>Good to know</summary>

- The comparison shows your local edits only, not newer edits from another device.
- If you undo an edit, the file can stay in the list, labeled **Unchanged**, until the next sync.
- Images, PDFs, and very large files show a size summary instead of a text comparison.
- Select several rows with Shift-click or Cmd/Ctrl-click. Right-click a file to open it in Obsidian or show it in your file manager.

</details>

### Throw away local changes

If you want to give up edits on this device, right-click the file and choose **Discard 1 item…** (or select several files first). The file goes back to the version this device last synced, and files you added on this device move to the trash. The server copy never changes.

Check the file names in the confirmation before you continue. If you change your mind, Crate keeps a copy of what it replaced in `<vault config>/plugins/crate/discard-recovery/`.

## What syncs

Everything in your vault syncs: new files, edits, renames, deletions, and attachments. A few things stay local:

- Crate's own plugin folder. Install and connect Crate on each device separately. Updates still reach your devices; see [Crate updates](#crate-updates).
- Workspace layout, conflict copies, and common temporary files.
- Files over 25 MB. They stay on the device and show up as sync errors. A [self-hosted server](/docs/reference/self-hosting/#sync-larger-files) can raise this limit for desktop devices.

Your other plugins and their settings sync too. After they download, restart Obsidian to load them.

New attachments download on their own. When an existing image, PDF, or other attachment changes, Crate asks you to [review it](/docs/troubleshooting/conflicts/#attachments-and-binary-files) instead of overwriting it.

## Use one sync tool per vault

If another tool, such as Obsidian Sync or iCloud Drive, also syncs the same vault, both write the same files. That causes duplicates and conflicts, and a deletion made by one spreads through the other.

To move a vault to Crate, turn off the other sync tool for that vault first, or move the vault out of a synced folder such as iCloud Drive. A backup tool that only copies your vault elsewhere is fine, and recommended.

## Crate updates

Update Crate on one device and your other devices get the same version on their next sync. Restart Obsidian on each device to load it.

Until you sync, the device you updated lists the update in sync activity as a **Crate** row marked **Plugin updated**.

- In an encrypted vault, the update installs on its own, because only your own unlocked devices can create it.
- Without encryption, Crate shows a notice first. Select **Install update** to accept it.
- If you dismiss the notice or the install fails, open **Settings → Crate → Sync** and select **Install** next to the waiting version. A failed install says why in a notice. Crate keeps reporting your current version until an install finishes, and a retry or the next start completes one that stopped partway.
- Updates never downgrade Crate or change its settings.

To turn this off on a device, open **Settings → Crate → Sync → Sync options** and turn off **Sync Crate updates**.

## Keep files on one device

Some files shouldn't leave a device, such as private folders, huge design files, or plugins that store passwords or device-specific paths.

1. Open **Settings → Crate → Sync → Sync options → Excluded files and folders**.
2. Add one pattern per line. End folders with `/`. You can use `*` and `?` as wildcards.
3. Select **Preview files** to check what matches.

```text
Private/
*.psd
.obsidian/plugins/example-plugin/
```

This keeps the `Private` folder, all Photoshop files, and one plugin's files local. Use the real plugin folder name, and your own configuration folder if it isn't `.obsidian`.

Crate never syncs hidden files or folders inside other folders, such as `Projects/.git/`. Hidden files and folders at the top of the vault, like `.obsidian`, do sync.

Exclusions apply to all your Obsidian devices. Adding a rule stops future syncing but leaves existing copies on the server. To remove those too, select **Review and remove** under **Remove excluded server files**. Your local files are kept, and the server copies stay recoverable for your history period.

## When something goes wrong

- **Two devices changed the same note:** Crate keeps both versions for you to compare. See [Resolve conflicts](/docs/troubleshooting/conflicts/).
- **You need an earlier version:** restore one file or your whole vault from [History and recovery](/docs/troubleshooting/recovery/).

:::note[Deletions sync too]
Deleting a file on one device deletes it on your other devices too. You can [recover it](/docs/troubleshooting/recovery/#get-back-a-deleted-file) for your history period, 30 days by default. For anything older, keep a separate backup.
:::
