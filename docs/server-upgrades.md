# Server release and upgrade contract

Pre-releases currently use server revision 8 and schema 1, with no registered migrations. See the checked [current contract](current-contract.md). **Delete server and all data** is independent of these upgrade requirements: it destroys the entire selected database and bucket without migrating or interpreting their application data.

## Independent versions

`src/cloudflare/server-release.json` is shared by the plugin, Worker build and recovery tools:

- `revision` is the public server release number. Advance it exactly once from the last published release when server inputs change, and keep it fixed throughout development of that release. Never distribute different stable server artifacts under the same revision. The plugin package version can change independently.
- `schemaVersion` identifies the complete persisted database shape. Increment it for any change to `schema.sql`, including indexes. Never silently apply the fresh schema to an existing database.
- `minimumSchemaVersion` is the oldest supported database source, currently 1. Future released migration history remains immutable.
- `migrations` is an ordered, contiguous registry. It is currently empty. Once released, their IDs, SQL bytes and SHA-256 checksums are immutable. SQL below `minimumSchemaVersion` may be deleted; see [retiring migrations](#retiring-migrations).

The artifact fingerprint includes the Worker/PWA bundle, fresh schema and release manifest. Migration files are checked against manifest checksums at build time and again before execution. D1 stores the successfully deployed revision, fingerprint, schema version and schema hash in `crate_release`. An older revision, a different stable fingerprint at the same revision, or a changed schema hash at the same schema version is rejected before deployment. Development builds additionally store a fingerprint-bound identity in `maintenance_state`, in the same transaction as the verified release record.

Wire protocol ranges, capabilities, parser versions and browser/local storage envelopes remain separate compatibility contracts. A server revision does not establish API compatibility. Keep old writers only while they preserve current invariants, and preserve exact pending operation bodies and IDs.

## Installation and update

1. Check resource identities, the schema, migration history and the deployed release.
2. Acquire the durable deployment fence and repeat those checks. Never substitute an empty database or bucket for missing saved storage.
3. Initialize an empty database from `schema.sql`. An existing current database receives no DDL. For a supported older database, require a verified recovery checkpoint before applying its declared migrations.
4. Publish the Worker/PWA with the same database and bucket bindings, then configure its address.
5. Read back the live artifact and bindings, query the database version, and probe the Worker metadata endpoint for the exact fingerprint, revision and schema version. The probe never sends the Cloudflare management token to the Worker.
6. Record the deployed release, persist successful verification and release the fence. Preserve file contents, hashes, revisions and local sync authority.

A failed check keeps writers fenced. **Check and recover update** resumes a confirmed or definitively rejected step with the exact same artifact, replacing ownership conditionally without an unlocked interval. Old updaters cannot advance once their ownership has been replaced. A definitively rejected Worker upload can also be replaced by a corrected build: recovery retains the fence, conditionally takes ownership, and reruns storage, schema and release checks before publication. Confirmed, settled or uncertain uploads still require their existing recovery paths. A first installation that has not yet created a Worker is recoverable too.

Acquiring or taking over the fence atomically records a confirmed acquisition checkpoint. Closing the app or losing the response immediately afterward remains recoverable, including repeated interruptions during recovery. The next provider mutation must first conditionally advance that exact ownership record; recovering a paused acquisition prevents the old owner from dispatching it.

A definite Cloudflare rejection while acquiring ownership preserves the provider error, including D1 quota and permission failures. It does not imply an interrupted update: recovery can correctly report no held lock while the rejected write remains blocked. Timeouts, transport failures and server errors still require recovery because ownership may have been recorded.

When recovery cannot establish a safe checkpoint, the app offers **Check again** to perform a fresh check and **Cancel** to close the result. Diagnostics stay in the technical details disclosure. It does not ask users to attest provider quiescence or settle an uncertain upload through a checkbox; unresolved uncertain uploads retain the operator recovery workflow below.

New Worker uploads store a fresh random `uploadTag` in the durable checkpoint before dispatch, and send it as Cloudflare's `workers/tag` version annotation. Each tag is used for one request only; the transport must never retry that upload. **Check and recover update** can acknowledge a lost response when the live Worker has that exact tag, version, fingerprint, and original storage bindings. It conditionally changes only the inspected checkpoint to confirmed, retains the fence, and resumes the exact artifact through normal verification. A concurrent ownership change stops recovery. A crash during acknowledgment is recoverable on the next check.

A matching fingerprint without the unique tag is not sufficient. Mismatched tags, unpublished requests, and a different installed artifact remain blocked. Hosted acceptance must test a published upload with a lost client response and verify that the live settings return its tag before distributing this flow. Cloudflare documents these [version annotations](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/).

A timed-out provider request remains uncertain. Do not infer completion from elapsed time or from a matching annotation. After an operator has stopped old deployment clients and established that all in-flight requests have settled, `scripts/crate-deployment-fence.py settle ... --confirm-quiescent` marks only the inspected owner as settled while retaining the fence. Then use **Check and recover update**. The script refuses to release an update that still needs verification.

## Adding migrations

Add a reviewed SQL file under `src/cloudflare/migrations/` and a manifest entry with `id`, `from`, `to`, `file` and `checksum`. Each step advances one schema version. The fresh schema sets both `version` and `created_version` to its current version. Receipt validation starts at `created_version`, so a fresh install of a future schema does not pretend to have executed historical migrations. The SQL must not contain transaction control or modify `crate_schema`, `crate_migrations` or deployment ownership. The runner supplies a source-version precondition, completion receipt and final schema marker in the same D1 transaction. A failed transaction changes none of them. The [D1 query API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/) batches semicolon-separated statements; [D1 batch transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) roll back the sequence on failure. On retry, inspect the committed version and receipts and skip completed steps.

Every server runs its migrations on its owner's own Cloudflare account, in one D1 transaction that cannot pause and resume. On the Free plan D1 allows 100,000 row writes per day, and a transaction that exceeds the limit fails on every retry. So a migration may only:

- add tables, or add columns with `ALTER TABLE ... ADD COLUMN`, which rewrites no rows
- add indexes on small tables
- rebuild small tables (`server_state`, `auth_tokens`, `grants`) through a copy, drop and rename

Keep product choices out of CHECK lists. Columns whose values the Worker chooses (`history_retention_days`, `grants.kind`, `operations.kind`) check a range or length, so a new choice ships as a Worker change. Token scopes and sync state (`auth_tokens.scope`, `file_versions.reason`, `import_state`, `upload_leases.state`) keep exact lists, because a new value there needs review anyway.

Data changes on large tables (`files`, `file_versions`, `changelog`, `note_terms`, `highlight_index`), including a new index on one, go through a resumable, batched Worker backfill instead, the way the encryption import resumes after the daily limit resets. Expand the schema in one release (a nullable column or a new table that current code tolerates), backfill in bounded batches with a cursor saved in D1 so an interrupted or rate-limited run continues where it stopped, and contract (drop the old column or table, add constraints) in a later release once every server has finished. A column added with `ALTER TABLE ... ADD COLUMN` is appended, so add it at the end of its table in `schema.sql` too.

`src/cloudflare/deployment/database-migrations.integration.test.ts` (in `npm run test:worker-runtime`) enforces both rules through the provisioner's real runner:

- It builds a database from the frozen schema of `minimumSchemaVersion` in `src/cloudflare/deployment/__fixtures__/schema-<version>.sql`, seeds the synthetic rows in `schema-<version>-rows.sql`, applies every registered migration and requires the same tables, columns, types, nullability, defaults, CHECKs, foreign keys and indexes as a fresh `schema.sql`, with every seeded row kept. A `schema.sql` change without a matching migration fails it.
- It runs the same migrations against a synthetic vault of 100,000 rows in each large table and fails when all of them together write more than 10,000 rows.

Never edit a frozen schema fixture to make the test pass. When you raise `minimumSchemaVersion`, freeze both fixture files for the new floor. Vitest caches transformed modules, including the migration file list, so run `npx vitest run --config vitest.cloudflare.config.ts --clearCache` after adding a migration file.

The provisioner creates and verifies a paired D1/R2 checkpoint before applying a registered migration. Database write guards remain active until the new deployment is verified, and the original checkpoint is retained across retries.

The checkpoint is built in three resumable phases. Progress is saved in `maintenance_state` as `crate_upgrade_backup` with compare-and-set writes, so an interrupted backup continues on any device instead of restarting:

1. **Copying.** While sync continues, each file and retained version is read once, checked against its SHA-256 and size, and copied to the shared backup store `__crate__/backups/schema-upgrade-ffffffff-ffff-ffff-ffff-ffffffffffff/objects/<sha256>`. Stored objects are immutable and named by checksum, so a later backup copies only new content, and a listing (one request per 1,000 objects) replaces per-file existence checks. A failure here leaves no write guards; the fence is released and the next update resumes copying.
2. **Exporting.** Write guards and the export start in one D1 transaction. Tables are read by rowid, or by primary key for `WITHOUT ROWID` tables, so each row is read once. The export is written as parts of about 4 MB that end at statement boundaries, under `<backup>/objects/<sha256>`, and the saved position names the last exported row. An export resumes only while every write guard has existed since it started; otherwise it starts again.
3. **Finishing.** Files uploaded during copying are copied (shared settings are in the exported database), every part and copy is checked by listing, and `archive.json` is written and read back. The guarded checkpoint step records the backup as complete and sets `crate_upgrade_checkpoint`. Releasing the write guards after verification also removes the progress record.

Before a new backup starts, and never while one is in progress, Crate removes older upgrade backups so that the newest earlier backup and the new one remain. It also keeps the backup named by `crate_upgrade_checkpoint` or by saved progress, any backup that a pending restore holds through a `crate_restore_hold:<restore id>` row on the original server, and any backup whose manifest it cannot read. A removed backup loses its `archive.json` first, so a partly removed backup is never offered for restore. Shared copies are removed only when no remaining backup lists them, and all of them are kept while any manifest is unreadable. Incomplete backup folders without a manifest and without saved progress are removed too.

Long loops pace Cloudflare API requests and wait out rate limits; see [deployment](deployment.md#supported-protocol-and-schema). `archive.json` lists `databaseParts` in order and each original object's checksum. Self-hosted updates require a stopped server and a verified backup through the explicit upgrade command. Recovery uses the same manifest and SQL against an isolated copy and preserves the original archive bytes. See the [Reading testing guide](read-it-later-testing.md) for commands.

The standalone local server validates the manifest and receipts and builds each migration transaction with the provisioner's rules in `src/cloudflare/deployment/database-upgrade-rules.ts`. Its package ships them as `assets/database-upgrade-rules.mjs`. Each migration script runs as one D1 transaction, never split into statements, so triggers and quoted semicolons stay intact. The local `server.json` records the schema hash and schema version, like `crate_release`. Only the stopped-server `upgrade` command accepts a changed schema hash, and only when the recorded schema version is older and the registry has a path from it. A changed hash at the same schema version is rejected.

For a large data copy, storage replacement, or Durable Object architecture change, add a dedicated resumable workflow with persisted progress. Do not put an unbounded copy in a single SQL step. Introduce the destination, backfill in bounded batches, verify references/counts/content hashes, switch access under the fence, then retire old structures in a later release. Decide explicitly whether writers can continue during backfill. Preserve R2 object references and retry receipts; a metadata redesign should not require client re-upload.

## Retiring migrations

Migration SQL ships inside the plugin bundle. To keep it bounded, raise `minimumSchemaVersion` and delete the SQL files of steps whose `to` is at or below the new floor. Keep every manifest entry: receipt validation still needs each released step's ID and checksum, so a database created before the floor keeps verifying. The artifact build skips missing SQL only for those steps and still checks the bytes of any retired file left in place. The revision gate allows deleting only those files; editing or removing an entry still fails. Raising the floor changes the manifest, so it needs the next server revision.

A server below the floor cannot update. The update reports that the server can't be updated and points to **Delete server and all data**, then connecting again. Device vault files are kept; server-only data such as file history is lost. In-app restore also rejects backups below the floor; those need the plugin and recovery tools from a release that still supports their schema. Choose a generous window, because Obsidian installs only the latest plugin release.

Keep a forward-fix path. Rolling Worker code back does not restore D1/R2 data. Historical recovery uses a matching paired archive in isolated resources and must account for writes after that archive.

## Release evidence

`npm run check:server-revision` runs the server revision gate; CI verification and `npm run release:check` run it after the `check:source` commands, while `npm run check` does not. Local checks and CI compare the complete server input graph with the latest reachable published stable GitHub release, ignoring drafts and pre-releases. GitHub CLI access and full Git/tag history are required. Release runs exclude the tag being packaged. `scripts/server-release-policy.json` pins the pre-launch baseline and the current pre-launch revision (`initialRevision`). Beta pre-releases never become the baseline, so until the first stable release the schema stays version 1. A beta that changes server inputs raises both `revision` and `initialRevision` by one, because an installed server is only replaced by a different stable build at a higher revision. The gate also compares against the newest published beta after the stable baseline and fails when server inputs changed since that beta without a higher revision. `schema.sql` may change without a migration, and `src/cloudflare/deployment/__fixtures__/schema-1.sql` and `schema-1-rows.sql` change with it. Beta servers on an older schema 1 are refused at deploy by schema hash and must be replaced. The first stable release becomes the baseline and freezes those fixtures: from then on the gate refuses edits to any schema fixture the baseline contains, and every schema change needs a new schema version, migration and fixture. An optional `scripts/server-release-policy.json` can pin a source baseline (`baselineCommit`); only published releases after that commit then count, and while the pinned commit is the baseline its optional `initialRevision` sets the required revision and skips schema and released-migration checks. Repositories without a published release or policy use their earliest manifest commit. `--base <git-ref>` explicitly overrides baseline selection for audits.

A changed server requires exactly the next public revision; skipped numbers, decreases, schema edits without a schema version increase, and edits/removal of released migrations fail, except deleting SQL retired below the floor. Worker, PWA, provisioner, shared UI, Sass, build configuration and dependency-lock inputs are covered. Plugin package version and descriptive metadata changes alone do not require a server revision.

## Testing development deployments

Choose the next public revision once in `src/cloudflare/server-release.json`. Build for your specific Cloudflare test Worker:

```sh
CRATE_DEV_WORKER=crate-0123456789abcdef npm run build:dev
```

Replace the example name with your development Worker's name. If `CRATE_DEV_WORKER` is unset, the build generates a name and saves it to `.env.development.local`; a development build creates new servers under that name, so **Connect with Cloudflare** works without a separate release build. To save it for future builds, add `CRATE_DEV_WORKER=crate-0123456789abcdef` (with your actual Worker name) to the ignored `.env.development.local` file. `npm run dev`, `npm run build:dev`, and `npm run build:worker:dev` read this setting; a shell value takes precedence. The watcher rebuilds when environment files change. The existing development-vault configuration controls where the plugin is copied. Reload the plugin and open Crate settings. The update notice automatically compares the live build when needed, then offers **Update server**. **Check for updates** remains available to retry an unsuccessful check. The bundled and live version displays include labels such as `3-dev.1` and `3-dev.2`.

The ignored root file `server-development.local.json` holds a readable version such as `{ "version": "1-dev.2" }`. Each development Worker build increments it automatically; it can also be edited locally without committing it. A new public revision starts its own development sequence at 1. Stable builds leave this file untouched. Keep it across builds, including when cleaning `.generated/`. If it is lost or you change computers, set its version to at least the last deployed development build for the current public revision before rebuilding. Concurrent builds should use separate checkouts. A reused number with different bytes and older build numbers are rejected.

Development artifacts are restricted to the exact Worker named at build time. For other Workers, settings explain that the bundled development build cannot update that server and offer no update or retry action; startup does not advertise it as an available update. The first development build must target a revision newer than the installed stable release. Successive development builds can replace each other within that revision; `npm run build` produces a stable build that can replace the development build at the same revision. Once stable is installed, start development of the next revision. Stable plugin/server packaging and release verification reject development artifacts.

Development updates retain schema checks, migration receipts, verified backups when required, deployment ownership, exact-artifact recovery and live verification. Do not edit migrations already applied to a database you retain. Protocol, parser and stored-format versions remain independent of the development counter. This workflow targets plugin-managed Cloudflare deployments; the self-hosted storage compatibility contract is unchanged.

For each schema change, freeze a real source-schema fixture and test every supported source through the current registry. Test rollback inside a step, interruption between steps, repeat application, missing/edited receipts, two competing updaters, same-version stale builds, live verification failure and exact-artifact recovery. Assert that unchanged file contents and operation identities survive. Use realistic large-vault fixtures for backfills. Run hosted acceptance with the exact distributable artifacts before release; local D1 runtime tests alone cannot establish hosted rollout behavior.

## Saved revision in plugin settings

The plugin saves `cloudflareDeployment.lastKnownRevision` in its local settings
only after a verified deployment, completed recovery, or successful live version
check. The startup notice uses the saved artifact fingerprint to suggest reviewing
an update, unless the live server already runs the bundled build, for example
after another device updated it. If a cached live check or the connected server's saved revision is newer
than the plugin's bundled revision, it explains that updating the server requires
a newer plugin build instead. Settings show the required server revision and keep
server downgrades blocked. In settings, the update row automatically checks the
server when its saved revision is missing, older than or equal to the bundled revision. Successful checks
populate the saved revision; opening the separate server details alone does not
start a request. Cached revisions
are informational; deployment verification and update authorization still inspect
the live server.

Settings distinguish a newer revision from a fingerprint mismatch. A recent live
result is reused for 30 seconds for the same client, server address and deployment
identity, so reopening settings does not require another check. Failed checks
offer a manual retry. Matching stable revision numbers
with different builds require a higher server revision. For a development server,
a live check can enable a newer development build or promotion to stable within
the same revision; the database and deployment fence recheck eligibility before
publication. Cached revision numbers alone cannot authorize that replacement.
Matching live artifacts still route to publication recovery when saved deployment
metadata has not been confirmed. Each device saves only its own deployments, so after another
device updates the server, **Check and recover update** saves the release when no
update is in progress and both the live Worker and the database's verified release
record name the bundled build.

## Optional local features and full article saves

Reading and Reminders stay off in a vault until it confirms them; explicit disabled
preferences are preserved. Their switches stop local scanning without changing other devices.
Reading saves request full article extraction. A library client's explicit full
article save also enables extraction when the server policy has it disabled.
Capture-only Shortcut credentials cannot change that policy. Bookmark-only
capture requests remain supported.

## Shared feature pause/resume

`shared-features-v1` is a server-authoritative policy independent of push and
article-extraction preferences. Both features default on. The policy is stored in
the `features` column of the single `server_state` row, which authentication reads
with the token. Local enabled flags cache the
server state rather than overwriting it. The policy never starts a feature in a
vault that has not confirmed it: the plugin keeps the local flag off, shows a notice
once per load, and records `confirmed` only when the feature is turned on in that
vault's settings after a prompt naming its folder. Plugin data without the flag
counts as unconfirmed, and a vault without plugin data starts with both off.

Pausing stops server APIs and background work without deleting sources, indexes,
credentials, or queued work. Reading checks before fetching and publication;
reminder schedules retain their occurrence, attempts and recipient progress, and the
dispatcher keeps no alarm while paused. Resume rearms the dispatcher for the earliest
schedule with the same identity, preserves completed deliveries, and wakes pending
projections and extraction. Notification
retry-age limits remain in effect; a pause does not make old notifications valid
indefinitely. Requests already sent to websites or push providers cannot be recalled.

## Stable shortcut capture and diagnostics

`reading-shortcut-transport-v1` separates native capture requests from the app
wire protocol.

Template revision 1 uses the versioned capture API and presents a public fallback
when no usable launch URL is returned. The live save page provides update,
reconnect, and retry guidance, copyable private-data-free diagnostics, and a
GitHub issue draft. It reports success only after the durable handoff receipt.
Publish the fallback page before distributing the new template and update the
Worker before encouraging its installation. See [shortcut maintenance](reading-shortcuts.md).

## In-app checkpoint restore

In-app and Python recovery share table-reset, maintenance-marker and history-retention
rules in `src/cloudflare/restore/restore-policy.json`. Both run the fixture in
`tests/fixtures/recovery/` to verify that credentials and source operation markers
are discarded while queued captures and operation receipts survive. Each adapter
keeps its own schema migration and destination publication workflow.

The in-app restore adapter supports source schema 1 into the current
schema-1 database. Restore preserves queued Reading captures (including their
retry state and notes) alongside the Reading policy and generation. Credentials and derived extraction jobs are still reset, and migration
receipts are validated before creating destination resources. Future target
schemas remain blocked until their recovery adapter is implemented.
