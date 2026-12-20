# Crate

Self-hosted Obsidian vault sync, reminders and reading list on Cloudflare or your own server.

![Crate in Obsidian on desktop, with the reminders web app on a phone](docs/images/crate-overview.png)

Crate is an Obsidian plugin for people who want to own the infrastructure behind their vault sync. Deploy it into your own Cloudflare account, or run the same server on your own computer or in Docker. There is no hosted service and no Crate account.

## Features

- **Vault sync** across desktop and mobile, with file history and conflict copies instead of silent overwrites
- **Your infrastructure:** your files live in your own Cloudflare account or on your own machine
- **Reminders** stored as Markdown in your vault, with notifications on your phone and desktop
- **Reading** list for saved links, articles and YouTube transcripts, with highlights in Markdown
- **Web app** for reminders and Reading on your phone, usable without Obsidian open
- **Optional end-to-end encryption** so your server can't read your notes

See the [feature guides](https://crate.kaanbiryol.com/docs/) for details.

## Install

Crate needs Obsidian 1.13.0 or newer. Install it from [Obsidian's community plugins](https://community.obsidian.md/plugins/crate): open **Settings → Community plugins → Browse** and search for **Crate**. The [installation guide](https://crate.kaanbiryol.com/docs/getting-started/installation/) also covers pre-releases with [BRAT](https://github.com/TfTHacker/obsidian42-brat) and installing release files by hand.

Then open **Settings → Crate** and connect to Cloudflare or a local server. See [choose your hosting](https://crate.kaanbiryol.com/docs/getting-started/hosting/) and [connect your devices](https://crate.kaanbiryol.com/docs/getting-started/devices/).

## Costs and privacy

- Crate is free and needs no Crate account. Cloudflare hosting needs a Cloudflare account and may bill you for usage beyond its free allowance; local hosting needs neither.
- Your vault only goes to your own server. Crate also contacts Cloudflare when you deploy, the sites you save to Reading, and your device's push service if you turn on notifications. There is no telemetry and no remote code.
- Without encryption, whoever runs the server can read synced content.
- Sync is not a backup. Keep an independent backup of your vault.

See [privacy and data handling](docs/privacy.md) and the [privacy policy](https://crate.kaanbiryol.com/privacy/). Report vulnerabilities through [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for building from source and the [developer docs](docs/README.md) for architecture, deployment and self-hosting.

## License

[MIT](LICENSE). Bundled dependency licenses are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
