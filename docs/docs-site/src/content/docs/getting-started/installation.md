---
title: Install Crate
description: Install Crate from Obsidian's community plugins, try pre-releases with BRAT, or install release files manually.
---

Crate is an Obsidian plugin, so you install it inside Obsidian on each device where you want it. You need **Obsidian 1.13.0 or newer**.

Crate is in beta, so keep a separate backup of your vault.

## Install from community plugins

1. In Obsidian, open **Settings → Community plugins**. Enable community plugins if asked, then select **Browse**.
2. Search for **Crate**, install it, and enable it.

You can also start from the [Crate listing](https://community.obsidian.md/plugins/crate), or [open Crate in Obsidian](obsidian://show-plugin?id=crate) directly.

Crate is now installed. Open **Settings → Crate** to finish setup.

## What next?

- **Sync your vault or use the web app:** [choose where your server runs](/docs/getting-started/hosting/), either your Cloudflare account or your own computer with Docker.
- **Just try it on this device:** in **Settings → Crate → Features**, turn on **Reading → Enable reading** or **Reminders → Enable reminders**, then run **Crate: Add link to reading list** or **Crate: Create reminder** from Obsidian's command palette. Both work without a server. Crate shows the folder each feature will use before it changes any notes.

When you're ready, follow [Reading](/docs/features/reading/) or [Reminders](/docs/features/reminders/) for everyday use, and [Choose and manage features](/docs/features/settings/) to adjust your setup.

<details>
<summary>Install release files manually</summary>

Download `main.js`, `manifest.json`, and `styles.css` from the same [Crate release](https://github.com/kaanbiryol/obsidian-crate/releases). Put them in this folder inside your vault:

```text
.obsidian/plugins/crate/
```

Reload Obsidian, then enable **Crate** under **Settings → Community plugins**. If your vault uses a custom configuration folder, use it instead of `.obsidian`.

</details>

<details>
<summary>Try pre-releases with BRAT</summary>

Community plugins only offer regular releases. To try pre-releases sooner, install **BRAT** from **Settings → Community plugins**, then open **Settings → BRAT**, select **Add beta plugin** and enter:

```text
kaanbiryol/obsidian-crate
```

If BRAT gives you trouble, see [BRAT's installation guide](https://tfthacker.com/brat-quick-guide).

</details>

Want to work on the plugin itself? Follow the repository's [build-from-source instructions](https://github.com/kaanbiryol/obsidian-crate#install-from-source).
