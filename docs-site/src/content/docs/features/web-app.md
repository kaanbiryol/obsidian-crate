---
title: Use the web app
description: Install Crate on your phone, use Reading and Reminders outside Obsidian, and understand offline access.
---

The Crate web app puts your reading list and reminders on your phone, no Obsidian needed. It runs from your own Crate server and installs to your Home Screen like a regular app.

It works with your Reading and Reminders folders only. For your whole vault, use Obsidian with the Crate plugin.

![Reminders in the web app on iPhone](../../../assets/screenshots/phone-reminders-today.png) ![Reading library in the web app on iPhone](../../../assets/screenshots/phone-reading-library.png)

:::note[Using encryption?]
The web app needs to be unlocked in an [encrypted vault](/docs/features/encryption/), and a few features aren't available, such as the iPhone shortcut. See [What works differently](/docs/features/encryption/#what-works-differently).
:::

## Connect for the first time

1. On a connected Obsidian device, finish a sync.
2. Open **Settings → Crate → Crate web app**.
3. Select **Open app** to use this device, or **Set up on phone** to show a QR code. **Copy link** gives you the same link to send to another device. In Obsidian mobile the button reads **Set up on another device**.
4. Open the link or scan the code on the device you want to connect.
5. Open a reminder or article you know is synced to check you're looking at the right vault.

Once connected, Obsidian can close. Your server needs to stay available.

:::caution[Keep connection links private]
Anyone with the link can open your library and reminders. If a link expires, create a new one in Obsidian.
:::

With encryption, follow the [unlock instructions](/docs/features/encryption/#reading-and-reminders-web-app) if the app asks.

## Requirements

Use an up-to-date phone and browser:

- **iPhone:** Safari on a current iOS. Crate is tested on iOS 27.
- **Android:** a current Chrome. Crate is tested on Android 17 with Chrome 145. Other browsers may work but aren't tested.

Older browser versions can show layout, scrolling, or navigation problems. If the web app doesn't behave as described here, update your browser first.

## Install on your phone

**iPhone or iPad:** open the connected app in Safari and select **Share → View More → Add to Home Screen**. Keep **Open as Web App** on, select **Add**, then open the new icon within ten minutes. If you miss that window, use a fresh link. The installed app may ask you to unlock encryption again, because Safari and the Home Screen app keep keys separately.

**Android:** use your browser's install or add-to-home-screen option, then open Crate from the new icon. The wording varies by browser. You can also just keep using the browser tab.

Installing doesn't turn on alerts by itself. To get them, follow [notification setup](/docs/features/notifications/) in each app that should receive them.

## Make it yours

Open **Settings** in the web app to adjust appearance and preferences. Under **Tabs**, choose **Open app to** and reorder the tabs. Pick **Reading** to start in your library, or **Today** to start with your reminders.

These preferences, including theme and list style, belong to this browser or installed app; on a phone, the browser and the Home Screen app keep their own. Feature switches, folders, and the notification schedule are managed in [Obsidian's Crate settings](/docs/features/settings/).


## Save links from other apps

Share a link from any app straight into your Reading list.

### iPhone

With iOS 27 or later, open **Settings → Install → Save to Crate shortcut** in the web app and follow the steps to install and pair **Save to Crate**. After that, select **Share → Save to Crate** from any app. The shortcut needs a connection. It saves without opening anything. If a link can't be saved, the shortcut shows **Couldn't save to Crate** with the reason, so no message means the link is in your Reading list. The checkmark iPhone shows when a shortcut ends appears either way.

You can also get the shortcut from [Crate’s iPhone shortcut page](/shortcuts/v1/): select **Download shortcut**, then **Add Shortcut**, and return to **Save to Crate shortcut** in the web app to connect it. If the page says the shortcut isn't available yet, use **Reading → Save a link** until it is. Logging out of the web app you paired from, or removing that session from connected devices in Obsidian, also disconnects the shortcut.

The shortcut isn't offered in [encrypted vaults](/docs/features/encryption/#reading). Save links in the web app or in Obsidian instead.

### Android

In browsers that support sharing to web apps, install the web app, then select **Share → Crate**. Crate opens and saves the link right away, offline too. If this browser isn't connected to Reading yet, the link stays on the device and is saved once you connect. It works with encrypted vaults too.

## Before going offline

Your library stays on your server, and the web app loads it a page at a time. Offline, it lists only the articles you saved with **Save for offline**, and search looks through their titles.

| What you're doing | Offline |
| --- | --- |
| Viewing reminders | Reminders you've already loaded stay readable. |
| Creating, editing, or completing a reminder | Reconnect first. A change you already submitted stays pending until it's confirmed. |
| Reading articles | Articles you saved with **Save for offline** are listed and stay readable. The rest of your library needs a connection. |
| Saving links or editing saved articles | Changes wait on this device until you reconnect. Downloading new article text needs a connection. |
| Playing a saved YouTube video | Needs internet; Crate doesn't download videos. Saved transcripts stay readable. |

Your browser can clear its storage, and so can you. Think of the offline copy as a convenience, and let pending saves finish while the app is open and online.

## Check a pending save

Open **Settings → Sync** in the web app to see where Reading and Reminders stand, and select **Refresh all** to check again. If a change needs review, use the app's review or retry action and compare it with the confirmed version.

:::caution[Export before you clear or sign out]
Use **Export Reading data** or **Export unsynced reminders** when offered. If your session expires, pending work is kept for recovery. Selecting **Log out and clear device data** deletes offline data and drafts for both features on this device.
:::

For a stuck save, expired session, or missing offline copy, see [History and recovery](/docs/troubleshooting/recovery/#pending-work-in-the-web-app).
