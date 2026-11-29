---
title: Notification problems
description: Fix blocked permissions, unconfirmed device registration, and reminders that do not send an alert.
---

Missing alerts don't affect your reminders. They're still safe in your notes.

For an alert to arrive, three things must be in place: notifications turned on for the vault, permission on your device, and the device registered with your server. Setting up for the first time? Start with [Set up notifications](/docs/features/notifications/).

## The app says "Off for vault"

Your device is registered, but alerts are paused for this vault.

1. In Obsidian, open **Settings → Crate**.
2. Turn on **Reminders → Enable reminders** and **Notifications → Push notifications**.
3. Reopen the web app to check its status.

## The app says "Install first"

On iPhone or iPad, alerts only work from the Home Screen app.

1. Open the connected app in Safari.
2. Add it to the Home Screen with **Open as Web App** on. Without it, the icon opens Safari, which can't receive alerts.
3. Open the installed app and turn on notifications there.

If the installed app asks you to connect again, follow the [installation steps](/docs/features/web-app/#install-on-your-phone).

## Notifications are blocked

1. Allow notifications for the site in your browser settings, and for the app in your phone or computer's notification settings.
2. Reopen Crate and register again.

If Crate shows **Retry**, select it to finish registering the permission you already gave. Focus modes and device notification settings can still silence an alert that arrived.

## The app says the subscription limit is reached

A vault can have 20 notification devices, and each web app connection 5. In Obsidian, open **Settings → Crate → Notifications → Notification devices**, select **Remove notification subscription** on a device you no longer use, then select **Retry** in the web app.

## A reminder didn't send an alert

Go through these in order:

1. **Check the time.** Make sure the reminder has the right future date and time, including the notification timezone and the time used for all-day reminders.
2. **Check it synced.** A reminder saved only in an offline Obsidian vault hasn't reached your server yet, so it can't be scheduled.
3. **Check the settings.** **Enable reminders** and the vault's **Push notifications** setting must both be on. Pausing Reminders also pauses alerts.
4. **Check the server.** It must be reachable. A Docker server's computer must stay awake, online, and running Docker.
5. **Check this device.** Make sure this web app session still has notifications on. If the session expired, reconnect and register again.

To test delivery, select **Settings → Crate → Notifications → Test notification → Send test** in Obsidian. After fixing a problem, set a reminder for a new time in the future to check scheduling too. Alerts you already missed may not be sent again.

## The alert only says "Crate reminder"

In an [encrypted vault](/docs/features/encryption/), the device unlocks each alert's text itself. If it can't within 3 seconds, it shows **Crate reminder** and **Open Crate to view your reminder** instead.

Open the app that receives the alerts, such as the Home Screen app on iPhone, and unlock it if asked. On iPhone, Safari and the Home Screen app keep keys separately, so unlocking in Safari doesn't help the Home Screen app.

## A project stopped sending encrypted alerts

The reminder issue says **Split this note into smaller projects to enable encrypted notifications**. The note has more than 10,000 reminders, or more reminder data than an encrypted vault can schedule. Its reminders stay readable and editable. Split it into smaller projects, or [archive completed reminders](/docs/features/reminders/#archive-completed-reminders), then sync.

## Still not working

Run **Settings → Crate → Troubleshooting → Run diagnostics** and check the results. [Get help](/docs/troubleshooting/get-help/) explains how to report the problem safely.

If you report the problem, include:

- Plugin and server versions
- Device and browser
- The reminder's due time and timezone
- The error you see

Leave out credentials and connection links.
