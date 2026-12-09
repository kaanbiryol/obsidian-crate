# Sync Pipeline

Automatic sync is off by default on new installs. Connecting a server, restarting
Obsidian, editing files, and opening Sync activity or History do not start file
transfers while it is off. Start a manual sync with **Crate: Sync now** or
enable **Automatic sync** in Crate settings. A manual sync leaves automatic sync
off. Enabling encryption runs its own syncs: it syncs once, replaces the server
copy, then uploads the vault encrypted, and afterwards restores the previous
automatic-sync setting. Explicitly saved preferences are preserved when upgrading or restarting.

In an encrypted vault the server stores keyed name tags instead of paths. The
Worker API layer (`worker-api/sync.ts` with `encryption/encrypted-files.ts` and
`encryption/path-index.ts`) maps plaintext paths to server paths on every request
and maps responses back, so planning, conflict detection and the local manifest use
plaintext paths. Server deletes carry no metadata; the client maps them back through
paths it has synced and ignores server paths it never knew. Each delete takes the
name its server path had at that point in the changelog, so after a case-only
rename, which keeps one server path, the delete still names the old file. If two server files
claim the same plaintext name, the one stored at that name's own tag keeps it and
the other syncs locally as `<name> - <first 8 characters of its server name>.<ext>`.

`automaticSync` is the device-local control for startup, foreground, periodic and
edit-triggered sync. Tests that disable automatic work should set
`automaticSync: false`.

Configured vaults start with a yellow indicator while the saved sync state loads.
With automatic sync off, it stays yellow through the local pending-file scan after
layout readiness. With automatic sync on, it stays yellow through startup sync. A
saved last-sync timestamp does not show green before those checks finish. Sync
activity shows **Checking local files…** during local startup checks; errors and
server availability warnings remain visible.

With automatic sync off, the plugin still checks for server changes without
syncing: after layout readiness, on foreground and network events, and at the
`syncInterval` (**Check for remote changes**; **Off** keeps only the event checks),
at most once a minute. After the public reachability probe succeeds it
calls `GET /sync/check?since=<lastSeq>` and, only when that reports entries, reads
the changelog. A sync saves the cursor it read before uploading, so this device's
own uploads also follow the cursor; entries that match a local baseline, and
ignored, oversized or unsupported paths, do not count. Anything else, or an expired
cursor, shows **Changes on server** (`engine/remote-changes.ts`). The flag stays
until a sync starts, so later checks skip the changelog. A check that finds nothing
remembers in memory where it stopped and continues from there until a sync moves
the cursor, so a device's own uploads are read once rather than on every check. It
never moves the saved cursor or transfers files.

With automatic sync off, removing or editing an exclusion pattern runs the same
local scan, so files the old pattern hid appear as pending changes. Unchanged
files fire no vault events, so without this scan they would only surface at the
next full sync. With automatic sync on, the next periodic check finds them.
Removing a pattern also makes the next standard sync a full sync: incremental
sync skipped the server's changes under the pattern while moving its cursor past
them, so only the full server inventory shows those files. The request is saved
with the settings at once, so it survives a restart, and is cleared by a
successful full sync. That sync reuses baseline hashes, so it costs one manifest
read; with automatic sync on, the next periodic check starts it.
Adding an exclusion drops queued uploads and deletes for the paths it covers. A
transfer already in flight finishes, but a failed one is not queued again.

## How a standard sync runs

```mermaid
flowchart TD
  accTitle: How a standard sync runs
  accDescr: A trigger starts a sync. If the server's storage identity changed or its changelog is behind this device's cursor, the device drops its baselines and runs a full sync that merges with the server. Otherwise it runs an incremental sync from the changelog, falling back to a full sync when the changelog can't be used. Both plan with three-way reconciliation, transfer files, and then save the local manifest and cursor.
  trigger["`**Trigger**
  Sync now, an edit, startup,
  foreground, or a periodic check`"]
  identity{"`Same server,
  history intact?`"}
  forget["`Drop baselines and cursor
  (merge as with a new server)`"]
  cursor{"`lastSeq above 0?`"}
  incremental["`**Incremental sync**
  GET /sync/changes since lastSeq`"]
  full["`**Full sync**
  remote manifest and
  every local file`"]
  plan["`**Three-way reconciliation**
  local file, server file,
  last synced baseline`"]
  transfer["`Uploads, downloads,
  merges and conflict copies,
  then deletions`"]
  save["`Save local manifest
  and lastSeq`"]
  trigger --> identity
  identity -- yes --> cursor
  identity -- no --> forget --> full
  cursor -- yes --> incremental
  cursor -- no --> full
  incremental -. "cursor expired or
  changelog unreadable" .-> full
  incremental --> plan
  full --> plan
  plan --> transfer --> save
```

"Same server, history intact" means the server's storage identity matches the one saved beside this device's cursor and its changelog has not fallen behind that cursor. The sections below describe each mode and step.

## Sync Modes

### 1. Periodic Check

When `automaticSync` is enabled, every N seconds (configurable via `syncInterval`, default 300s), the engine calls `GET /sync/check?since=<lastSeq>` and compares local file metadata with the local manifest. If the server has changes this device lacks (after a first sync, counted as with automatic sync off above, so this device's own uploads do not count), reports an expired cursor, queued paths exist, or any visible or hidden local file has changed, it triggers a sync. An expired cursor falls through to full reconciliation.

Entry point: `engine/lifecycle.ts:periodicCheck()`

### 2. Foreground Sync

When `automaticSync` is enabled, the plugin checks for work when Obsidian comes back into focus, becomes visible, or the device reconnects to the network. Foreground triggers are debounced for 1 second and throttled by a 30-second cooldown. The check is the periodic check's, and a sync runs only when it finds something. On desktop, vault file events keep arriving while Obsidian is in the background, so the foreground check asks only the server and counts queued and unfinished uploads; it skips the vault walk unless `syncInterval` is 0, when no periodic check walks instead. On mobile, where a suspended app can miss file events, it also walks the vault. That walk compares metadata only; the sync it starts reads and verifies content. A failed check, or an error an earlier sync left, still runs the sync, which reports or clears it.

Entry point: `runtime.ts:triggerForegroundSync()`

### 3. Incremental Sync

Primary sync mode. Fetches only changelog entries since `lastSeq`:

1. Paginate `GET /sync/changes?since=<seq>` (5000 entries per page, 2000 in an encrypted vault)
2. Deduplicate each page into a path map as it arrives - only the latest entry per file is retained
3. Detect local changes (hash comparison) and local deletes (missing manifest paths)
4. Classify each affected path with the shared three-way reconciliation policy
5. Execute operations, preparing and uploading local files in bounded chunks
6. Update local manifest and `lastSeq`

Another device's rename arrives as a delete of the old path and a write at the new one. When the written hash matches the old path's synced baseline, the old path has no local change or delete, and nothing is at the new path, the planner moves the local file there (`local/local-move.ts`) instead of trashing it and downloading the same bytes. The move checks the old file's current hash first and records the new path like a download, without updating links in other notes. A pair it cannot move, including a case-only rename, is applied as a delete and a download. In a plaintext vault the renaming device sends the rename as a server move (`POST /sync/batch-move`, see [Worker API](worker-api.md#post-syncbatch-move)) when the new file's bytes match the old path's baseline, so nothing is uploaded and the server keeps one stored copy. The queue pairs a rename the manifest recorded. Incremental sync also pairs a local delete with a new file of the same, unique hash, as after a rename while the app was closed. The moves are saved to `pending-moves.json` before the first request and removed once the manifest records them; a sync that finds the file resends them before planning anything, so a move whose response was lost is recorded even if the file was renamed again since. A move the server refuses, an edited file, a case-only rename and every rename in an encrypted vault, whose ciphertext is bound to its path, upload the new path and delete the old one as before.

Returns `null` to signal fallback to full sync only when the changelog cannot be used: on cursor expiry or a non-transient error while reading it. Transport failures and retryable server statuses (408, 425, 429, 5xx) return a failed result instead, so the next sync retries incrementally without re-reading the vault. Any other error after the changelog is read, such as a local scan, apply or save error, also returns a failed result: a full sync would read the whole server inventory and then fail on the same local error.

A changelog that ends before this device's cursor means the server lost history,
as after a restore from an older backup. Planning against the retained baselines
would download the backup's versions over newer local edits and trash files
created after the backup. Instead the device drops its baselines and cursor, as
when it connects to a new server, saves both, and runs the full sync without
baselines: local-only files upload, server-only files download, and a file that
differs on both sides keeps the local version as a conflict copy. Upload journals,
restore intents and local files are kept. The periodic check reports such a server
as an expired cursor, so a sync starts. A new or restored server whose sequence
has reached this device's cursor is found by its storage identity instead: before
planning, the standard sync compares `/sync/check`'s `storageId` with the one saved
beside the cursor and, when they differ, merges the same way
(`engine/server-identity.ts`).

Entry point: `planner/incremental.ts:runIncrementalSync()`.
The coordinator retains phase ordering, progress, manifest saves and cursor
advancement. `incremental-changelog.ts` handles pagination and path deduplication;
`incremental-remote-reconciliation.ts` keeps fresh local reads and guarded deletes
together and returns edits discovered after the scan. The coordinator propagates
local deletions only after earlier uploads and reconciliation succeed.

### 4. Full Sync (Fallback)

Triggered when the changelog cannot be read incrementally or `lastSeq` is 0:

1. Discover all local vault files
2. Fetch the remote manifest in 2,000-file pages, then replay changes that landed after the first-page snapshot
3. Compute hashes for local files while the manifest request runs; a failed request stops the scan. Automatic recovery from an expired or failed cursor reuses the baseline hash when size and mtime match; first and manual full syncs read every file
4. 3-way diff using `reconciliation.ts:classifyPaths()`, which applies the same `classifyPath()` policy as incremental sync
5. Execute uploads, downloads, conflicts, deletes

Entry point: `engine/engine.ts:sync()` -> `planner/full.ts:createFullSyncPlan()`

On a device with no successful sync, no existing file checkpoint, and no eligible
local files outside the active Obsidian configuration folder, the first sync
adopts existing server settings. A root `Welcome.md` of 4 KiB or less does not
count, because Obsidian creates it in every new vault; it still syncs normally. Differing setup files are downloaded without
creating conflict copies; this includes settings created while installing BRAT
and Crate in an otherwise empty vault. Local-only files retain ordinary upload
behavior, and ignore patterns still apply.

Before transfer, the planner checkpoints the hashes of the local setup files
eligible for replacement, separately from the last-synced file baseline. An
interrupted pull can resume across restarts even after notes have downloaded.
Only unchanged setup bytes qualify: a new edit during download defers the write,
and an edit before retry receives normal conflict handling. A populated local
vault and subsequent syncs always use normal reconciliation. The setup intent is
removed after successful reconciliation.

#### Joining a server that has files

Connecting a vault to a server that already stores files replaces the vault.
Before saving the connection, pairing, **Connect with Cloudflare** and
**Connect to your server** read one manifest entry. If the server has files, or
the read fails, they ask the user to confirm the replacement. **Cancel** leaves
the vault disconnected and unchanged. A new or empty server and a reconnect to
the same server ask nothing. **Choose server…** after a Cloudflare backup
restore also asks nothing; its first sync merges the vault with the restored
server.

The confirmation is saved with the connection (`replaceVault` in plugin data).
The next **Sync now** first moves everything in the vault to Obsidian's local
`.trash` folder, including hidden files, the configuration folder and ignored
paths. Only `.trash` and Crate's own plugin folder stay. The vault then
qualifies as empty, so the first sync adopts the server's settings and downloads
its notes without conflict copies. Until this step runs, queue flushes, selected
syncs and **Replace server files** stop before any upload. An interrupted move
continues on the next sync with what is left. Once the vault has a file
baseline or a changelog cursor, the step is skipped, so a retry never moves
files the server already synced.

### 5. Initial Import

There is no separate initial-sync command. Each sync first asks the server for an unfinished initial import; while one is open, the vault is uploaded through it before any incremental or full reconciliation. Server files missing locally are pruned from the import, files are prepared in byte-budgeted chunks so binary contents cannot accumulate without bound in memory, and small files are committed in batches of up to 32. Three requests stay in flight: each takes the next prepared batch as soon as its previous one finishes, and the local manifest is saved every 256 confirmed files or 5 seconds, and when the import finishes or fails. The committed server inventory remains the resume point. Files over 25 MB are reported as skipped and keep any server copy they already have. Only the device that started the import prunes or uploads for it; another device stops until it finishes (see [upload recovery](upload-recovery.md)). While an import is open, queue flushes and selected-file sync stop with an error that says whether this device can finish it by syncing again or must wait for the device that started it. Finishing the import sets the changelog cursor. A sync that holds files back (below) leaves them out of the import like skipped files: they are neither uploaded nor pruned, any server copy stays in the inventory, and a held local file the server lacks loses its old baseline so a later sync uploads it as new.

Entry point: `engine/engine.ts:sync()` -> `engine/initial-import.ts:runInitialImport()`

### 6. Force Full Sync

Uploads all local files regardless of hash, conditioned on the server's current hash, and only then deletes remote-only files. The exception is a remote-only file the server cannot store beside a local file, such as `todo.md` after a local rename to `TODO.md` (see [case-only renames](#case-only-renames)): it is deleted before the uploads. Files over 25 MB are reported as skipped, and their server copy is neither replaced nor deleted. The local manifest keeps its baselines throughout and each acknowledged upload replaces its entry, so a failed, stopped or interrupted run leaves correct baselines for every file it did not reach. If any upload fails or the operation is aborted, remote deletion never begins. Only after a run without errors does it drop manifest entries for paths that are no longer local. Replaced and deleted remote objects remain recoverable for the server's history period, with replaced copies coalesced as described under [error recovery](#error-recovery). Restoring a retained version verifies its bytes and stages them under a fresh immutable object key before the conditional metadata commit. The retained key stays eligible for its original expiry, so cleanup cannot remove the newly restored content. An uncertain commit response leaves the staged object for reference-aware orphan cleanup. Orphan reference lookups check at most 50 keys per query (100 D1 bindings across live files and retained versions).

Entry point: `engine/engine.ts:forceFullSync()`

## Change Detection (3-Way Hash)

For each file, three states are compared:

| State | Source |
|---|---|
| Local current | Vault file content (SHA-256 hash) |
| Local known | Last-synced hash from local manifest |
| Remote current | Changelog entry or remote manifest |

| Local changed? | Remote changed? | Action |
|---|---|---|
| No | No | Skip |
| Yes | No | Upload |
| No | Yes | Download |
| Yes | Yes, same hash | Skip (converged) |
| Yes | Yes, different hash | Conflict |

Delete/edit races use an edit-wins rule:

| Local state | Remote state | Action |
|---|---|---|
| Unchanged | Deleted | Delete local file |
| Deleted | Unchanged | Delete remote file |
| Edited | Deleted | Re-upload edited file and record an automatically resolved race |
| Deleted | Edited | Restore remote edit and record an automatically resolved race |

"Changed" = current hash differs from manifest hash at last sync.

## Case-only renames

The server stores one file per portable name, so `todo.md` and `TODO.md`, or
two Unicode forms of one name, cannot both exist; neither can a file and a
folder of the same name. When a change replaces one such name with another, as
a rename from `todo.md` to `TODO.md` does, every sync mode (queue flushes and
their reconciliation, selected-file, incremental, full and force full sync)
sends the conditional delete of the old name before the upload of the new one,
and the rename guard lets the old copy go first. File history retains
the deleted version. If the delete fails, the new name stays pending (the queue
does not send it); if the upload fails afterwards, the local file keeps its bytes
and the upload retries.

On case-insensitive or Unicode-normalizing file systems (macOS, iOS, Windows),
`exists('todo.md')` is also true for `TODO.md`. Local absence checks, local
delete detection and local reads therefore count a name as present only when
the vault index or its folder listing has that exact name; a listing that shows
neither the name nor a variant of it keeps the adapter's answer. Only the file's
own name is compared, so files inside a folder stored under another spelling
stay present. A folder renamed only in letter case is therefore still reported as
a namespace conflict for its files.

A receiving device deletes the old name before writing the new one: incremental
sync applies remote deletes before its downloads, and full sync removes a local
file whose name a download takes before downloading. The local delete still
requires unchanged bytes, and an edited file is uploaded instead.

## Conflict Resolution

When both sides changed with different content, Markdown files first attempt a
three-way line merge using the cached common base. Independent edits and
same-point insertions merge deterministically, so devices that see the two sides
in opposite order still produce identical bytes. When both sides replace the
same aligned prose lines, a bounded word-level merge also combines edits to
different words within a paragraph. Competing changes to the same word or
different insertions at the same word boundary remain conflicts. Frontmatter is
atomic: competing header edits preserve a conflict, even when they touch different
keys. The merged header must match one authored input. Competing edits inside
one fenced block also remain conflicts, including fences inside callouts,
blockquotes, and lists. Literal quote/list markers within a fence do not end its
protected region. Ambiguous or unterminated fences are treated conservatively
through the end of the document. Indented code is also treated conservatively as
an atomic region. The resulting fenced and indented blocks are checked with the
Markdown tokenizer; each code body and language must match an authored input
(ignoring the tokenizer's terminal-newline delimiter). Newly introduced blocks
must also survive as code, including their multiplicity. This protects newly added
or moved fences that did not exist in the base; unrelated prose and independent
whole code blocks can still merge. Inline refinement
is limited to 16,000 combined characters per line and 128,000 per merge.

Automatic Markdown merging is limited to 1 MiB per input and 20,000 lines; larger
notes keep the recoverable conflict path. Line and word changes are computed with
jsdiff. Each comparison permits at most
2,000 token insertions/deletions; exceeding that budget falls back to conflict
handling without applying a partial merge. The limit is based on edit count,
not elapsed time, so device speed does not change the decision. Repeated lines
follow jsdiff's alignment and can be interpreted as shared deletions plus
independent insertions.

Cached common bases are hash-verified before use. A corrupt base is treated as
missing and marked for repair; background seeding can repair it only when the
local file still matches the manifest hash. Existing cache files are not read or
hashed by the seed pass. Missing/known-corrupt entries are seeded in groups of up
to 32 files or 8 MiB of declared content (one larger eligible file may occupy a
group), yielding and checking cancellation between groups. Seeding runs once:
after a complete pass the cache saves `state.json`, and later startups skip the
listing, since every sync writes the bases it uploads, downloads or merges. The
cache folder, one file per note, is listed for pruning at most once a day.
Non-Markdown files retain whole-file conflict handling.

The remote compare-and-swap is
committed before the local file is replaced, and the local hash is checked again
after the request so an edit made in flight is retained for the next pass.
Existing files whose current and incoming bytes are both strict UTF-8 without NUL
bytes (other than known binary formats such as PDFs and images) are then compared and replaced inside
Obsidian's atomic `process()` callback (using the adapter for hidden files). An edit
between the hash check and that callback defers the write instead of being
overwritten. Other existing files keep the incoming bytes for review. A file
awaiting review is reported as an `incoming-review` issue, not a failure: the
local file and its baseline are kept, so the conflict is found again, while the
changelog cursor, unrelated deletes and full-sync baselines still advance. Each
incremental sync replans the path from its current server version until the
review is resolved. While the local file is unchanged, a saved copy is not
downloaded again. Deleting or renaming the saved copy does not choose a version:
while the baseline is unchanged, the next sync saves the incoming copy again.

If the merge overlaps, the conflict remains unresolved:

1. **Remote version** is downloaded and saved at the original path
2. **Local version** is saved as a conflict copy:
   ```
   filename (conflict YYYY-MM-DD HH-mm-ss xxxx).ext
   ```
   Suffix includes timestamp (to seconds) + 4 random alphanumeric characters.

Only unresolved conflicts create a conflict copy and increment the user-visible
conflict count. Edit/delete races are recorded separately as resolved races in
sync history and do not trigger a conflict notice. Conflict files are
auto-ignored by `isConflictFile()` to prevent sync loops, so they remain
local-only until the user reviews or deletes them.

Active conflicts are stored in the plugin's `conflicts.json`, including the
original path, conflict-copy path, cause, timestamp, and available hashes. The
store is recovered through `conflicts.json.tmp` during startup. After the
workspace layout is ready, a deferred recovery pass scans non-ignored visible
and hidden files for untracked conflict copies and marks conflicts resolved when
their copies are deleted or renamed. This keeps startup responsive and the
status-bar and activity counts stable across restarts and unrelated sync runs.

Implementation: `conflict.ts:createConflictCopy()`, `conflict/store.ts:ConflictStore`

## File Discovery

Two-pass discovery in `file-discovery.ts:getAllVaultFiles()`:

1. **Pass 1:** `vault.getFiles()` - standard Obsidian API (excludes hidden files)
2. **Pass 2:** Walk dot-prefixed folders via `vault.adapter.list()` + `vault.adapter.stat()`
   - Hidden root folders (e.g. `.obsidian/`) are walked recursively
   - Hidden files and folders below visible folders (e.g. `notes/.cache/`) are not synced: the ignore matcher leaves them out everywhere (`isNestedHiddenPath`), so discovery never lists visible folders. Finding them would mean listing every folder of the vault on each full walk
3. **Deduplication:** via Set to avoid processing the same file twice
4. **Early filtering:** ignore patterns applied during discovery, before hashing
5. **Portability validation:** reject invalid sync paths (empty, `.` or `..` segments, control characters, backslashes) plus case and Unicode-normalization collisions before any upload begins. Names Windows cannot store (`< > : " | ? *`, a trailing dot or space, reserved names) are checked only before local file access on Windows; Android checks only those characters, which its shared storage rejects. There, a remote file with such a name is skipped with an `unsupported-device-path` issue, like an oversized file, so it never fails a sync or holds back the changelog cursor. A remote delete of a path this device never synced is skipped without touching the filesystem

Crate's own plugin folder (`<config folder>/plugins/crate/`, which holds its checkpoint, journals and Markdown base cache) is always excluded. Other plugins and their settings sync with the vault; exclude any that store credentials or device-specific values with an ignore pattern.

### Crate update bundles

Crate's releases travel through a separate synced folder, `<config folder>/crate-update/`, so the plugin folder and its device state stay local. Code lives in `src/plugin/crate-update/`.

- **Publish:** after the startup sync, a device whose installed `manifest.json` version is newer than every bundle writes `<version>.json`, holding `main.js`, `styles.css` and `manifest.json` with a SHA-256 for each. Bytes are deterministic, so two devices publishing one release write the same file. Any device then removes bundles older than the newest; no device installs them.
- **Accept:** a device installs only the newest bundle, and only when it is strictly newer than its installed version (never a downgrade), its hashes and manifest match, and Obsidian meets its `minAppVersion`. An encrypted vault installs automatically, because AES-GCM proves a paired device wrote it. Without encryption the person confirms first, since anyone with write access to the server could otherwise plant code. Other names in the folder, such as conflict copies, are ignored.
- **Install:** files are staged in `plugins/crate/.update/`, read back and verified, then a journal is renamed into place before the targets are rewritten in the order `styles.css`, `main.js`, `manifest.json`. The next start finishes a journaled install or discards staging without a journal. `data.json` and sync state are never written. The new code loads after a restart, like an update from Community plugins. A crash during the `main.js` write itself can leave it partial, the same risk as Obsidian's own updater.
- **Feedback:** an install shows progress, then either the restart notice or the failure reason; it never fails silently. A version the person has not installed, or whose install failed, stays offered as an **Install** row in sync settings, and while another device's release waits, the "server is newer than this plugin" startup notice is left to it.
- **Opt out:** **Sync Crate updates** in sync options is per device and on by default; when off, the device neither publishes nor installs.

`crate-update.property.test.ts` checks across random publishes, syncs, installs and store updates that no device downgrades and all devices converge on the newest installed release.

## Constants

Release and transfer values are also checked against source in [current contract](current-contract.md).

| Constant | Value | Location |
|---|---|---|
| `debounceDelay` default | 5 seconds | `settings.ts` |
| `MAX_DEBOUNCE_WAIT_MS` | 30,000 ms | `settings.ts` |
| Large upload quiet / maximum wait | 1 MiB files: 60 s / 5 min | `queue/controller.ts` |
| `MAX_FILE_SIZE_BYTES` | 25 MB, the default; a self-hosted server may advertise up to `MAX_CONFIGURABLE_FILE_BYTES` (1 GB). Mobile devices keep 25 MB, and encrypted vaults and Markdown notes `MAX_BUFFERED_FILE_BYTES` (128 MB), since they travel in one request | `protocol/sync-limits.ts` |
| `UPLOAD_PART_BYTES` | 32 MiB; plaintext attachments over 25 MB upload in parts and download in ranges of this size (see [chunked uploads](worker-api.md#chunked-uploads-syncupload-session)). Initial import holds them back, and the next sync uploads them as new files | `protocol/sync-limits.ts` |
| `BATCH_UPLOAD_MAX_FILES` | 32; a self-hosted server advertises `SELF_HOSTED_BATCH_LIMITS` (100 files and 32 MiB per batch) in `limits.batch`, which desktop clients use | `protocol/sync-limits.ts` |
| `BATCH_DELETE_MAX_FILES` | 32 | `protocol/sync-limits.ts` |
| `BATCH_DOWNLOAD_MAX_FILES` | 50 | `protocol/sync-limits.ts` |
| `BATCH_UPLOAD_MAX_BYTES` | 10 MB | `protocol/sync-limits.ts` |
| `ENCRYPTED_BATCH_MAX_BYTES` | 8 MiB | `worker-api/sync.ts` |
| `BATCH_FILE_SIZE_LIMIT` | 1 MB | `protocol/sync-limits.ts` |
| `UPLOAD_CONCURRENCY` | 2 | `transfer/constants.ts` |
| `DOWNLOAD_CONCURRENCY` | 2 | `transfer/constants.ts` |
| `PREPARE_CONCURRENCY` | 2 | `transfer/constants.ts` |
| Transfer chunk budget | 48 MiB mobile / 128 MiB desktop (or the file limit plus 8 MiB when larger), max 128 files | `transfer/budget.ts` |
| Large transfers on mobile | Files of 8 MiB or more transfer one at a time | `transfer/budget.ts` |
| File transfer timeout | 120 s plus 1 s per 32 KiB of body, so an upload still completes at about 0.26 Mbit/s | `worker-api/http.ts` |
| Batch upload concurrency | 2 mobile / 4 desktop | `transfer/budget.ts` |
| Batch download concurrency (`getBatchDownloadConcurrency()`) | 2 mobile / 4 desktop | `transfer/budget.ts` |
| Download apply concurrency (`getDownloadApplyConcurrency()`) | 2 mobile / 4 desktop | `transfer/budget.ts` |
| `BATCH_DELETE_CONCURRENCY` | 2 | `transfer/constants.ts` |
| `MAX_RETRIES` | 3 | `engine/lifecycle.ts` |
| `RETRY_BASE_DELAY_MS` | 1,000 ms | `engine/lifecycle.ts` |

## Batching Strategy

Manual, selected-file, incremental, forced and edit-triggered automatic
sync use `transfer/upload.ts:uploadPreparedFiles()` for ordinary uploads. Files
are prepared in byte-bounded chunks and split at `BATCH_FILE_SIZE_LIMIT` (1 MB):

- **< 1 MB:** batched into JSON payloads with base64-encoded content. Batches contain up to 32 files. New files are batched apart from edits, so an all-new batch can use one bulk commit when the server supports it. Each request respects `BATCH_UPLOAD_MAX_BYTES` (10 MB). Sent via `POST /sync/batch-upload`, with up to 4 requests in flight on desktop or 2 on mobile. Per-path failures retain their code and status for targeted reconciliation or terminal failure handling. Staging reads every receipt in one D1 query and each file then commits in its own coordinator invocation, so a batch stays within Workers Free D1 query limits.
- **>= 1 MB:** uploaded individually as binary via `PUT /sync/upload`, with up to 2 requests in flight. Each mode retains its retry policy.

`BATCH_UPLOAD_MAX_FILES` in `protocol/sync-limits.ts` is the per-request file limit,
and `worker-api/sync.ts:batchUpload()` splits a larger list into requests of that size.
With encryption, a batch holding a file of 1 MB or more, or more than
`ENCRYPTED_BATCH_MAX_BYTES` (8 MiB) in all, is sent as individual uploads instead.

Remote deletes in manual, selected-file, incremental, forced and automatic sync
use `transfer/delete.ts:deleteRemoteFiles()`. It waits for preceding uploads and
reconciliation to succeed, rechecks local absence, and uses `delete-batches.ts`
to send up to 32 conditional deletes per request with 2 requests in flight.
Rename preservation, expected hashes and revisions still guard every deletion.
A delete that clears an upload's name in the same run, as after a
[case-only rename](#case-only-renames), runs before the uploads instead.
Accepted sibling requests drain before cancellation returns; acknowledged
deletions are checkpointed. Activity reports **Deleting X of Y files** as batches
complete. Queue settlement and conflict retries remain with the calling mode.

Downloads smaller than 1 MB use `POST /sync/batch-download` in chunks bounded by `BATCH_DOWNLOAD_MAX_FILES` (50) and `BATCH_DOWNLOAD_MAX_BYTES` (8 MB), with up to 4 requests in flight on desktop or 2 on mobile. The files of one response are written to the vault up to 4 at a time on desktop or 2 on mobile; each write keeps its own local-change check and read-back verification. The Worker reads a batch's objects from R2 through a rolling pool of up to 6, its limit on simultaneous outgoing connections, and returns them in the requested order. Larger files use individual streaming downloads, with up to 2 in flight. The client validates returned paths, sizes, and hashes, and falls back to individual `GET /sync/download` requests if a batch response does not match its request or the server refuses it with a non-retryable status. A transport failure, retryable status (408, 425, 429, 5xx) or 401 instead fails that batch and every request not yet sent, as delete batches do; batch uploads stop the same way.

Implementation: `transfer/upload.ts`, `transfer/upload-pipeline.ts`, `transfer/prepare.ts`, `transfer/delete.ts`, `delete-batches.ts`

## Queue System

File events (create, modify, delete, rename) are debounced before syncing:

1. Events collected into the `pendingKeys` Set on `SyncQueueController` (`src/sync/queue/controller.ts`)
2. Delete events are keyed with a `\0delete:` prefix (e.g. `\0delete:notes/old.md`). NUL cannot occur in a sync path, so delete keys never collide with a file literally named `delete:...`. Only `src/sync/pending/pending-change.ts` builds or parses these keys
3. Rename events emit both a delete key for the old path and an upload key for the new path. A flush first moves each rename whose bytes are unchanged on the server, settling both keys, and uploads and deletes the rest
4. Debounce timer (default 5s) resets with each new event, with a 30s maximum wait
5. After the quiet period or maximum wait, `processPendingChanges()` flushes the queue. An edit to an already synced file of 1 MiB or more stays pending until the file has been quiet for one minute, for at most five minutes, because each upload sends the whole file again; other files in the queue still flush. File history already coalesces the copies these uploads replace (see **Remote recovery** below), so the hold only saves bandwidth. **Sync now**, periodic and foreground syncs, and full syncs upload it immediately
6. Each event receives a revision so reconciliation cannot clear a newer edit that arrived while the sync was running; opposite upload/delete events for one path are coalesced
7. After successful reconciliation, pending events from applied downloads, merges, and deletions are checked against the committed local baseline. Matching contents clear in the same run; newer events or differing contents stay pending. Incremental paths whose local and remote hashes already match also settle without another transfer.
8. A conditional-write conflict sends only the affected queue keys through a bounded three-attempt reconciliation pass; current remote metadata is fetched only for those paths, and unrelated vault paths are not scanned
9. A failed upload holds back the batch's remaining deletes while a retry or reconciliation will run them after the uploads settle, since a delete may be the old name of a failed upload. A failure the queue does not retry, such as a namespace conflict, holds back only deletes whose file was renamed to the failed path; every other delete proceeds

If a local Markdown file changes after an automatic merge has already been accepted remotely, Crate keeps the uploaded local snapshot as a virtual merge base and immediately replans the path. This prevents both overwriting the newer local edit and duplicating changes already included in the remote merge.

While a sync runs, `SyncState.writesVault` says whether it may change vault files.
Queue flushes, a first upload and the reminder setup wait only read the vault, so they
publish `writesVault: false` and the reminder and Reading writers keep working; every
other sync, and any exclusive operation such as a history restore, holds them back.
Readers never wait for sync.

Implementation: `queue/controller.ts` and `queue/flush.ts`

Sync Activity's sync button runs the standard sync with the unchecked pending
files held back (`SyncEngine.sync` with `held` keys). With automatic sync on the
list has no checkboxes and holds nothing back, since the next automatic sync
would upload the files anyway. The planners skip held
paths in both directions, as they skip ignored paths: no upload, delete,
download, merge or conflict copy, and their baselines and pending changes stay.
Only the planners see them; the queue and other ignore checks do not. The
cursor still advances, so it can pass a remote change to a held file. A
successful held sync therefore saves its held paths (`heldRecheckPaths`), and a
later incremental sync that no longer holds one replans it from its current
server metadata, which finds that change again if the local edit is later
discarded. A saved path gone from the server falls back to one full sync, which
verifies the absence before deleting the local copy; more than 500 held paths
request a full sync instead. When the held file itself syncs,
its conditional write meets the newer server version and reconciles as any
concurrent edit does.

Selected-file sync, used by history restore, classifies only the selected paths
against current server metadata. Ordinary uploads and deletes use the shared
transfer executors and concurrency limits, with progress reported per batch.
Only files that lose a conditional-write race fall back to individual
reconciliation. Remote deletions still wait for successful uploads and rename
preservation; unselected files and the global changelog cursor stay untouched.

File events also schedule a local content check after a 250 ms coalescing window,
including while automatic sync is off. Files matching their last-synced SHA-256
hash leave the pending list without a server request. The check refreshes their
verified modification times in one checkpoint write. New edits, changed baselines,
in-flight syncs, unreadable files, and outstanding durable mutations prevent stale
checks from clearing pending work. Previews remain read-only.

Raw notifications for tracked configuration and hidden files are checked locally
before publishing a new pending entry. Timestamp-only touches therefore do not
flash in Sync activity or change the sync indicator. These reads are serialized
to bound memory; real edits, deletions, unreadable files, and interrupted mutations
remain pending for ordinary sync and review.

## Local Manifest

Stored as `file-manifest.json` in the plugin directory, separate from settings to avoid write amplification.

**Structure:**
```json
{
  "version": 1,
  "generation": 1,
  "files": {
    "path": { "hash": "sha256...", "size": 1024, "modified": "ISO8601" }
  },
  "lastSeq": 42
}
```

**Crash safety:** serialized saves write a monotonically increasing `generation`
to `.tmp` first, then to the main file. Startup selects the newest valid
generation, including a newer temporary checkpoint alongside a valid older main
file. Unsupported checkpoints are rejected and preserved. Failed promotion keeps the
temporary checkpoint. A mutation revision ensures edits made during a save are
included in a follow-up checkpoint before that save finishes.

**Change log:** after a full checkpoint, saves append one JSON line to
`file-manifest.log` with only the changed or removed entries and the small recovery
state fields (restore intents, initial import and configuration state) that changed
since the previous record, with `null` clearing a field. Rename dependencies and
upload receipts, which a large folder move fills with one row per file, carry only
their changed rows: replay deletes the listed keys, then sets the listed rows in
order, which also keeps their insertion order. Upload diagnostics are appended:
a record carries only the rows recorded since the previous one, and loading keeps
the newest 50. A queue flush in a large vault rewrites neither the whole baseline
nor unchanged recovery state. The
log's header names the base checkpoint generation; loading applies its consecutive
records only when that base is the selected main checkpoint, so a log left behind by
an interrupted compaction is ignored. An interrupted append can only tear the final
line, which is dropped and forces the next save to compact. A damaged earlier record
stops loading. The log compacts into a new full checkpoint at 8 MiB. Durable uploads
also checkpoint every 64 receipts, removing their journal copies during long syncs.

**Optimization:** recovery full syncs skip re-hashing files whose size and mtime match the manifest entry. Manual and first syncs never trust timestamps.

**Encrypted server names:** entries stay keyed by plaintext path. An entry also
records its server path as `wire` when that path is not the tag of its name, such as a
note the server created for the iPhone shortcut under a random name. Edits keep that
server path; deleting or renaming the file drops it.

Implementation: `manifest.ts:LocalManifest`

## Error Recovery

- **Retry:** failed uploads retry up to 3 times with exponential backoff (1s base delay)
- **Cancellation:** abort and timeout stop the caller's wait and ignore late responses. Stopping the engine rejects concurrent transfers that have not started yet and any manifest save after the manifest closes, so a partial run can never be reported as a completed one. Vault discovery checks cancellation before and after every directory listing and hidden-file stat; a cancelled scan never returns a partial inventory. Local hashing also checks cancellation before updating a baseline. Obsidian's HTTP transport may still finish and commit a mutation remotely. Uncertain queued paths remain pending; retries use expected-hash writes and reconciliation, and cancelled incremental runs do not advance the changelog cursor. Concurrent workers and filesystem reads already in progress are drained before a failed operation unwinds. **Stop sync** clears displayed progress immediately, then waits for local work, saves automatic sync as off, and reloads the idle engine.
- **Local deletion recovery:** visible files use Obsidian's local vault trash (`vault.trash(file, false)`); hidden/unindexed files use the adapter's local trash. The vault's `.trash/` directory is always excluded from sync. A trash failure never falls back to permanent removal. The hash check and deletion are not atomic: an edit arriving between them remains recoverable in trash.
- **Upload memory:** incremental and queued uploads reserve room for the next maximum-size file before preparation, using the 48 MiB mobile / 128 MiB desktop budget and a 128-file cap. Chunks finish uploading before further contents are prepared; history retains paths rather than file buffers. Up to 2 files prepare at once, and each preparation in progress reserves a maximum-size file, so on mobile the 48 MiB budget prepares one file at a time. These budgets cover prepared binary contents, not total process memory or request encoding overhead. Because a transfer in flight holds several full-size copies (base64, ciphertext, decrypted bytes), mobile uploads and downloads of files of 8 MiB or more run one at a time, while smaller files keep transferring in parallel.
- **Incremental-to-full fallback:** if incremental sync returns `null` (changelog read error or cursor expiry), engine runs full sync
- **Restored server:** a changelog behind this device's cursor drops the baselines and cursor before the full sync, so it merges instead of rolling local files back (see [incremental sync](#3-incremental-sync))
- **Manifest recovery:** corrupt main file recovers from `.tmp` file
- **Startup event recovery:** the startup sync scans the vault itself, and vault events that arrive while it runs are queued once it finishes, keeping the latest change per path. Pending verification settles download echoes and other files that still match their baseline; real edits flush like live events. A replayed event whose file keeps the size and modification time verified with its baseline, as after a download, settles without reading the file; live events always compare contents
- **Conflict recovery:** the durable conflict registry recovers from `.tmp` and discovers visible or hidden conflict copies that were created before their metadata was committed
- **Revoked access:** a 401 shows the reconnect message in the status bar and Activity on every sync path. Full, incremental and forced syncs, queue flushes and queue reconciliation treat a 401 reported for one downloaded, uploaded or deleted file the same way. Its notice appears once until a sync succeeds or the connection changes, so background flushes that keep failing do not repeat it
- **Queue retry:** retryable flush failures are re-added to `pendingKeys`; version and validation conflicts request a targeted three-way replan for only the affected paths, with at most three compare-and-swap attempts
- **Large files:** local files over the file limit (25 MB unless a self-hosted server advertises more; see [self-hosting](self-hosting.md#sync-larger-files)) are reported as skipped issues, not failures. They never become pending changes or local deletes, settle in the queue without failing their batch, and do not hold back the changelog cursor or an initial import. If a file grows past the limit while initial import or force full sync reads it, that run stops with an error. A remote change to such a path still fails until the local file is reduced. A remote file over 25 MB is likewise reported as a skipped issue: it is not downloaded, the path keeps its existing baseline, and the changelog cursor still advances past it
- **Remote recovery:** replaced and deleted R2 objects are retained for the server's history period (see [history retention](#history-retention)), integrity-checked, and restorable with an expected-hash compare-and-swap. Deleted copies are always kept. Replaced copies are coalesced so that frequent saves do not keep a full copy each: a replaced copy is kept if it was the live version at the latest shared checkpoint, or if its path has no copy kept since that checkpoint. A commit saves a checkpoint before its own changes once the latest is ten minutes old, so this always keeps the state from before an editing session, the first version of a file created since, and at most one copy per file every ten minutes while editing; a drawing saved every 30 seconds keeps about 6 copies an hour instead of 120. Large files follow the same rule. A version restored from file history always keeps the copy it replaces. Copies that are not kept go to the reference-aware cleanup queue in the same D1 transaction. Intermediate saves within a window are therefore not recoverable, and an uncached merge base or pending-change preview for such a save is unavailable
- **Ignored remote cleanup:** changing ignore patterns never deletes data implicitly; settings provide an explicit preview-and-confirm purge action

## Pending change previews

Sync Activity compares the current local file with its last-synced contents.
Matching hashes need no baseline read. Changed text files use the on-device
Markdown cache first, then fetch the matching server copy or retained version
when the cache is unavailable (including JSON configuration files). Fetched
bytes must match the last-synced hash and size; a newer server version is never
substituted. Previews remain limited to 256 KB and do not modify files, the
manifest, or the sync queue. Uncached comparisons require a connection and a
server copy still within retention; failed loads can be retried.

## Discarding local changes

Sync Activity discard compares selected files with the local manifest and restores
their last-synced contents. It uses the on-device Markdown base cache first, then
fetches the matching server copy or retained version when needed, including for
JSON configuration files. Both preview and discard verify the same last-synced
hash and size. Cached copies remain usable offline; uncached copies require a
connection. Missing or unverified versions block review without changing files.
Discard does not upload changes or advance the remote sync cursor. Files absent
from the local manifest move to local trash; unchanged files are kept. Current
server copies can be restored up to the 25 MiB sync limit; uncached retained
versions use the server's 256 KB version-preview limit.

Confirmation rechecks local contents and manifest versions before applying changes.
Recovery copies are verified before replacing files, and edits arriving during
application are preserved. Restored files retain their last-synced revision, so
newer server changes are still discovered by the next normal sync.

## Returning to a history checkpoint

A shared checkpoint (`shared-history-checkpoints-v1`) is a position in the server's
change history: a `history_checkpoints` row with the changelog sequence, its time and the
file count, about one D1 row. No inventory or file contents are copied. Every `files`
row records the sequence that made it current (`live_from_seq`), and every kept version
also records the sequence that replaced or deleted it (`live_until_seq`), each written in
the transaction of that change. The vault at checkpoint S is the current files with
`live_from_seq <= S` plus the kept versions with `live_from_seq <= S < live_until_seq`.
A server move keeps the row's `live_from_seq` and logs the stored key, its sequence and the
old path in `file_moves`, so a copy moved after S is listed at the old path of its first
move after S. Restoring an earlier checkpoint therefore undoes plaintext renames too.
Checkpoints fall between transactions, so any sequence inside a change's own batch is
exact for every checkpoint.

The server saves checkpoints itself: the first statement of every commit batch saves the
vault as it is before that commit once the latest checkpoint is ten minutes old. An empty
vault or an unfinished initial import gets none. `POST /sync/checkpoints` saves the
current state for clients that ask; an unchanged state reuses its checkpoint. Checkpoints
are visible on all connected devices. Maintenance thins them: every checkpoint of the
last day, the first of each clock hour for a week, then the first of each UTC day for the
history period, about 400 at most at 90 days. The file count is
`server_state.file_count`, which each commit that adds or removes files updates in the
same transaction.

Expiry uses server time. A checkpoint is listed while its time is within the history
period and not before the version floor (see [history retention](#history-retention)).
Every version it needs was kept after it, at least the history period from its D1 commit,
so its bytes outlive it. Rebuilding reads every `files` row and, through the `kept_at`
index, only the versions kept since the checkpoint, in pages of 10,000 as the response
streams; the document lists files before the checkpoint metadata, which carries the exact
count. The plugin reuses the document it loaded for **Compare** when restoring the same
checkpoint. A checkpoint file download for a revision that is no longer kept returns 410
with `code: "version_unavailable"`. The server rejects expired checkpoint reads.
Checkpoint file downloads check the checkpoint and exact current/retained D1 path and
revision ownership; the client verifies size and SHA-256 against the checkpoint before
staging. Unlike text previews, these reads support the full sync-file limit.

Shared checkpoints
contain the full remote inventory; each restoring device preserves its current
excluded files and rejects exclusion changes during review.

The History tab keeps expandable sync summaries with uploaded, downloaded, merged,
and deleted files. Each file offers **File history**. A single
**Browse vault history** button opens a dedicated Vault history dialog above Sync
activity. Closing it returns to the unchanged activity list and its previous scroll
position. **Deleted files** in the Vault history header (also opened by the
**Recover deleted file** command) replaces the syncs with files deleted
within the history period from `GET /sync/versions`, newest first and grouped by
day. It keeps `deleted` versions on the plugin side, shows each path once, and
hides paths that exist again in the vault or on the server. Selecting one shows
its file history beside the list (Deleted files → Versions → Preview on narrow
screens), and a restored file leaves the list. The header's back button returns
to the syncs. Search also filters on the device, because encrypted names cannot
be searched on the server. The wider
screen combines sync selection, files, and saved-state previews in three panes
(History → Files → Diff on narrow screens). Saved contents load only when this
screen opens. A selected checkpoint is compared with the current vault on this
device, including unsynced edits and hidden configuration files, using complete
inventories and verified bytes. Both sides honor the current sync exclusions.
The diff reads **Current vault → Selected saved state**: red is current content
and green is the selected saved content. **Differences** counts files that differ
from the current vault, independently of the selected sync's transfer counts.
Matching inventories show an explicit matching-state message, including for the
newest checkpoint. The oldest checkpoint can be compared without a predecessor.
Selecting a point, completing a sync, or selecting **Refresh comparison** reads
the vault again. Browsing never initiates sync or writes files; incomplete reads
fail visibly instead of displaying a partial comparison.
Entries without checkpoints retain recorded paths and errors; they cannot provide
an exact saved-state preview. File previews retain the 256 KB text limit.

**Vault history → Restore to this point** opens one compact confirmation with the
number of current files that will change, including local unsynced edits. Excluded files remain untouched. The current server
inventory must match the device's baseline before reviewing. Required versions come from
the server's current files or retained history. A file whose exact saved version is no
longer kept keeps its current contents;
the rest of the vault is restored, and the completion notice lists those files by name.
Verification then expects their current contents instead of the saved state.
Confirmation stages and verifies all required bytes and originals under
`state-recovery/`, rechecks the complete local and remote inventories, then
persistently pauses automatic sync before applying changes. If staging or that
recheck fails, no file has changed and the staged copies are removed. Replacements use atomic text comparison or
local trash and checked creation; deleted files always go to local trash.

Explicit removals sync before restored uploads to support file/folder namespace
changes. The final full sync and inventory verification must both succeed before
restoring the previous automatic-sync preference. This is a recoverable multi-file
operation, not an atomic server transaction: an interruption can leave some files
restored. Automatic sync remains off on failure, including after restart; reopen
the checkpoint to review and finish, or recover original bytes using the saved
`recovery.json` inventory. Concurrent edits are preserved or surfaced for review,
and a mismatching final inventory is never reported as a successful restore.

## History retention

One server-wide setting, `server_state.history_retention_days` (7, 14, 30, 60 or 90, and 180 or 365 on a self-hosted server; NULL
means 30), sets how long replaced and deleted versions and shared checkpoints are kept.
Vault credentials read it with `GET /history-retention` and change it with
`POST /history-retention { days }`; the plugin shows it under **Sync options** →
**Keep history for** and confirms before shortening it. The Worker accepts only the
offered periods, and the column allows 1 to 365 days, so offering another needs no
migration. Each version stores `kept_at`, its
commit time, and expires once that is older than the current period, so a change writes
only the setting and applies to all kept history: a shorter period lets maintenance remove
older history, and a longer one extends versions maintenance has not started to remove.
Before deleting a batch's objects, maintenance raises a floor in `maintenance_state` to the
batch's latest `kept_at`, and versions at or below it stay expired whatever the period,
because their objects may already be gone. Checkpoints keep the expiry they were saved with, which
their stored metadata repeats, and are also hidden and pruned once they are older than
the current period. Both use the same commit-time rule, and a checkpoint saved before the
floor stays hidden after a longer period is set, so a checkpoint never outlives the
versions it references.
