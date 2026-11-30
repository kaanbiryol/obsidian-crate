---
title: Encryption
description: Enable optional end-to-end encryption, see what works differently, connect your devices, and keep your recovery key safe.
---

End-to-end encryption means your server stores only scrambled data. Your devices encrypt notes before uploading them, so not even whoever runs the server can read them. It works on both Cloudflare and self-hosted servers.

Encryption is optional and off by default. Updating Crate never turns it on.

:::caution[Some features aren't available with encryption]
Because your server can't read your data, it can't do some work for you. For example, there's no iPhone **Save to Crate** shortcut, your server doesn't download saved articles in the background, and alerts show shorter text. Read [What works differently](#what-works-differently) before you turn encryption on, and check that you don't rely on any of it.
:::

## What works differently

Everything not listed here works the same with or without encryption.

### Sync and storage

- **Files can be at most 36 folders deep.** Encrypted names take more room. Setup stops if a synced file is nested deeper, and deeper files created later don't sync.
- **Storage use grows by about a third.** A 5 GB vault uses about 7 GB of file storage.
- **Turning it on uploads the whole vault again.** A large vault can reach [Cloudflare's daily write limit](/docs/getting-started/limits/#cloudflares-free-daily-limits). Setup picks up where it stopped after 00:00 UTC.
- **Renaming or moving a file uploads it again.** The server can't move encrypted files, so renaming a large file takes as long as uploading it.
- **A self-hosted server syncs files up to 128 MB.** Without encryption, it can allow up to 1 GB on desktop. See [Sync larger files](/docs/reference/self-hosting/#sync-larger-files).
- **Deleted file search works in steps.** File names are searched on your device, not the server. If a deleted file doesn't show up, select **Load more**.
- **Crate updates install without asking.** Other devices install a Crate update on their next sync. See [Crate updates](/docs/features/sync/#crate-updates).

### Reading

- **No iPhone shortcut.** **Save to Crate** can't encrypt notes, so encrypted vaults don't offer it. Save links in the web app or in Obsidian.
- **Your server doesn't download articles on its own.** It downloads only while you save in the web app, with one try of up to about a minute. A link that fails stays a link until a device selects **Try again**.
- **Try again in the web app brings back text, not images.** Select **Try again** in Obsidian to save the article's images too.
- **Your server keeps smaller article images.** See [Reading images](/docs/getting-started/limits/#reading-images).
- **Deleting an article in the web app removes up to 30 of its images.** Any others stay in the article's image folder. Delete them in Obsidian.
- **Reading notes over 1 MB don't open in the web app.** They don't appear, or show an older version that won't open. Read them in Obsidian.
- **Offline copies need images under 12 MB.** An article with a larger image can't be saved for offline reading in the web app.

### Reminders and alerts

- **Up to 100,000 notes in the reminders folder.** Archive notes count too. Past that, the web app can't load your reminders.
- **Alert text is shorter.** Alerts show up to about 800 characters of a reminder's title and 160 of its description, fewer with emoji or non-Latin text. Open Crate for the full text.
- **Alerts can show generic text.** When the browser can't unlock the alert within 3 seconds, for example in Safari when the keys are in the Home Screen app, it reads "Crate reminder". Open Crate to see which one.
- **Alerts need smaller project notes.** A project note with more than 10,000 reminders, or too much reminder data, stops sending encrypted alerts until you split it into smaller projects. Its reminders stay readable and editable.

### Keys and devices

- **Each device and web app must be unlocked.** Use your recovery key or approve it from an unlocked device. See [Connect another device](#connect-another-device).
- **Unlock requests expire after 5 minutes.** Approve a **Connect with Obsidian** or **Request keys** request within 5 minutes. After three tries in 5 minutes, Crate asks you to wait before trying again.
- **Keys can't be changed.** There's no way to replace your recovery key or the keys that encrypt your notes. Disconnecting a device or web app removes its access to the server, not keys it already has.
- **Turning it off resets the server.** The server copy and its history are deleted, then one device uploads its vault without encryption. See [Turn encryption off](#turn-encryption-off).

## Enable encryption

### What will happen

Turning encryption on starts the server copy fresh from one device:

1. Crate syncs this device.
2. It deletes everything on the server, including file history and saved checkpoints.
3. It uploads this device's vault, encrypted.
4. Your other devices and web apps are disconnected and need to reconnect with your recovery key.

Your local vault stays ordinary, readable files.

### Before you start

- [ ] Read [What works differently](#what-works-differently) and check that you don't rely on a feature encryption changes.
- [ ] Pick the Obsidian device whose vault should become the new server copy.
- [ ] Update Crate on your devices and your server.
- [ ] Sync your other devices, and let web apps finish pending saves, so their changes reach the server.
- [ ] Make a separate backup of your vault.
- [ ] Close other devices and apps that edit the vault until setup finishes.

### Turn it on

1. Open **Settings → Crate → Sync → End-to-end encryption** and select **Enable encryption**.
2. Select **Copy** and save the recovery key somewhere safe outside your vault, such as a password manager.
3. Select **I’ve saved it outside my vault.** Review **What changes with encryption?**, then select **Enable encryption**.
4. Read the confirmation. It lists what will be deleted from the server and which devices must reconnect.
5. Type **encrypt**, then select **Delete server copy and encrypt**.
6. Keep Obsidian open until setup finishes. Sync and notifications pause while Crate replaces the server copy.

<details>
<summary>If setup stops or is interrupted</summary>

- If this device has sync errors or conflicts, setup stops before deleting anything. Resolve them and try again.
- If a synced file is nested more than 36 folders deep, setup stops before deleting anything. Move it higher and try again.
- If your server is still downloading saved links, setup asks you to wait and try again later.
- If setup is interrupted, select **Retry** in the dialog, or go back to the same settings and select **Resume reset**, then **Resume**. Keep your saved recovery key and this device's Crate configuration until it finishes.

</details>

### After turning encryption on

Your other devices are disconnected. Reconnect each one:

- **Obsidian devices:** open **Settings → Crate → Account and devices**, select **Disconnect this device**, connect again, and [unlock it](#obsidian). Files on those devices are kept and may sync back, so review them first if you want only the first device's contents.
- **Web apps:** select **Log out** and open a fresh setup link. Logging out discards that browser's drafts and pending edits.
- **Notifications:** turn them on again on each device that should receive them.

## Connect another device

### Obsidian

[Connect the device to the same server](/docs/getting-started/devices/#another-obsidian-device), then unlock it before syncing:

- **Added with Add a device:** keep **Add a device** open on your first device. Check that both screens show the same code, select **Approve** there, then **Confirm and unlock** on the new device.
- **Otherwise, or if that screen closed:** open **Manage encryption** in Crate's Sync settings on the new device. Enter your recovery key and select **Unlock vault**, or select **Request keys** and approve the request on an unlocked Obsidian device under **Manage encryption → Connect web app**.

### Reading and Reminders web app

You can unlock the web app from an Obsidian device, without typing your recovery key:

1. In the web app, select **Connect with Obsidian** on the unlock screen.
2. On an unlocked Obsidian device, open **Settings → Crate → Sync → Manage encryption → Connect web app** and select **Connect**.
3. Compare all three groups of numbers on both screens. Select **Approve** in Obsidian only if they match, then **Confirm and unlock** in the web app after checking the same code.

This passes along the keys that unlock Reading and Reminders, without copying your recovery key. Existing drafts and queued changes are kept. Approve within 5 minutes, or the request expires and you start again; after three tries in 5 minutes, wait before trying again. No unlocked Obsidian device nearby? Select **Use recovery key instead**.

On iPhone, Safari and the Home Screen app store keys separately. After installing, open the Home Screen app and pair again if it asks to unlock.

## Keep your recovery key

:::danger[Crate can't recover a lost key]
If you lose your recovery key and every unlocked device, your encrypted server copy is gone for good. Keep the key outside your vault, for example in a password manager.
:::

To save another copy, open **Manage encryption → Recovery key → Copy** on an unlocked Obsidian device.

Only unlock the web app on devices you trust: once unlocked, it can decrypt your whole vault, not only Reading and Reminders.

Encryption protects data from when you turn it on. Earlier exports, backups, and copies on other devices stay as they were.

## What stays private

Your notes, attachments, file and folder names, file history, settings, reminder text, notification text, and Reading articles, links, tags and highlights are all encrypted.

Your server can still see some details about your data, such as folder structure, file sizes, and when reminders are due. To get a page title for a pasted link, or to download an article saved from the web app, the server fetches that link without storing it. It can't read or change your notes, but someone who controls it could bring back an older version of a file or a note you deleted. The [encryption reference](/docs/reference/e2ee-implementation/#protection-boundary) lists exactly what the server can see.

## Turn encryption off

Turning encryption off doesn't decrypt the server copy. Instead, it starts the server copy fresh from one device without encryption:

1. On the Obsidian device whose vault should become the new server copy, open **Manage encryption**.
2. Under **Turn off encryption**, select **Turn off**.
3. Read what will be deleted, type **reset** under **Confirm data loss**, then select **Reset sync and turn off encryption**.

:::caution[This deletes the server copy]
Crate syncs this device first and stops if that sync has errors or conflicts, or if the server has a file this device doesn't, such as one waiting for review. The reset then deletes your server files and file history, and uploads this device's files without encryption. Files this device doesn't sync, such as excluded folders, are lost.
:::

Afterwards, other Obsidian devices must reconnect, and web apps must log out and use a fresh setup link. A device that synced this vault encrypted refuses to send notes to a server without encryption. On that device, select **Enable encryption** in Crate's Sync settings, then **Sync without encryption** in the dialog that opens. Save any pending browser work before logging out. Keep your old recovery key for any encrypted backups.

For more detail, see the [privacy policy](/privacy/) and the [encryption reference](/docs/reference/e2ee-implementation/).
