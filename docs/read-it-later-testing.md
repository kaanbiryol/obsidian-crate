# Test Reading

Reading covers the plugin, server, web library, background extraction, automatic Reading-folder imports, and iPhone/Android capture flows. Reading is included in the schema-1 baseline; protocol 1 is the current contract.

## Try the browser now

Run `npm run preview:reading`, then open <http://localhost:8877/preview/start>. This starts the real built server in an isolated `.crate/reading-preview` directory. The link creates fresh Reading access on each visit. It does not connect to your real vault or deployment. Stop the command with Ctrl+C; its test data remains for the next run.

Save a public article, wait for extraction, open it, favorite it, add tags, archive it, and restore it to the inbox. Open an article and select **More** → **Save for offline** before testing offline reading. Offline changes remain listed as pending until the server confirms them. The exported recovery JSON contains saved articles and pending work, so keep it private.

## Test in Obsidian

1. Build with `npm run build`. Copy `dist/main.js`, `dist/styles.css`, and `manifest.json` into a test vault's `.obsidian/plugins/crate/` directory. Reload the plugin.
2. In **Settings → Crate → Reading**, turn on **Enable reading** (it applies to all devices). Use **Crate: Add link to reading list** and **Crate: Open reading library**. These work locally before connecting a server.
3. Connect the test vault to a server built from the same commit. For a fresh local server, use `npm run server -- start --local --data-dir ./test-results/reading-server`. For phone access, use the existing HTTPS server/tunnel setup described in the README.
4. With the server connected, **Enable reading** turns Reading on for the server too. An already enrolled Reminders web app should open Reading through its feature switch without another setup link. A browser without a connection signs in through the Reminders web app link. Setup links expire after 10 minutes and are single use.
5. Set Obsidian Web Clipper's destination to the Reading folder in the test vault and save with its default template. No Crate template or properties are required. Confirm it appears in the inbox, then favorite and archive it. Crate preserves the clip's body and filename; it appears in the web library after normal sync. With automatic sync off, select **Crate: Sync now**. Also test a plain Markdown note without frontmatter, a nested folder, an old Crate Reading template, and a note outside Reading (which must remain untouched). Notes without links should have no **Share** or extraction retry action.

The reader suppresses remote article images and active HTML. Source badges may request HTTPS favicons and fall back to letters when offline or unavailable. **Open note** uses Obsidian's normal Markdown rendering. All Markdown notes inside the Reading folder are adopted; notes outside it are untouched. Changes to Reading metadata preserve personal notes and unknown YAML properties.

## Test iPhone

For iOS 27, prepare the signed Shortcut on macOS 27 with `npm run release:prepare -- <tag>` before publishing the updated server. Pages verifies release checksums and serves it at `/shortcuts/v1/Save%20to%20Crate%20(iOS%2027).shortcut`. To sign locally without publishing, run `npm run build:reading-shortcut -- --pairing`. Generated files stay in `dist/`; only the public placeholder template is sent to Apple’s signing service. Native iOS testing must verify pairing, a share-sheet save that ends without a prompt in an unencrypted vault, a failure that stops on the **Couldn't save to Crate** alert, and that an encrypted vault refuses pairing.

Publish the generated `/shortcuts/help/` fallback before distributing the updated pairing flow. Its versioned pairing contract stays independent of the app protocol; see [shortcut maintenance](reading-shortcuts.md).


1. On the enrolled phone, select **Settings → Save to Crate shortcut** in the PWA. For a new phone, in Obsidian select **Set up on phone**, then **Copy link**, and open that link in Safari within 10 minutes.
2. Select **Download Save to Crate**, open the file in Shortcuts, and select **Add Shortcut**. If Safari saves it to Downloads, open the file from Files. Return to Crate and select **Connect in Shortcuts**. Crate creates the pairing code when you select **Download Save to Crate**; if it has expired, select **Create pairing code** first. The shortcut opens with the code as its input, shows the server host and asks you to confirm it. When Shortcuts asks to connect to the server, select **Always Allow**. Wait for **Crate setup saved**. If the link fails, for example because the shortcut was renamed, select **Copy code**, run the shortcut from **All Shortcuts** and paste when asked. Use HTTPS; the code expires after 10 minutes and works once. A new code replaces the previous one. If an exchange reply is lost, create a new code and run setup again. No permanent credential is copied out of the PWA.
3. Share a web link and select **Save to Crate**. Allow access to your Crate server if Shortcuts asks. The shortcut ends without a prompt once the bookmark is committed, and article extraction continues in the background. iOS shows its own checkmark however a shortcut ends, so it does not confirm a save; only the absence of an alert does.
4. Turn on Airplane Mode and share again: iOS shows its network error. With a revoked capture credential, the shortcut stops on **Couldn't save to Crate** with the server's message. Sharing the same URL again saves nothing new, without moving an archived item back to the inbox. Encrypted vaults refuse Shortcut pairing and saves (`409 shortcut_encrypted_vault`).
5. To read, open the web app link in Safari and switch to Reading. For installation, select **Share → Add to Home Screen** within 10 minutes. Library access and shortcut capture access are separate. The shortcut cannot read the library or vault.

The iOS 27 variant uses Apple's shortcut-scoped Storage to remember setup between runs. These values may sync to your other Apple devices through Shortcuts; they are accessible to the shortcut's owner. See [Apple's Storage overview](https://developer.apple.com/videos/play/wwdc2026/310/). Running without a shared URL opens setup again. Cancelling or entering invalid values leaves the previous stored configuration intact; pairing verifies the code with the server before saving the new configuration. A first share before configuration also opens setup.

The shortcut requires connectivity. Use the enrolled web app's link form for an offline pending save. Browser credentials expire after 90 days; paired capture access expires no later than its issuing browser session, is revoked with it, and can be revoked from connected devices in Obsidian. A changed tunnel hostname needs fresh browser enrollment and an updated shortcut endpoint. Create a new pairing code and run the iOS 27 shortcut from its library to reconnect.

For older iOS, `npm run build:reading-shortcut` still creates `dist/Save to Crate.shortcut`, with two installation questions. On the affected iOS 27.0 phone, **Add Shortcut** repeatedly did nothing after both answers and no shortcut appeared in the library. The iOS 27 variant avoids that installation path. The cause of the original failure is not established, and dismissing the stalled dialog did not fix the phone. Do not direct that tester through the original template again.

The manual iOS 27 variant remains available with `--first-run-setup` and expects an endpoint and Bearer header from Obsidian. Its native acceptance evidence below does not cover the new one-paste pairing flow.

Before accepting iPhone setup, verify installation, first-run configuration, and a share-sheet save ending without an alert on a physical device. On macOS 27, native testing verified import without questions, both runtime prompts, trimming pasted whitespace, rejecting a non-HTTPS endpoint and a header missing its Bearer prefix, the setup confirmation, and a later shared-link invocation reaching the request permission prompt with the stored endpoint and shared URL. Invalid reconfiguration preserved the previously saved endpoint. Those request probes used dummy credentials and a deliberately invalid hostname, and were stopped before any successful request. A clean reinstall also verified that sharing before configuration opens setup; cancelling left it unconfigured. These checks do not verify iPhone execution. Run `node --test scripts/reading-shortcut.test.mjs` on macOS for serialization and variable-reference regressions. After `npm run build:worker`, run `node --test scripts/reading-shortcut-server.test.mjs tests/browser/reading/reading-shortcut-browser-test.mjs` for real D1 redemption, expiry/revocation/scope boundaries, and Chromium/WebKit setup UI. Physical acceptance must additionally cover the website download opening Shortcuts, **Connect in Shortcuts** from the installed PWA (including the host confirmation and cancelling it), pasted pairing, cancelled/failed re-pairing preserving the previous setup, and a shared link ending without an alert.

The tester subsequently reported that the iOS 27 shortcut worked on the phone, but its **Open URLs** action immediately switched to Safari. The current template replaces that action with **Show Web View** and keeps the same prepared handoff. Verify this revised presentation on iPhone: save and duplicate-save confirmation, dismissing back to the source app, retry after a connection interruption, and closing before confirmation. The sheet must retain the handoff fragment long enough to commit the save, and must not be assumed to share the user's Safari Reading session. The iPhone sheet itself has not been verified on the Mac. Template revision 2 removes the sheet from the save path.

Template revision 1 uses the independent capture contract and opens either the server error page or a public support page for missing launch URLs. Revision 2 saves through `/reading/shortcut/v1/save` and opens no page: it ends silently on a `result: "saved"` receipt and otherwise stops on a **Couldn't save to Crate** alert with the server's message. Mock success and failure shortcuts confirmed on an iPhone that the Dynamic Island shows a checkmark however a shortcut ends, including after an alert and a cancelled menu, so the checkmark is never a save receipt.

The shortcut tests read the actual plist on every test platform and compare it with Apple's parser on macOS. All generated requests use the shared independent capture contract; app wire headers are absent. Real-server regressions exercise the serialized requests, pairing, Twitter bookmarks, receipt replay, library visibility, duplicate capture, and scope rejection. Chromium and WebKit cover a separate unenrolled save sheet, diagnostic copy and clipboard denial, safe GitHub issue drafts, expired/malformed responses, the public fallback, optional updates, page reuse, and retry/reload after a lost committed response. These checks do not establish physical iPhone sheet or native shortcut execution acceptance.

On a physical iPhone, also test revoked capture access, expired pairing, paused Reading, an incompatible Worker, re-pairing, and loss of connectivity before and after preparation. HTTP failures should open an error page with **Copy diagnostics** and **Report on GitHub**. A malformed launch URL should open `/shortcuts/help/`. A native permission, TLS, or network failure can stop Shortcuts before it opens a page; the browser cannot catch that OS error. Verify that diagnostic text and issue drafts omit the server address, article URL/title, credentials, pairing code, and capability. A retry after a lost receipt must confirm the same article without a second note.

## Test Android

Install the enrolled Crate web app in a browser supporting Web Share Target. **Share → Crate** opens Reading and saves the link without the form, offline included. The service worker keeps the incoming share on the device first, and an unconnected browser saves it after enrollment. If the save fails, the form opens with the link and the error. Paste a URL manually when the browser does not support share targets.

## Existing server upgrade

For future registered migrations, Cloudflare updates take a verified paired database/file checkpoint before applying the migration. Files are copied while sync continues; database triggers then pause writes by the old Worker while the database is exported and the migration runs. An interrupted backup resumes from progress saved as `crate_upgrade_backup`. The update retains its deployment fence after an uncertain failure; use the existing **Check and recover update** flow. The backup prefix is recorded in `maintenance_state` as `crate_upgrade_checkpoint`. `scripts/crate-recovery.py download-checkpoint --help` describes copying it into the ordinary paired recovery archive format. Backups consume additional R2 storage; files unchanged between backups share one copy, and the two newest backups are retained, plus any that an interrupted upgrade or a pending restore still needs.

For a future supported self-hosted upgrade, stop the server first, then run:

```sh
npm run server -- check-upgrade --data-dir /path/to/server-data
npm run server -- upgrade --data-dir /path/to/server-data --output /path/to/new-backup
npm run server -- start --local --data-dir /path/to/server-data
```

Keep the previous build and backup for recovery. Normal startup refuses an old schema instead of modifying it. Do not edit `server.json` or run fresh-install SQL over existing data.

## Verification and limits

A live HTTPS capture from `example.com` was extracted, published by the background job, and opened in the reader. Additional native-network probes fetched Wikipedia and rejected a mismatched TLS certificate. The signed Shortcut's variable connections were inspected in Apple's macOS app. Native setup and persistence checks and the subsequent iPhone report are described above; the revised web-sheet presentation remains a device acceptance check.

Automated checks exercise Markdown preservation, stable identities, source edits/deletion during extraction, exact retry receipts, capture-only scopes, one-use web app and Shortcut pairing grants, private-network rejection in the actual local runtime, schema upgrades, backup verification, Chromium and WebKit reading/capture flows, and existing reminders behavior. Chromium covers cold offline launch and the share-target POST; Playwright WebKit has a known offline-navigation limitation and covers cached reading without a cold offline reload.

Extraction uses Defuddle and linkedom (versions pinned in `package.json`). Defuddle's own `createMarkdownContent` produces the Markdown; Crate registers no formatting rules. A module-local DOMParser adapter lets the published browser bundle run in workerd. Crate validates links and excludes remote media before conversion, strips source-content diagnostics at build time, and rejects the library's raw-HTML error fallback. Before an extracted article, title or author, or a title shared with a link, is written to a note, Crate inserts a zero-width space into every Templater tag (`<%`) and every `$=`, which Dataview runs as JavaScript at the start of inline code or a code block, and after every raw HTML `<code>` tag, whose text can split that prefix across elements. It removes `dataviewjs`, the Datacore languages (`datacorejs`, `datacorejsx`, `datacorets`, `datacoretsx`), `js-engine`, `meta-bind-js-view` and `tasks`, and any language containing `\` or `&`, which Markdown decodes as escapes and character references, from every code fence marker, including fences in quotes and list items and fence examples inside other code, so plugins that run code from notes cannot run code from a saved page. These rules apply wherever the text appears, because no reading of the Markdown has to decide which fence is real. Other text keeps its bytes; code copied from a changed passage keeps the invisible character. Public X posts with server-rendered markup are selected by their exact post permalink; unrecognized login shells remain saved links. Defuddle's asynchronous extractors for X, Reddit, Bilibili and C2 wiki may call only the hosts allowlisted in `src/reading/extraction/defuddle-fetch.ts`, without cookies and with capped responses. Defuddle's two aggressive scoring/pattern passes stay disabled because they remove legitimate short lists and repeated headings; structural cleanup remains enabled. Cloudflare deployments enable `global_fetch_strictly_public`; the local runtime supplies a native network binding allowing public addresses only, enforced after DNS resolution. Redirects are checked individually, requests time out after 15 seconds, and decoded HTML is capped at 2 MiB. Crate does not send browser cookies or Crate credentials to websites. See [Cloudflare's public fetch boundary](https://github.com/cloudflare/workerd/blob/main/src/workerd/io/compatibility-date.capnp).

Login-only pages, JavaScript-only pages, bot protection, large pages, unsupported destinations, and failed fetches remain usable saved links. The queue holds up to 1,000 extraction jobs and retries fetch failures up to three times. A job that still cannot publish after eight attempts retries hourly as a saved link without its article and no longer blocks a Reading folder change. Public capture is limited to 30 requests per minute per credential; Reading writes share a 500-per-day credential budget and the deployment's edge admission limit. These requests, database operations, alarms, and saved files use the deployment's ordinary hosting resources.

The revised iPhone sheet flow, Android installation, an installed Obsidian/Web Clipper round trip, and a live Cloudflare upgrade/extraction run remain device/deployment acceptance checks. They are not implied by the automated browser and workerd results. No production deployment is changed by building or running the sandbox.

Selection highlighting: after `npm run build:worker`, run
`node --test tests/browser/reading/reading-highlights-test.mjs`. Chromium and WebKit
exercise automatic highlighting on selection release, both resize handles across
inline formatting and paragraphs, canceled drags, removal, repeated
undispatched edits offline, reopening, and server confirmation. Chromium also
reloads the cached app offline. Article extraction is a deterministic fixture;
the built PWA, IndexedDB, Worker mutations, and receipts are real. Check the
native long-press selection, release timing, handle dragging, and edge scrolling
separately on an installed iPhone. The same browser test also creates, resizes,
and deletes a highlight deep in a long article, asserting stable scroll position
and retained paragraph nodes through server confirmation.


## Native direct capture

Save a public article in Obsidian with no server configured, and with a configured
server offline. The bookmark must appear immediately; article text arrives locally
without sync or a Worker capture request. Enable normal sync and confirm the same
note reaches another device without a second article download on the server.

Disconnect the network, save a link, and reopen the reader. The bookmark remains;
**Try again** downloads after reconnection. Close Obsidian during a download and
retry the retained bookmark after restart. Edit the article block, replace or delete
the note while downloading; a late result must never overwrite or recreate it.
Metadata and personal notes outside an unchanged empty article block are preserved.
The mobile plugin uses the same native capture path. Unencrypted PWA captures use
the server queue; encrypted PWA captures ask the server to download the page and
encrypt the result in the browser. A failed download leaves a bookmark with **Try again**.

Obsidian's `requestUrl` buffers a whole response and cannot stop a download, so native
capture decides from headers first. A `HEAD` request rejects a link whose declared type
is not HTML or whose declared size exceeds 2 MB. The `GET` then asks for at most 2 MB
plus one byte with a `Range` header, and a partial response must cover the whole page.
Servers that refuse `HEAD` or ignore `Range` still work; one that does both and omits
its headers can still send a large page in full. YouTube details, transcripts and
Defuddle's allowlisted extractor requests keep their own limits.

Automated coverage: `src/reading/desktop-capture.test.ts`,
`src/reading/data/library.test.ts`, `src/reading/runtime.test.ts`, and
`npm run test:reading-extraction`. Native request transport, redirects, installed
Obsidian appearance and device-to-device sync still require host acceptance.

## Unified saves and YouTube transcripts

Use matching plugin and Worker/PWA builds. Reload Obsidian after installing the
plugin build; update the server and accept the PWA update before testing its new
reader.

1. Import [Crate Reading](../templates/crate-reading-clipper.json) into Web Clipper
   and set its note location to your configured Reading folder. Clip a normal
   article and a YouTube video whose preview includes timestamped transcript text.
   Highlight two passages in Web Clipper first, one with a note. Both should
   appear in the article's **Highlights** view with their dates and the note,
   and the `crate:clipper-highlights` comment should be gone from the note.
2. Save the clipped video's shortened URL in the sidebar and PWA. The existing
   note should open, retaining tags, favorites, archive status and highlights.
   Repeat with a watch URL, Shorts URL, and a different timestamp.
3. Save a new video URL. Metadata remains useful if captions fail. Select **Play
   video**, seek using timestamps, select and highlight transcript text, and add a
   personal note. Open its Highlights view and select **Seek to** or **Open moment
   on YouTube**. Check that another save does not replace those edits.
4. With the video pinned, confirm it stays above the transcript, which follows
   smoothly. Seek in the video, then tap passage text: both directions should
   stay synchronized. Select text: the video should seek without moving the text
   during selection or highlight editing. Select **Unpin video** and scroll freely
   while the video plays; playback must not move your reading position. Confirm
   tapping or selecting text starts playback even from a paused or unopened player,
   with the hand cursor over the whole passage. Toggle **Pin video** / **Unpin video**
   while playing and confirm playback is retained. Check reduced motion, long transcripts,
   small screens, larger text, fullscreen, background/resume and closing the reader.
   Drag the handle below the player to shrink and enlarge it to the full reader
   width. Confirm the transcript width and playback position stay unchanged. Try
   touch dragging, keyboard arrows, Home/End, Escape during a drag, double-click
   reset and rotating the screen. If the video grows too tall to pin, select
   **Pin video**: it must remain enabled and shrink the player only enough to fit,
   preserving playback. Repeat with an unopened preview and a short landscape
   window. Pinning an already fitting video must keep its size. Enlarge the preview
   before starting playback by selecting transcript text: the player must keep its size without repeatedly
   pinning/unpinning or making the page jump near the maximum pinned height.
   Shrink a pinned video narrower than the transcript, then scroll. Earlier text
   must stay hidden across the full pinned area; clicking beside the video or
   controls must not seek to a covered passage.
5. Reopen a cached transcript offline. Read and annotate it, reload, then reconnect
   and confirm the same highlights in Obsidian and the PWA. Playback needs network
   access; unavailable playback must retain the original YouTube link.
6. With encryption enabled, save a link the server cannot download. The web app
   should save an encrypted bookmark marked unavailable with **Try again**. Keep
   both the source URL and text off the plaintext Worker capture routes.

Automated coverage: Reading unit tests; local Worker Reading/encryption integration;
`reading-video-test.mjs` for real Chromium/WebKit document and Shadow DOM
selection with a simulated player transport; and the existing content-security
browser harness. Physical iOS/Android playback, fullscreen, installed-app gestures
and background/resume remain manual acceptance. A public-video smoke check also
confirmed real transcript extraction and iframe playback messages from Chromium;
it does not establish availability for every YouTube video or device.

## Testing notes

Choosing and running suites is covered in [testing](testing.md).

### Optimistic Reading actions

After building the Worker, run `node --test tests/browser/reading/reading-optimistic-test.mjs`
for Chromium and WebKit coverage of immediate link saves, continued editing during
delayed requests, tags and highlight notes, offline changes, and conflict rollback.
The tests use the built PWA, native IndexedDB/Web Locks, and the real local Worker.
Chromium also verifies offline reload; WebKit verifies offline use in the current
document. Physical installed-app acceptance remains a device check.

The Reading library, consent, optimistic-action and highlight suites, plus the
PWA header and dock suites, share
`tests/browser/support/worker-browser-fixture.mjs` for the disposable Worker, HTTP bridge,
authenticated setup requests and cleanup. Request gates and lost replies stay in
their individual scenarios through `handleRequest`; normal requests still reach
the real Worker and its storage bindings.

`reading-browser-test.mjs` gives shell/settings, cross-feature navigation, reader
history/geometry, offline replay, sharing and enrollment/logout separate scenarios
with fresh Worker and browser state. Each seeds its own required articles and
offline cache, so an earlier layout failure does not skip the remaining checks.
Both Chromium and WebKit retain their existing platform-specific coverage.

Reading persists changes locally before updating the UI and sends them in the
background, like Reminders. Unsent edits combine while preserving their original
preconditions; edits made during a request queue behind its immutable request body.
Interrupted requests get the same short, bounded retries as Reminders, using those
exact bytes and their original operation identity. Automatic retry limits survive
foreground events and reload; **Settings → Sync → Refresh all** can
retry uncertain changes explicitly. The browser test covers this against real
server receipts, including repeated lost acknowledgements.
`useReadingSession.test.ts` and `useReadingSync.test.ts` use real React effects and
rerenders. Sync coverage checks irrelevant keyed storage events, auth/logout/clear
invalidation, coalesced connection/list requests, and delayed connection checks
after pause, replacement or unmount. `useLocalReadingArticle.test.ts` covers competing opens, Back, library
replacement, unmount and late update completions.
Rejected edits and their dependents remain available for export in settings.
New links appear immediately; editing them becomes available when extraction finishes and the server
publishes their Markdown note. Article extraction still requires a connection.

### Saved YouTube videos

For YouTube video capture, run the focused `youtube`, `desktop-capture`, and
Reading extraction transport unit tests plus `reading/captures.integration.test.ts`
in the Worker runtime. After building the plugin, run
`node scripts/visual-test-run.mjs tests/visual/reading-video.spec.ts --workers=2`
for Chromium/WebKit coverage in both plugin and PWA hosts at phone and desktop
widths. It checks loaded and failed thumbnails, metadata failure/pending states,
timestamp-preserving watch links, retained note text, tags, favorites, and watched
state. Screenshots use synthetic thumbnail fixtures; physical-device playback
handoff and hosted YouTube availability need separate verification.

### Reading fetching consent

After `npm run build:worker`, run
`node --test tests/browser/reading/reading-consent-test.mjs` for Chromium and WebKit
coverage of the full article save disclosure, automatic extraction,
and library access after fetching is disabled. Light/dark phone screenshots are
written to `test-results/reading-consent/`. This uses a real local Worker; physical
iPhone keyboard and VoiceOver checks remain separate.

Shared feature regression coverage: `src/plugin/feature-settings.test.ts` checks
server-first updates, offline failures, and cross-device reconciliation;
`src/cloudflare/worker/server/feature-policy.integration.test.ts` checks stale edits, scoped
access, blocked Reading publication, retained jobs, and reminder resume without
repeat delivery. The Reading capture browser test also pauses and resumes from a
second client and verifies the current browser hides and restores Reading.
