# Sync capacity and interrupted histories

These are local regression measurements of the production SyncEngine calling the production Worker with real local D1 and R2. The host vault adapter is an in-memory filesystem seam. They establish content preservation for the scenarios below; they do not measure hosted Worker CPU, billed rows, real filesystem latency, mobile memory, provider push delivery, or a physical-device soak.

## Repeatable workload

Run `npm run benchmark:sync` for the two capacity cases. The ordinary Worker runtime suite also includes them. Each case starts with empty test bindings, places roughly 1 KiB of distinct Markdown in each of 1,000 or 10,000 files across 100 nested folders, uploads to R2, downloads to a second independent device, performs unchanged syncs, closes both engines, then makes 100 disconnected edits, deletes, creates and renames. Both engines restart from their persisted checkpoints and converge. Every final local byte sequence, checkpoint path and remote manifest hash is checked.

The benchmark explicitly clears its test database and bucket between cases: the local runtime's reset helper alone retained D1 rows after a 10,000-file run. Setup/cleanup are outside the measurements. SQL counts are prepared statements, not billed D1 rows read or written. Response sizes include API bodies and base64 encoding where applicable. Timing assertions are intentionally absent; correctness and convergence are required regardless of machine load.

## Content conservation and storage failures

`sync/engine-history.integration.test.ts` adds eight cases using three actual engines and durable local checkpoints:

- Two disconnected renames retain both destination files in either arrival order.
- A stale third-device deletion cannot consume a recreated identical-byte incarnation, including a lost upload response and restart.
- A restarted offline edit merges after the change cursor and all remote ancestor versions expire; an offline deletion preserves the intervening remote edit.
- Three seeded histories each run twelve rounds of independent edits, varied arrival order, engine restart and periodic response loss after server commit. Every round checks all three local replicas and downloaded remote bytes.

`sync/storage-boundaries.integration.test.ts` adds three authenticated Worker/D1/R2 cases: exact 25 MiB attachment round-trip with matching SHA-256; streamed 25 MiB plus one byte rejected before any R2 write while the previous incarnation remains intact; and an R2 write failure before publication preserving the previous bytes, metadata and change history.

All four capacity cases, eight history cases and three storage-boundary cases pass. This complements the existing stale-write, namespace, local-discovery failure, uncertain-commit, recovery, and binary-conflict tests; it is a bounded regression corpus, not an exhaustive proof over arbitrary concurrent edits.

## Testing notes

Choosing and running suites is covered in [testing](testing.md).

### Reminder capacity measurements

```bash
npm run benchmark:reminders
```

This repeatable local benchmark also runs as part of the Worker integration suite. Its verbose reporter emits structured measurements for 1,000 and 10,000 reminders: warm folders with one reminder per file, and cold folders with ten reminders per file. It verifies complete, unique results, cache-warming progress, and unchanged responses. It records wall time, response bytes and prepared SQL statements; it does not measure hosted CPU limits, real network latency, browser rendering or device memory.

On September 7, 2026, using Node 24.0.0 and local workerd after the cache decoding improvement:

| Scenario | Files | Reminders | Warm response range | Response bytes | Cold indexing requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| One reminder per file | 1,000 | 1,000 | 13–25 ms | 288,930 | Not measured |
| One reminder per file | 10,000 | 10,000 | 117–133 ms | 2,898,930 | Not measured |
| Ten reminders per file | 100 | 1,000 | 17–28 ms | 276,240 | 5 |
| Ten reminders per file | 1,000 | 10,000 | 80–98 ms | 2,771,940 | 50 |

Warm lists prepared three SQL statements; unchanged requests prepared one and took 2–21 ms across these cases. Cold indexing took 137 ms and 1,772 ms of local request time, respectively. The browser additionally honors a one-second delay between warming requests: the 50-request case therefore incurs about 49 seconds of deliberate waiting, plus request time. These are local samples, not latency guarantees or a production capacity certification. Since then, warming requests between the first and last read only their batch: a cold 1,000-note folder reads under 200 D1 rows per such request instead of about 2,000, and full lists prepare one more statement to check for a warming cursor.

The full list still grows with folder size. Before promising support for large folders, repeat the 1,000/10,000 cases on a disposable hosted deployment and physical devices, recording Worker CPU/errors, D1 rows read, transfer size, time to first usable screen, scroll responsiveness and memory. If large folders are a release requirement, use these measurements to set the supported limit and evaluate a paginated per-reminder index; do not infer hosted support from the local pass.

Hosted capacity tests spend the account's shared D1 quota, even in a disposable
database. Run write-heavy fixtures locally by default. Before any hosted write
test, agree on a total row-write budget and account headroom; without one, the
hosted write budget is zero. Include index updates, reminder projections,
background jobs, retries and reset/deletion writes in the estimate. Do not infer
row-write cost from the number of requests or notes. Keep the 1,000/10,000-reminder
fixtures off a daily-quota-constrained account. For disposable resource cleanup,
delete the database through the resource API instead of resetting its rows just
to prepare it for deletion; empty R2 separately without D1 mutations.

#### Browser list capacity

`npm run benchmark:pwa` measures the production PWA with a local synthetic API in Chromium and WebKit at a 390 × 844 viewport. It is also included in `test:pwa-browser`. The test checks page navigation, off-page editing, saved changes, complete reorder payloads and bounded rendered rows at 1,000 and 10,000 reminders. The fixture deliberately stresses a single Inbox; it does not claim that 10,000 reminders fit the real per-file indexing limits.

The PWA now pages active, completed and date-grouped lists in batches of 200. A native page selector reaches any range. Paging affects rendered rows only: counts, cache, edits and reorder validation retain the full data. Obsidian's plugin views keep their existing behavior.

Cards within each page remain rendered offscreen. Avoid `content-visibility: auto`
on reminder rows: fast scrolling can expose unpainted cards and replace estimated
row heights mid-scroll. Run `node tests/browser/pwa/pwa-reminder-scroll-test.mjs` for
Chromium/WebKit checks of Today and Upcoming rendering before scrolling, rapid
scroll reversals with variable-height cards, and completion scroll anchoring.
Installed iPhone momentum scrolling still requires a physical-device check.

| Local 10,000-reminder Inbox | Before paging | With paging |
| --- | ---: | ---: |
| Chromium: first usable list | 7.24 s | 0.227 s |
| WebKit: first usable list | 23.07 s | 0.282 s |
| Mounted cards | 10,000 | 200 |
| DOM elements | 160,114 | 3,372 |

These are unthrottled local samples from September 7, 2026, with service workers disabled, not physical-device or network guarantees.

The benchmark also reports main-thread time blocked in spans over 50 ms for each phase
(`…BlockedMs`, sampled by a 10 ms timer so WebKit reports it too) and a reopen from the
device cache. `CRATE_CAPACITY_COUNTS=40,1000,10000 npm run benchmark:pwa` measures other
sizes. Samples from December 2, 2026 (Chromium / WebKit, blocked ms):

| Inbox size | First list | Reopen from cache | Save | Return to list |
| --- | ---: | ---: | ---: | ---: |
| 40 | 82 / 249 | 52 / 0 | 0 / 0 | 0 / 0 |
| 1,000 | 151 / 261 | 133 / 92 | 63 / 138 | 85 / 91 |
| 10,000 | 158 / 193 | 138 / 101 | 67 / 152 | 74 / 98 |

Blocked time follows the cards drawn (40, then the 200-card page), not the folder size: the
1,000 and 10,000 rows match. Wall times for save (~1.4-1.8 s) and switching tabs (~350 or
~850 ms) are harness waits with almost no blocked time: Playwright waits for the save button
to settle before tapping, then the sheet starts closing within about 60 ms and is gone about
410 ms later, and `expect` polls at 100, 250, 500 and 1,000 ms. Encrypted folders and
physical phones are not covered. The server still returns the full folder response. Reordering now accepts up to 10,000 IDs while retaining the 1 MiB request limit, stale-order checks and idempotent receipts; a real D1/R2 regression verifies reordering inside a 1,000-reminder project without changing other rows.

### Reading capacity measurements

```bash
npm run benchmark:reading
```

The plugin case builds a synthetic Reading library in memory, with Obsidian's frontmatter cache already computed, and times startup, a favorite, a status change, two saved links and a search. It counts note reads and full folder listings. The ordinary unit suite runs it with 2,000 notes; the benchmark script sets `READING_CAPACITY_NOTES=50000`. The Worker case seeds 10,000 and 50,000 indexed notes in local workerd and D1 and lists them the way the web app does, page by page. Rows read come from D1's own billing metadata. Neither touches a deployed server.

On November 8, 2026, with 50,000 notes, using Node 26.10.0 and local workerd:

| Plugin step | Before | After cached frontmatter |
| --- | --- | --- |
| Startup | 3,186 ms, 50,000 reads, 1 listing | 381–484 ms, 0 reads, 1 listing |
| Favorite | 93 ms, 3 listings | 23–66 ms, no listing |
| Status change | 84 ms, 3 listings | 14–37 ms, no listing |
| Save a link | 117 ms, 2 listings | First 72–131 ms, then 10 ms, no listing |
| Search | 11 ms | 12–16 ms |

Reads in memory are instant, so a vault on disk, and especially on mobile, spends more on the reads that were removed. Each edit reads its note before and after writing it.

| Web app list (unencrypted) | 10,000 notes | 50,000 notes |
| --- | --- | --- |
| First page | 321 KB, 1,010 rows read | 324 KB, 1,010 rows read |
| Whole library, as the app loads it today | 11 requests, 3.2 MB, 10,100 rows read | 51 requests, 16.2 MB, 50,460 rows read |
| Unchanged library | 4 rows read | 4 rows read |

A full last page still returns a cursor, so a library of an exact number of pages costs one empty request more. These are local samples, not latency guarantees.
