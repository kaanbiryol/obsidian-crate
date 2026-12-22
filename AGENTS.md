# Crate

Crate is an Obsidian community plugin (`id: crate`, mobile supported) that syncs a vault and reminders through Cloudflare (Worker, R2, D1, Durable Objects), plus a reminders/reading PWA. The same Worker can run locally via `packages/server`. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and PR expectations.

## Working approach

- Make reasonable calls on routine, reversible choices; ask only when missing information changes scope or correctness.
- Read the relevant doc below before editing that area; load only what the task needs.
- The working tree is often dirty with unrelated in-progress work. Never revert, stage or reformat files you did not touch.
- Report which checks ran, separating automated checks from manual or physical-device verification.

## Layout

| Path | Owns |
| --- | --- |
| `src/main.ts` | Bundle entry shell only |
| `src/plugin/` | Plugin lifecycle, commands, settings wiring |
| `src/sync/` | Sync planning, manifest/checkpoints, transfer. Sync decisions live here |
| `src/reminders/`, `src/reading/` | Reminder and Reading features (shared rules in `core/`, vault access in `data/`) |
| `src/encryption/` | End-to-end encryption formats, keys, pairing |
| `src/protocol/` | Wire formats, limits, compatibility. Shared by plugin, PWA and Worker |
| `src/pwa/` | Browser app: session, cache, outbox, service worker |
| `src/ui/` | Plugin UI and shared React/Sass components |
| `src/cloudflare/` | Deployment/OAuth (plugin side) and `worker/` (API, D1 publication, R2, notifications) |
| `packages/server/` | Standalone local/Docker server around the Worker |
| `scripts/` | Build, release, dev and check tooling; `scripts/recovery/` is Python |
| `tests/` | Browser, visual and editor-contract suites |
| `docs/` | Design, protocol and operations docs, plus the public sites in `docs/docs-site/` and `docs/website/`. The sites live here because the Obsidian plugin review scans the whole repository but skips `docs/` |

The Worker stores data, serves the PWA/API and schedules notifications; it never decides sync plans. Keep reminder rules in shared modules so the plugin, PWA predictions and Worker mutations agree.

## Docs to read by task

- Boundaries: [architecture](docs/architecture.md)
- Sync: [sync pipeline](docs/sync-pipeline.md), [protocol](docs/protocol.md), [sync checkpoint recovery](docs/sync-checkpoint-recovery.md)
- API or compatibility: [Worker API](docs/worker-api.md), [compatibility](docs/compatibility.md), [server upgrades](docs/server-upgrades.md)
- Encryption: [e2ee implementation](docs/e2ee-implementation.md)
- UI: [UI styling](docs/ui-styling.md), with host-specific rules in [PWA UI](docs/pwa-ui.md), [plugin UI](docs/plugin-ui.md) and [Reading UI](docs/reading-ui.md). Shared components render in Obsidian Shadow DOM and the PWA document; verify both
- PWA persistence: [storage recovery](docs/pwa-storage-recovery.md), [tab convergence](docs/pwa-tab-convergence.md)
- Reading: [reading highlights](docs/reading-highlights.md), [reading shortcuts](docs/reading-shortcuts.md)
- Deployment and releases: [deployment](docs/deployment.md), [releases](docs/releases.md), [self-hosting](docs/self-hosting.md)
- Choosing tests: [testing](docs/testing.md)
- Everything else: [documentation index](docs/README.md)

## Commands

Use npm with the Node version in `.nvmrc` and `package.json` `engines`. `package.json` scripts are the source of truth.

- `npm run dev` watches and installs builds into `test-vault/` (create it with `npm run vault:setup`)
- `npm run build` builds the Worker, type-checks and bundles the plugin into `dist/`
- `npm run lint`, `npm run typecheck`, `npm run typecheck:worker`, `npm run typecheck:service-worker`, `npm run typecheck:server`, `npm run deadcode`
- `npm test` or `npx vitest run <file>` for unit tests
- `npm run test:worker-runtime` for Worker behavior against local D1/R2/Durable Objects
- `npm run test:pwa-browser`, `npm run test:visual`, `npm run test:reading` for browser coverage
- `npm run check` for broad validation; `npm run release:check` is the full release gate
- `npm run preview:pwa`, `npm run preview:reading` and `npm run preview:ui` serve the PWA, Reading app and component gallery for browser checks

Match verification to the change. Add regression tests for meaningful behavior and failure modes, reproducing the failure through the real boundary (D1/R2 tests for publication guarantees). Documentation-only edits need a link and diff review, not the test suites. After checks pass, rerun only for new edits, failures or open risks. Never replace visual baselines just to make a comparison pass.

## Guardrail tests

These tests protect stored user data and released clients. When one fails, the change is wrong; do not edit the test, fixture or floor to make it pass. Ask first if a format really must change.

- Frozen formats: `*.fixtures.test.ts` files decode append-only samples in the `__fixtures__/` folder beside them: encrypted formats (`src/encryption/format-fixtures.test.ts`), protocol bodies, the local checkpoint manifest, upload journal, Worker read responses, the PWA reminder outbox and the Reading pending queue (all through `src/test/frozen-fixtures.ts`). A new format version adds a fixture; it never rewrites an old one. Each test file says how to freeze a new one.
- Old clients: `src/cloudflare/worker/old-client-replay.integration.test.ts` (in `npm run test:worker-runtime`) replays recorded protocol 1 client requests against the real Worker, including retries after a lost response. When a new protocol ships, add a recording next to the old ones; never replace them.
- Invariants: `*.property.test.ts` files (fast-check) cover sync reconciliation (deletion needs verified absence, plans converge), the changelog cursor, reminder recurrence, identity and sort, and outbox settlement and retries (identical resends, at most one commit).
- Coverage floors: `npm run test:coverage` enforces per-folder minimums in `vitest.config.ts` for `src/sync`, `src/encryption`, `src/protocol` and `src/reminders/core`. Raise a floor when coverage grows; never lower it. Do not delete or skip tests to make a change pass.

## Generated files

- After changing release manifest, wire or shortcut protocols, or transfer limits, run `node scripts/check-contract-docs.mjs --write` to refresh `docs/current-contract.md`.
- After changing dependencies, run `npm run notices:generate`.
- Server-side changes may need a server revision update; see [server upgrades](docs/server-upgrades.md) and `npm run check:server-revision`.

## Implementation rules

- Strict TypeScript. Prefer browser-compatible dependencies, keep bundles small and within `npm run size-check` budgets; runtime dependencies must be bundled into `main.js`.
- Name new files in kebab-case (`sync-attempt.ts`), React components in PascalCase (`ReminderCard.tsx`) and hooks as `useName.ts`. Rename an older camelCase file only when you are already changing it.
- Shared plugin code must run on mobile: no Node or Electron APIs. Plugin file access stays inside the vault.
- Register commands with `this.addCommand(...)` and keep released command IDs. Give settings defaults and validation; await `loadData()` / `saveData()` where ordering matters.
- Use Obsidian `register*` helpers so reload and unload leak nothing.
- New or changed UI and feature modules take the values they use, or `Pick<CratePlugin, ...>`, rather than the whole `CratePlugin`, so tests need no full plugin fake. Do not convert untouched modules just for this.
- Keep startup light. Defer expensive work, batch vault access, debounce filesystem reactions, and avoid large in-memory structures.
- Preserve data-safety invariants: a successful request keeps byte, revision and operation-identity guarantees under response loss and retries; deletion requires verified absence; recovery retains local-only intent.
- Use sentence case and short UI copy. In instructions, **bold** literal UI labels, say "select" for interactions, and use arrows for navigation.

## Privacy and security

- Local features work offline. Network access must serve a disclosed feature; cloud sync and any analytics are opt-in and documented in `README.md` and settings.
- Read, store or transmit only the vault data a consented feature needs. No hidden telemetry, deceptive UI, ads or spam notifications.
- Never execute fetched code or auto-update plugin code outside normal releases.
- Never commit secrets, `.env*`, `.dev.vars`, or real vault data. Use synthetic notes in tests and issues. `npm run security:check` runs the audit and secret scan.
- Follow Obsidian's [developer policies](https://docs.obsidian.md/Developer+policies) and [plugin guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines).

## Git and releases

- Use the `gh` CLI for GitHub operations.
- Commits are lowercase Conventional Commits: `<type>(<scope>): <description>`. Types: `fix`, `feat`, `chore`, `refactor`, `perf`, `build`, `ci`. Scope is optional; use `ios` or `android` only for platform-specific changes.
- Keep PRs focused; describe behavior and recovery implications and what was actually tested.
- Never commit `node_modules/`, `dist/`, `.generated/`, `test-vault/`, `main.js`, signed `.shortcut` files, or other build output.
- Keep the plugin `id` stable and `minAppVersion` accurate for the APIs used.
- Releases go through `npm run release:prepare` per [releases](docs/releases.md): the tag equals the manifest version with no leading `v`, and `manifest.json`, `versions.json`, `main.js` and `styles.css` ship as release assets. A successful **Release plugin** run for the exact commit satisfies the automated gate, so do not repeat `release:check` just to duplicate CI.
