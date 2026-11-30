# PWA storage recovery

The browser stores confirmed reminder snapshots in the `crate-reminders` IndexedDB database. Pending commands use one local-storage key per operation; editor drafts use session storage. An offline-copy rebuild touches only the selected folder's confirmed snapshot and freshness metadata. It never changes pending commands, drafts, server data, or Markdown files.

## Confirmed offline copies

The current database version is 1. Databases create `snapshots` (one metadata record per folder), `freshness` and `notes` (one record per note, keyed by folder and path). Unknown store layouts, unexpected keys, and newer database versions are preserved and reported as unsupported. A later layout is added as database version 2 with an upgrade step. The step runs inside IndexedDB's upgrade transaction, only when the stored layout matches its released version, so an interrupted or failed upgrade leaves version 1 and its data in place. There is no destructive automatic downgrade or database reset. A future migration must follow the same ownership checks or use a separate database name.

Opening the cache stops waiting when IndexedDB reports a blocked upgrade, or after three seconds without an outcome. An abandoned request closes its eventual connection and aborts any later upgrade. Startup and confirmed network mutations can continue. **Offline copy unavailable** explains the problem. Close other tabs and select **Rebuild offline copy** to retry known-format access and request a full server snapshot. Unsupported formats require their matching application version; the rebuild action does not erase unknown stores.

A save rewrites only notes whose reminders changed, in one transaction with the folder's metadata. Each note record carries a random version outside its sealed contents; the metadata lists every note's path and version, so a missing, extra or separately replaced note rejects the whole snapshot. A writer reads that list, not the notes, inside its transaction and rewrites any note another tab replaced; unreadable metadata replaces every note. A failed write aborts the transaction, keeping the previous snapshot. Confirmed results of one outbox drain stay in memory and are saved in one write when the drain ends, before the list reload. The outbox removes each command once its result is confirmed, so the app also saves these results when the page becomes hidden or is unloaded, before a background kill can drop them. Each pending command stays in its durable outbox entry until the server confirms it, so a tab closed mid-drain before either write leaves only an older confirmed copy, which the next delta read repairs; the confirmed change itself is on the server.

Snapshots require complete envelope and reminder validation, unique identities, valid explicit dates and recurrence, scoped file paths, and source-issue metadata. Damaged snapshots retain their bytes until a successful replacement or explicit rebuild. Their ETags are not reused. The entire snapshot is rejected rather than presenting a silently shortened list. Without a valid offline copy or server response, the app shows its load error instead of rendering damaged records.

Live list responses use the same reminder validation before replacing the UI or
offline copy. Malformed lists preserve the current confirmed reminders and ETag,
and show a refresh error. Mutation acknowledgements also validate the complete
record before confirming a pending command; an invalid acknowledgement retains
the command for reconciliation with its original operation identity.

Each snapshot includes a SHA-256 digest of the session credential. The credential itself is not stored in IndexedDB. A replacement session cannot hydrate its predecessor's snapshot, including when an older tab blocks deletion. Successful refreshes recreate the offline copy under the current session. Failed writes preserve the previous committed snapshot and show that offline storage is unavailable.

Explicit logout still deletes the whole private cache and clears pending commands/drafts. A blocked delete remains queued by the browser; the app promptly reports that it could not confirm erasure and directs the user to close other tabs and clear site data. It does not report a blocked deletion as successful. Session and cache generations prevent delayed writes from recreating the signed-out snapshot.

## Pending command retries

Reminder commands retain their automatic retry deadline and attempt count through
reloads, foreground changes and reconnection. After three uncertain attempts,
automatic sending pauses. Explicit retry, a pull to refresh or sync refresh, or
**Resume saved changes** for an earlier session starts another attempt budget with
the same operation ID and request body.
Rejected commands remain available for review.

## Damaged pending commands

A damaged or unsupported pending-command entry is quarantined in its original local-storage key. Reading the queue neither rewrites nor deletes it, and needs no additional storage space. Valid commands remain available and can sync with their original operation IDs and request bodies. Valid commands from an earlier session still require the existing same-folder review and resume action. A damaged destination never overwrites a valid earlier-session recovery source.

**Damaged pending changes** shows the number of affected entries and a text preview. It includes damaged entries for the enrolled folder from any session and every change saved for another reminders folder, by this or an earlier session, since those can no longer be sent. A current-format change that blocks an app update therefore always appears here or under the earlier-session resume action. **Export damaged entries** downloads a JSON file containing the exact original strings and their storage keys for the current origin. Healthy commands for the enrolled folder are excluded. Pending changes open only once Reminders is unlocked, so encrypted commands are never mistaken for damaged ones while their keys are unavailable. The preview renders text, limits each entry to 20,000 characters, and scrolls within the mobile viewport; the export contains every byte represented by the stored strings.

Compare the export with current reminders before restoring missing text in Obsidian. An uncertain request may already have committed. Damaged requests are never automatically repaired, replayed, or assigned replacement operation IDs. Exported files contain private reminder text and should be kept locally or redacted before sharing.

After confirming **I saved and reviewed the export**, **Remove exported copies from device** removes only still-damaged entries whose current key and string exactly match that export. Changed, repaired, unexported, or differently scoped entries survive. The operation uses the same cross-tab lock as sending. Explicit logout clears quarantined entries along with other pending commands. Storage-access failures still block queue initialization with an actionable error; an unreadable storage API is never treated as an empty queue.

## Saved editor drafts

Opening an editor validates every stored draft field, recurrence and retained-attempt envelope before rendering it. Malformed JSON, damaged fields, out-of-folder attempts and a different recovery operation remain in their original session-storage key. **Saved draft needs review** offers the same exact-string export and reviewed removal controls as damaged pending commands. Closing or reloading that screen preserves the draft. Export and compare it with current reminders before removing it and opening a fresh editor; a retained earlier attempt may already have committed.

Removal verifies the enrolled folder, storage key and full exported string immediately before deletion, then verifies deletion succeeded. A changed draft or storage error keeps the editor blocked with an explanation. An unreadable storage API offers retry and never opens an editor over an unknown draft. Ordinary valid drafts retain their restore behavior; obsolete attempted-save envelopes require review. Explicit logout still clears drafts as a privacy operation.

## Verification

`pwa-cache-test.mjs` covers creation, metadata-only 304 refresh, stale revision guards and clearing. `pwa-cache-recovery-test.mjs` runs native IndexedDB in Chromium and WebKit: unsupported-layout preservation, an old connection blocking upgrade, abandoned-request fencing, damaged rows, quota and denied-storage failures, folder-only rebuild, session isolation, future-format preservation, and blocked deletion. It checks that pending-command and editor-draft bytes survive.

`pwa-storage-upgrade-test.mjs` runs native Chromium and WebKit IndexedDB through ordered upgrade steps, a failed or throwing step (the database stays at its old version with its records), an unknown layout, a missing step and a newer version.

`pwa-cache-recovery-ui-test.mjs` exercises the built PWA against native IndexedDB: blocked startup retains the live reminder UI, the keyboard recovery action rejects an unsupported format until explicit cache clearing, a hanging or 503 encryption check shows the **Couldn’t connect** banner within about 10 seconds above the read-only unencrypted offline copy and refuses edits, damaged cached rows stay unrendered during network failure, and reconnection replaces them without using their ETag or losing drafts and pending commands. Cloudflare responses use the local preview server; these tests do not establish physical-device or hosted acceptance.

`pwa-outbox-recovery-test.mjs` exercises two built-PWA tabs in Chromium and WebKit at a mobile viewport. Healthy current and earlier-session commands sync despite damaged neighbors; only valid operation bodies reach the preview server. Downloads preserve exact Unicode and malformed JSON strings, markup stays inert, an earlier sign-in's change for another folder is listed and exported, and removal after a concurrent edit preserves changed and unexported entries. Unit tests also cover quota-free quarantine, invalid reminder presentation fields, conflicting recovery destinations and explicit logout cleanup.

`pwa-optimistic-test.mjs` verifies that exhausted retries stay paused after reload,
online and foreground events, and that explicit retry sends the same request bytes.
Hook tests also check that automatic wakeups wait for the saved deadline.

`pwa-draft-recovery-test.mjs` verifies the built editor in Chromium and WebKit: malformed fields stay unrendered, close/reload preserves exact strings, export includes full Unicode text without executing markup, and changed or failed storage removals cannot open an editor over the retained draft. Other folders remain private, and no reminder mutation is sent during recovery.

## Storage protection and pending exports

The installed app asks the browser for persistent storage once at launch; browser tabs never ask unprompted. **Settings → Device storage** appears only while unsynced changes sit in best-effort storage, and **Ask browser to keep data** requests persistence where supported; denial keeps the section shown. Persistence reduces automatic eviction risk but cannot protect against clearing site data, device loss, or every platform policy. Pending mutations exist only on this device until their server outcome is confirmed.

**Settings → Sync → Export unsynced reminders** saves all current-session pending changes with their exact request bodies and operation IDs. The export contains private reminder text but no session credential. It does not discard anything or replay the export. Keep it outside browser storage and compare with current reminders before recovering text; uncertain operations may already have committed. Routine pending changes use the header sync indicator without a separate notice, including while offline.

Logout invalidates in-memory authority and removes private rendered content before attempting any storage deletion. Token, draft, queue and cache cleanup run independently; failures leave a persistent sign-in-screen warning and direct the user to clear site data and revoke the browser session in Obsidian. A failed token removal cannot guarantee that reloading the browser will forget that credential. `pwa-storage-safety-test.mjs` injects these failures in the built Chromium and WebKit clients, checks persistence grant/denial/unavailability and downloads an ordinary pending export.

## Reading storage validation

Reading's version-one database uses the same bounded single-store opener as the
encryption databases. It rejects unknown stores, unexpected key configuration,
and newer versions without modifying their data. Blocked requests fail promptly;
the three-second deadline aborts pending upgrades and fences late connections.
Closing an obsolete connection releases Reading's cached handle so a later open
can retry.

Reading validates session fields, saved article copies, drafts and pending commands
when reading browser storage. A damaged pending queue blocks dispatch and retains its
original records for **Export earlier changes** or **Export Reading data**. Validation
preserves exact dispatched request bodies, operation IDs and unknown metadata. It never
repairs an uncertain command or interprets an unreadable queue as empty.

Hydration reads the queue and draft independently; the library itself is never stored on the
device, so a refresh needs no stored list. A damaged draft remains
untouched: the empty capture form cannot overwrite it during startup. Export and review
the retained data before changing browser storage; reload after repairing storage.

`src/pwa/reading/storage/storage.test.ts` covers malformed durable records and exact-byte
preservation. `tests/browser/reading/reading-optimistic-test.mjs` also verifies native
IndexedDB preservation through reload and retry in Chromium and WebKit.

After a confirmed library load, one IndexedDB transaction removes the readable offline copies
saved under earlier sign-ins (whose session IDs change with the credential and folder
generation). This session's saved copies are never evicted. Pending changes, drafts,
saved request attempts and unreadable records stay for review and export, except captures
an earlier sign-in to the same Reading folder never sent: hydration moves those into
the current queue under the queue lock, in one transaction. They have no operation ID
or receipt yet, so sending them cannot repeat a write. Removing an
earlier sign-in's reviewed changes also removes its saved request attempts.
The library list stays on the server and in memory; only articles saved for
offline are stored. A list response never removes an offline copy: a source issue
remains visible while the saved copy is retained, and a page without the article
does not prove it was deleted. Neither does the change feed, whose removed paths include
notes moved away or hidden as duplicates. Only a delete sent from this device and confirmed by
the server removes the copy and its images (`reloadReadingAfterWrites`); an article deleted on
another device keeps its copy until the user removes it. Unknown article records remain available for export.
An offline copy also stores the vault images its note links to and, while **Article images** is
**Load from the website**, its web images, one record per image
(`article-image:<session>:<reading id>:<path or https URL>`), sealed like the copy. Refreshing the
copy downloads only images it does not hold and drops ones it no longer links to; removing the
copy, or the earlier sign-in pass removing it, removes its images. Images are left out of the
recovery export, since the vault keeps them or the note links to them.
HTTP failures and rejected pages leave stored copies, pending changes and drafts
unchanged.
`tests/browser/reading/reading-cache-recovery-test.mjs` and
`tests/browser/pwa/pwa-reading-encryption-storage-test.mjs` test these boundaries in native
Chromium and WebKit storage.

Reading enrollment captures the current credentials and logout marker before
exchanging a setup grant. A delayed response cannot replace a newer session or
restore access after logout. Unused returned credentials are revoked on a best-effort
basis without storing their install grant or hydrating private data.
`tests/browser/pwa/pwa-auth-recovery-test.mjs` checks these cross-tab races in Chromium and WebKit.
## Encrypted enrollments

Encrypted enrollments unlock before reading private local state or draining the queue. Non-extractable folder and notification CryptoKeys live in `crate-encryption-keys`; a wrapped local key protects outbox/draft values, snapshots, cross-tab settlements and `crate-encrypted-reminder-attempts`. The same attempts store keeps a sealed index of parsed notes from the last complete encrypted list, bound to the keys, folder and PWA build, so a cold start downloads only notes whose revision changed. Each note is its own sealed record keyed by revision, so a change seals and writes only the changed notes; logout clears it with the attempts. Like the Worker, the encrypted client answers an issue-free list with `X-Crate-Delta-Base`, and a read that names the last base it answered gets a delta of the changed notes, so the app re-validates and re-stores only those. Unlike the Worker, it gives a list with issues no delta base, so the next read is complete. The base is a digest of the keys, folder, build and each note's revision by plaintext path, so after a reload the persisted index still answers a delta for the base of the list it holds; any other base, or a missing index, gets the complete list. Unlocking preserves and encrypts the current folder's existing pending text in place. Quota failures keep the original bytes; damaged ciphertext remains quarantined. Exporting a healthy pending change explicitly decrypts its contents, so protect the downloaded file. Existing offline snapshots remain read-only. Expiry preserves keys and drafts for same-folder recovery; explicit logout clears them. See [encryption](e2ee-implementation.md).

Automatic attempt cleanup uses the server's operation day and keeps acknowledgments for the full 180-day retry window. It removes only expired acknowledged records without an outbox reference in any session, skips deletion while this tab has drafts, and preserves uncertain, rejected, damaged, and unknown-format records. Cleanup is bounded, shares the outbox Web Lock, and aborts if session authority changes. It does not delete drafts, pending commands, or encryption keys.

After a destructive encryption reset and explicit logout, already-open tabs can adopt a fresh unencrypted enrollment without reloading. The current session's encryption check releases the old in-memory storage lock before enabling drafts, pending commands and offline caching. Retained encryption markers, failed online checks and responses from an older session cannot unlock plaintext writes; any leftover ciphertext remains unchanged for recovery. The startup check stops waiting after 8 seconds. A check that gets no answer (network error, server error, timeout or an unreadable reply) keeps private storage, drafts and pending commands locked and never unlocks plaintext writes. A refusal (403, 423 or 429) is treated the same way, but its notice shows the server's reason instead of the connection message. On a device with no encryption evidence (no remembered encrypted session and no key in the link), Reminders and Reading show their unencrypted offline copy read-only under the **Couldn’t connect** banner with **Retry**, and dim their **+** button; editing waits for an answered check. Otherwise **Unable to connect** with **Try again** replaces the unlock screen. Only an unlocked folder key removes a plaintext snapshot. Both features retry the check when the app reconnects or returns to the foreground. On a device with no encryption evidence, Reminders reads its offline copy and sends its first list request while the startup check runs. It shows neither until the check accepts unencrypted mode, and that request does not let later plaintext requests skip the check. Any other answer discards both and reads again under the verified state.

A valid folder grant can repair damaged saved data or notification CryptoKeys by decrypting the existing wrapped browser key. Recovery preserves that local key, so pending attempts and drafts remain readable. Unsupported records, a damaged wrapped key, mismatched folder identity, and older grants remain unchanged for recovery; they never trigger a replacement random local key. Logout carries its session check through cache cleanup, module loading and IndexedDB transactions, so delayed cleanup cannot erase a replacement session's keys or immutable attempts.

Opening either encrypted database rejects a blocked request immediately or stops waiting after three seconds. Startup and unlock report a retryable storage error; failed logout cleanup still reports unconfirmed erasure. Abandoned opens close late connections and abort late upgrades, so they cannot enroll keys or modify attempts after reporting failure. Unknown database versions and stores remain untouched. Push display has its own three-second deadline covering both key reads and decryption: it shows the generic **Crate reminder** notification if private display text cannot be obtained in time.

Encrypted Reading protects library/article caches, drafts, pending semantic commands and exact wire attempts in `crate-reading-v1`. Enrollment migrates only the current session's records and shared drafts in one transaction before hydration; failure leaves originals intact. Reading uses an independent local cipher wrapped by its Reading folder key. A recovery export includes readable unlocked records, preserved unreadable ciphertext and wrapped local-key metadata; keep exports private and retain the original folder recovery key.

A link shared to the installed app is staged first with a non-extractable device-local share key, so it survives the unlock reload. Shared records bind their encryption to their random share ID; logout deletes the key and records together. Key creation/write fencing prevents an in-flight share from silently surviving with a deleted key. Once a connected Reading session copies the link into its draft, the staged record is deleted, so dismissing the form keeps only the draft and dismissed shares no longer count toward the 200-share limit. A page opened without its `?share=` parameter, for example by an enrollment link, takes the newest staged share unless the draft already holds a link.

## Testing notes

Choosing and running suites is covered in [testing](testing.md).

### PWA sync coordinator

After building the Worker, run `CRATE_WORKER_PREBUILT=1 node tests/browser/pwa/pwa-sync-coordinator-test.mjs`.
It exercises the built app in Chromium and WebKit with native IndexedDB and localStorage:
Reading dispatch while only Reminders is rendered, reminder dispatch while only Reading
is rendered, a Reading refresh failure that does not block reminders, shared header
status, and paused queues retained through reload and resumed without opening their
screens, plus immediate logout and remote cleanup feedback with the other screen
unmounted. The preview supplies synthetic domain APIs; existing receipt and auth recovery
suites cover their separate server and session guarantees. Settings opens sync details
without mounting the other feature's screen. Physical installed-app acceptance remains
a device check.
