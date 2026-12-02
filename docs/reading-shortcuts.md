# Maintain Reading shortcuts

Installed Shortcuts are independent clients. Updating a Worker or the app wire
protocol must not require users to edit native actions or install another
shortcut when capture semantics remain compatible.

## Contracts and source

`src/reading/shortcut-contract.json` defines the capture contract version,
template revision, minimum supported revision, API paths, and public download,
support, and issue links. The native builders, Worker metadata, save page, PWA
setup, and contract documentation use this source.

The capture contract is version 1; the template is revision 2, and revision 1 is the
oldest supported. The app wire
protocol in `src/protocol/server-info.ts`, server revision in `src/cloudflare/server-release.json`, and D1
schema are separate numbers. Do not change the capture contract or native
headers merely because one of those numbers changes.

The published download (revision 2) sends the shared URL to the native save
route below and opens no page. A save ends without UI; iOS then shows its own
checkmark. iOS shows that checkmark however a shortcut ends, after an alert too,
so every failure stops on a **Couldn't save to Crate** alert instead. Revision 1
templates keep preparing a save that the server's save page commits. Encrypted
vaults refuse pairing, saving and preparation with `409 shortcut_encrypted_vault`,
since the server cannot encrypt the note.

- `POST /reading/shortcut/v1/exchange` accepts only `{ token }`, redeems a
  short-lived pairing grant once, and returns capture access. Pairing codes use
  the `/reading/shortcut-exchange#<grant>` format; the native
  template derives the versioned request URL locally and sends the grant in JSON.
  The PWA creates a code when the user downloads the shortcut. Its **Connect in Shortcuts** opens
  `shortcuts://run-shortcut?name=Save%20to%20Crate&input=text&text=<code>`. A
  pairing code as input always runs setup, asks the user to confirm its host
  (any page can open that link), and is never saved as an article. Without it,
  setup asks for the code to be pasted.
- `POST /reading/shortcut/v1/save` accepts capture access and only
  `{ url, title? }`, commits the capture, and replies with its receipt and
  `result: "saved"`. The template matches that string rather than `saved: true`,
  because Shortcuts shows booleans as localized text. Any other reply shows its
  `error`, or a fixed message when there is none. Sharing an already saved link
  returns the existing item, so sharing again after a lost reply is safe.
  Pairing stores the save route; the template also rewrites a stored revision 1
  preparation route to it.
- Revision 1 only: `POST /reading/shortcut/v1/prepare` accepts the same body and
  creates the immutable capture operation and a five-minute capability.
  Preparation is not a save receipt. The public save page commits that
  capability using the live server's current app protocol, shows **Saved** only
  after a valid durable receipt, and offers the revision 2 download. Retry and
  reload reuse the same capability and operation.

Only the versioned shortcut routes bypass the general app protocol. Other routes enforce the normal protocol checks.

## Future changes

Increase the template revision when native actions change. Keep the contract
version fixed for compatible UI, diagnostics, and setup improvements. Old
templates keep saving and the live page offers an optional download when their
revision is older. Users install updates themselves; no fetched shortcut or
plugin code executes automatically.

The Worker admits only the current contract's routes; other contract versions
receive 404. For a breaking capture change, replace the versioned route and
distribute the new native template with the release. Keep capture scope limits
intact and add regression fixtures for the new requests. Do not broaden the
general wire gate. A template below the minimum revision receives
**Update your shortcut**.

New installations use a fresh pairing code from the enrolled Crate app. Failed re-pairing must leave previous
stored configuration intact; a lost successful exchange needs a new one-use code.

## Failure pages and privacy

Revision 2 shows each native HTTP failure's message in an alert. Recognized
failures also return a same-origin error launch URL, including authentication,
compatibility, and rate-limit failures; pairing failures and revision 1
templates open it in **Show Web View**. Missing or unusable launch URLs open the public
`/shortcuts/help/` page. That page is built from the same renderer and browser
logic as the Worker page and cannot commit saves.

**Copy diagnostics** includes stage, status, a known error code, request ID,
server revision/fingerprint, PWA asset version, app protocol, shortcut contract/revision, browser family,
and iOS version when available. It excludes the server address, article URL and
title, bearer credential, pairing code, capability, and raw server error text.
Clipboard denial reveals selectable text. **Report on GitHub** opens a prefilled
draft that the user reviews and submits. Error fragments are cleared from the
address bar and cannot replay an earlier stored capture.

iOS permission denial, TLS failure, or a native action abort before a usable
HTTP response may stop the shortcut before its alert or **Show Web View** runs. The browser
page cannot catch those native errors. Test those states on a physical iPhone;
do not promise a custom message for every OS failure. A Shortcuts completion
checkmark alone is never confirmation that Reading committed an article; the
absence of an alert is.

## Rollout and verification

Publish the public fallback page before distributing a template that uses it.
Before installing the shortcut, update the Crate server and connect Reading in the browser the shortcut opens.
Sign the public template locally with
`npm run build:reading-shortcut -- --pairing`, prepare its release using the
existing release workflow, and let Pages serve the signed published asset.
Retain the versioned download path used by installed servers.

The current PWA opens `/shortcuts/v1/`, an install page generated by the Pages
release downloader. Before the first signed release is published, it explains
that the shortcut is unavailable and directs users to **Reading → Save a link**.
Once published, Pages verifies its metadata, signature framing and checksum before
showing the download. Incomplete releases, download errors and verification failures
still stop deployment. The draft release gate remains strict.

To try native changes before a release, run `npm run dev` on macOS and update
the development Worker from Obsidian. The development build signs the working
tree's shortcut once per source change and the Worker offers it at
`/shortcuts/development/`, outside the PWA scope so iOS opens a closable sheet.
In that Worker's PWA, **Download Save to Crate** opens the page; select
**Download shortcut**, then open the file from **Files → Downloads** if Shortcuts
does not open. Release Workers do not embed it and return 404 there. Without
macOS or when signing fails, the build continues and the PWA links to the
published download.

Run the native source tests, real-server shortcut tests, Chromium/WebKit tests,
and the relevant protocol, handoff, and rate-limit suites. The browser suite
covers diagnostic redaction/copy, malformed replies, expired saves, a reused
page, a lost committed response, exact retry, reload, and the static fallback.
Complete the physical installation, pairing, web-sheet save, and failure checks
in [Reading testing](read-it-later-testing.md) before publishing. Building and
signing locally do not publish a shortcut or update a user's Worker.
