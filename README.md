# Crate

Self-hosted Obsidian vault sync, reminders and reading list on Cloudflare or your own server.

![Crate in Obsidian on desktop, with the reminders web app on a phone](docs/images/crate-overview.png)

Crate is an Obsidian plugin for people who want to own the infrastructure behind their vault sync. Deploy into your own Cloudflare account, or run the same Worker on your own computer with Miniflare and persistent local storage. Crate is not a hosted service and does not require a Crate account.

## Features

- **Vault sync** across desktop and mobile, with attachments, deletes and renames, file history (30 days by default, 7 to 90 available, or up to a year on your own server), and conflict copies instead of silent overwrites
- **Your infrastructure:** file contents in your R2 bucket, metadata in your D1 database, deployed through Cloudflare sign-in without giving the plugin an account API token
- **Local hosting:** run the same server on your own computer or in Docker, with no Cloudflare account required
- **Reminders** stored as Markdown in your vault, with `reminders`, `reminders-today` and `reminders-upcoming` query blocks, push notifications through your own Worker, and desktop notifications from Obsidian without a server
- **Reading** list for saved links, articles and YouTube transcripts, with highlights stored as ordinary Markdown
- **Web app** for reminders and Reading on your phone, installable to the Home Screen and usable without Obsidian open
- **Optional end-to-end encryption** for notes, attachments, history and reminder text. A few features aren't available with it; see [what works differently](https://crate.kaanbiryol.com/docs/features/encryption/#what-works-differently)

## Documentation

Start with the [documentation site](https://crate.kaanbiryol.com/docs/): [install the plugin](https://crate.kaanbiryol.com/docs/getting-started/installation/), [choose your hosting](https://crate.kaanbiryol.com/docs/getting-started/hosting/), then [connect your devices](https://crate.kaanbiryol.com/docs/getting-started/devices/). Feature guides cover [vault sync](https://crate.kaanbiryol.com/docs/features/sync/), [reminders](https://crate.kaanbiryol.com/docs/features/reminders/), [Reading](https://crate.kaanbiryol.com/docs/features/reading/), the [web app](https://crate.kaanbiryol.com/docs/features/web-app/), [encryption](https://crate.kaanbiryol.com/docs/features/encryption/) and [practical limits](https://crate.kaanbiryol.com/docs/getting-started/limits/).

For operators and contributors:

- [Deploying and operating the server](docs/deployment.md), including R2 activation and billing, updates, and [deleting a server](docs/deployment.md#delete-a-crate-server)
- [Run on your own computer or in Docker](docs/self-hosting.md)
- [Architecture](docs/architecture.md), [sync pipeline](docs/sync-pipeline.md), [Worker API](docs/worker-api.md), [testing](docs/testing.md)
- [Contributing](CONTRIBUTING.md) and [release preparation](docs/releases.md)

## Install

Crate needs Obsidian 1.13.0 or newer. Until it's in Obsidian's community plugin catalog, install it with [BRAT](https://github.com/TfTHacker/obsidian42-brat): open **Settings → BRAT**, select **Add beta plugin**, enter `kaanbiryol/obsidian-crate`, then enable **Crate** in **Settings → Community plugins**. You can also copy `main.js`, `manifest.json` and `styles.css` from a [release](https://github.com/kaanbiryol/obsidian-crate/releases) into `<Vault>/.obsidian/plugins/crate/`. See the [installation guide](https://crate.kaanbiryol.com/docs/getting-started/installation/) for step-by-step instructions.

## Install from source

Requires Obsidian 1.13.0 or newer, and either a Cloudflare account with R2 enabled or a computer to run the [local server](docs/self-hosting.md). Building needs Node.js and npm; see `.nvmrc` and `package.json` for the supported version.

```bash
git clone https://github.com/kaanbiryol/obsidian-crate.git
cd obsidian-crate
npm install
npm run build
```

Copy `dist/main.js`, `manifest.json` and `dist/styles.css` into `<Vault>/.obsidian/plugins/crate/`, reload Obsidian, and enable **Crate** in **Settings → Community plugins**. Then open **Settings → Crate** and select **Connect with Cloudflare** (activate R2 first; see [R2 activation and billing](docs/deployment.md#activate-r2-before-connecting)), or connect to a [local server](docs/self-hosting.md).

Automatic sync is off by default on each device. After connecting, run **Crate: Sync now** for your first sync. Reading and Reminders stay off in a vault until you turn them on in the last setup step, **Choose what Crate manages in this vault**, or in **Settings → Crate**. Both name the folder each one will change.

## Accounts, costs and network use

- **Accounts and payment:** Crate has no account or payment of its own. Cloudflare hosting needs a Cloudflare account with R2 activated, which asks for a payment method and bills usage beyond the free allowance to you. Local hosting needs neither.
- **Network use:** sync, reminders and the web app talk only to your own Crate server. Signing in to Cloudflare, deploying and reading usage call Cloudflare's API, with sign-in returning through a static page on `crate.kaanbiryol.com` that stores nothing. Reading fetches the sites you save, plus a few public APIs, including FxTwitter, for some link types. Push notifications, when you turn them on, go through your device's push service.

See [privacy and data handling](docs/privacy.md) for the full list of hosts Crate contacts and why.

## Privacy and security

- Vault files go to your own server and storage. Crate has no hidden telemetry, fetches no remote code at runtime, and needs no Crate account.
- Like your other plugins, Crate's own release files (`main.js`, `manifest.json`, `styles.css`) sync between your devices through your server, so updating Crate on one device offers the same version on the others. Without encryption, each device asks before installing it; in an encrypted vault it installs on its own, because only your unlocked devices can create it. Turn this off per device with **Settings → Crate → Sync → Sync options → Sync Crate updates**.
- Secrets and Cloudflare credentials are kept in Obsidian's secret storage.
- When the web app saves a Reading link, your server downloads it but doesn't store the link or its images when encryption is on.
- Push notifications reach only devices where you allow them in the web app. Payloads are encrypted, and the push provider sees only delivery metadata.
- Optional [end-to-end encryption](docs/e2ee-implementation.md) hides note content from the server operator. Without it, the operator can read synced content.
- Sync is not a backup. Keep an independent backup of any vault you use with Crate.
- Remote deletions move local files to the vault's `.trash` folder.

See [privacy and data handling](docs/privacy.md) for the full data-flow details and the [privacy policy](https://crate.kaanbiryol.com/privacy/). Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

## License

Crate is licensed under the [MIT license](LICENSE). Licenses for bundled dependencies are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
