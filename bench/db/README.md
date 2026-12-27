# QuarkStore DB qualification

Use Node 22.15 or newer. Install workspace dependencies with `npm ci`. Install the Playwright browsers and the Chrome and Edge channels you plan to run. Build storage packages with `npm run build`. Install the Rust wasm32-unknown-unknown target before `npm run wasm:build`.

## Desktop

- `npm run bench:db -- chromium` runs the page workload. Set SIZES and PAIRS for smaller comparisons. Default sizes are 100, 1000, 10000, 100000 and 1000000. A large run can take hours on some engines. The harness isolates each run in a temporary persistent browser profile. It writes completed volumes as it goes.
- Set WORKER=1, SKIP_EXTRAS=1 and SIZES=1000 for the five-browser worker comparison. Run with PAIRS=40 and then PAIRS=100. On Windows WebKit, page callbacks can take much longer than worker callbacks. Preserve that distinction in reports.
- Set `ISOLATED=1` for a separate cross-origin isolated timing run. The harness checks the browser's isolation flag before measuring. Use a distinct OUTPUT directory. This can improve timer resolution in Firefox. Inspect the recorded floor counts before interpreting a small change.
- To control for data placement, run `npm run bench:db -- firefox` with `SHARED_READS=1`, `ISOLATED=1`, `SIZES=1000,100000,1000000`, `PAIRS=100` and `OUTPUT=artifacts/db-shared-reads`. The DB, Dexie, compatibility adapter and native reader share one populated object store. It measures sparse and consecutive keys, a primary key range, a page, a single index and a compound index. The benchmark rotates and reverses the order, discards eight warmups and checks every returned row. Keep this separate from the independent-store runs.
- `npm run bench:sync` measures real loopback traffic and SQLite on Chromium. `npm run test:sync-app` runs the Svelte example in independent profiles.
- `npm run bench:db-report` calculates 1,000 paired bootstrap resamples, latency ratios, strict win counts and percentiles. `npm run size:db -- --wasm` measures both JS bundlers and the binary.
- `npm run coverage` runs compatibility gates and a separate preview report. Both coverage gates require at least 95% branch and 95% line coverage. Run the complete local suite with `npm run verify`. A single invocation of the CLI uses the npm environment for packing.

### Sync reliability

Build the server with `npm run build:platform` after changing it. These tests bundle the current client sources, run against a temporary SQLite file on loopback and use disposable Playwright contexts. They use synthetic data and never contact a deployed service.

| Command | Default workload |
| --- | --- |
| `npm run test:sync:stress -- --rows 100000` | 100,000 row mutations per stage, first with 5, then 10, then 20 writing tabs, plus one independent receiving profile |
| `npm run test:sync:soak -- --seconds 28800` | Eight hours of alternating writes and deletes across two profiles with lost responses, replay and compaction |
| `npm run test:sync:chaos -- --rounds 10` | Ten shuffled rounds of ten fault and recovery scenarios |

Pass `--engine chromium`, `--engine firefox` or `--engine webkit` and a positive 32-bit `--seed` after the npm separator. The defaults are Chromium and 1218. A seed repeats the workload choices. Browser scheduling and automatic retry jitter still vary. For a quick check use `--rows 1000`, `--seconds 15` or `--rounds 1`. The limits are one million rows per stage, 24 hours and 100 rounds.

Each run replaces `artifacts/sync-<suite>-<engine>-<seed>.json`. Check the final status, timed sample counts, base commit and fingerprint of the browser bundle and server build before comparing runs. A mismatch, browser error or two minutes without progress fails the run. The tests compare the expected documents with IndexedDB and SQLite, check revision counts, cursors, pending edits and unresolved conflicts, and run SQLite integrity checks.

- Stress reuses up to 1,000 document keys. In each batch every tab also increments a shared counter. Its pending writes coalesce into one extra revision. Write timing includes all local commits. Replication timing covers concurrent explicit flush requests and a receiving profile's pull. Throughput includes verification. Each batch checks a rotating writer and the receiver, and the last batch checks all tabs.
- Soak targets one batch of 24 mutations per second on 256 keys. Timing includes local writes, retries and both flushes. The memory series includes Node RSS, Node heap and Chromium page heaps after forced collection when available. Compare the last third with the middle third. Memory growth is a diagnostic, with no fixed threshold.
- Chaos covers manual and automatic reconnection, response loss followed by compaction, closing a tab before it handles a receipt, SQLite close and reopen, backup restore, disjoint edits, stale conflict resolution, server quota and an injected IndexedDB quota exception during the outbox write. The server restarts cleanly. The local exception tests transaction rollback without filling a disk. Timings include fault injection, recovery and verification.

### Sync comparisons against a release

Fetch the v1.0.0 tag first. Set `OUTPUT` to a fresh directory under `artifacts/` and use `PAIRS=100` and `BASELINE_REF=v1.0.0` for both commands.

- `node bench/db/sync-writes.mjs chromium firefox webkit chrome msedge` alternates the order of two databases after eight warmup pairs. It times local put, update and 50-row bulkPut with sync attached and no network. Each series checks the committed rows and their queued values. Each browser JSON lists the two columns in measurement order by version.
- `npm run bench:sync` alternates two complete client and server versions on Chromium after two warmup pairs. Each uses its own SQLite file and two local clients. It times replication of a 50-row queue, conflict handling and a 64 KiB attachment round trip. The release measurements appear under `previous` in `sync.json`. Omit `BASELINE_REF` to measure the current build alone.

The extended GitHub Actions workflow runs both comparisons and saves the raw samples alongside the DB matrix. Compare like browsers and operating systems. Inspect p95 as well as the median.

The initial main-page runs used the early engine before compound-prefix corrections. The shared browser workload begins with SHA-256 2c643c746073. Worker runs use the corrected build with digest prefix 3096b48d9. Read each raw JSON file for the full browser version and bundle digest. Small values, quantized timers, overlapping background tasks and repeated writes can affect the outcome. Treat these as exploratory measurements.

## Comparison with an earlier release

Set `VERSIONS=1`, `ISOLATED=1`, `BASELINE_REF=v2.0.0`, `PAIRS=200` and `OUTPUT=artifacts/db-versions`. Run `npm run bench:db` with `WORKER=0` and again with `WORKER=1`, then `npm run bench:db-report` with the same output directory. Use `PAIRS=12` for a WebKit page on Windows, where every callback waits for a display frame. `BASELINE_REF` takes any Git revision from 2.0.0 on.

The DB of the working tree, the DB of that revision and Dexie run the same 16 operations on 1,000 records. The report names them `quark`, `previous` and `dexie`. Chromium reads the database that was filled last more slowly, by up to 10%. Each half of the pairs therefore fills the databases in the opposite order, on an origin of its own, and the effect cancels out. The general matrix always fills the one of Dexie first and those of its adapter and QuarkStore next.

Run it once with `BASELINE_REF=HEAD` and no change in the sources to see the noise. With the same code on both sides, the mean of 64 cases differed by 0.3% and single cases by up to 6%.

## Atomic update regression

Set `ATOMIC=1` and run `npm run bench:db -- chrome webkit`. By default the comparison reads the Git object for commit `0425ba62ca82159b7276b3120034ee32d2f13ae3`. Set `BASELINE_TS` to the path of a saved `packages/db/src/index.ts` to pin a different source. After 1.1.0 that file imports others, so save them in the same folder. The runner records the SHA-256 digest of all of them. Use the same environment variable when starting a phone comparison. It runs in a dedicated worker by default with 1,000 records and 100 measured pairs. Set `WORKER=0` to run on the page. Use `ATOMIC=updates` to restrict the comparison to single puts and the three update cases. Set `OUTPUT=artifacts/db-atomic` before both the run and `npm run bench:db-report`. Use separate output directories for the atomic and general workloads. The same OUTPUT override is available for `bench:sync` and `size:db`.

The test rotates all six orders of QuarkStore, its previous build and Dexie. Each measurement covers four independently committed writes, divided by four, or one batch of 150 replacements. The update cases change a title, repeat the same title and increment an indexed field using the last stored value. Each case verifies final values after four warmups and the timed iterations. Reports retain timings and bundle digests. Ratios below one favor QuarkStore. A 95% paired bootstrap interval spanning one is inconclusive.

The general matrix retains `update` as the repeated-title case and adds `updateChanged` on a separate key. Since 2.0.0-rc.1 QuarkStore receives the title as a patch, as Dexie does, and both skip an unchanged one. Earlier runs passed QuarkStore a callback, which always writes. The native implementation checks for an unchanged title. Old summaries cover only the original case. Use the dedicated repeated-transaction test to investigate timings near the browser clock resolution. `timerFloorPairs` counts pairs with a value at the 0.001 ms timing floor. The geometric mean of paired ratios is sensitive to these readings. Check `ratioOfMeans` and report sensitivity to excluding affected scenarios.

## Independent writes and atomic groups

Set `COMMIT_COSTS=1`, `PAIRS=100`, `WORKER=1` and `OUTPUT=artifacts/db-commit-costs`. Clear `SIZES`, `ATOMIC`, `SHARED_READS` and `REACTIVE`. Set `BASELINE_TS` to the previous DB source. Run `npm run bench:db` and then `npm run bench:db-report` with the same output directory. Set `WORKER=0` and choose another output directory for a page run.

The five-row working set has one counter and four rows that are overwritten. The comparison rotates all four providers through a balanced order. The bare IndexedDB control only writes data. The tracked control also reads and increments a persisted revision in the transaction and sends a table invalidation after commit when BroadcastChannel is available. It uses an ordinary read followed by a write. It is a diagnostic control, without the full query, subscription and sync layers. The remaining providers use the current DB and the saved DB.

Each sample measures four puts of distinct rows or four dependent increments of the same counter. The `put` and `update` cases use four independent commits. The `putFour` and `updateFour` cases use one explicit transaction for all four operations. Treat those as distinct atomicity contracts. Compare like cases across providers. Each duration is divided by four. The runner discards four warmup passes and checks the final rows, counter and revision. This panel estimates ratios of arithmetic means and uses paired bootstrap resampling, retaining zero timer ticks. Other DB panels retain their geometric-mean estimator.

## Incremental queries

Set `REACTIVE=1`, `SIZES=1000`, `PAIRS=100`, `WORKER=0` and `OUTPUT=artifacts/db-reactive`. Run `npm run bench:db` followed by `npm run bench:db-report`. When overriding `BASELINE_TS`, also set `BASELINE_LIVE_TS` to the matching snapshot of `packages/reactive/src/index.ts`. Clear the workload environment variables before running another comparison.

Ten subscribers share an ordered result limited to 50 rows. Each sample includes a committed write and any resulting reload and publication. The runner checks row identity, order and changed titles. The JSON records incremental updates, invalidations and subscriber notifications for one visible put, two visible puts in a batch and two puts outside the filter. The harness alternates the order of the two builds and discards four warmups.

## Related rows, totals and live results

Set `RELATED=1`, `ISOLATED=1` and `OUTPUT=artifacts/db-related`. Run `npm run bench:db -- chromium firefox`, then `npm run bench:db -- webkit` with `WORKER=1`, and `npm run bench:db-report` with the same output directory. The default is 40 pairs on a board of 1,000 tasks. Half of the tasks are open. Each has an owner, two labels and five comments, among 200 users, 20 labels and 5,000 comments.

The reads load the first 50 open tasks, or all 500, with one kind of related rows: the owner (`user`), the labels (`labelled`), every comment (`comments`), the two newest (`latest`) or their number (`count`). `all` combines the owner, the labels, the two newest comments and their number. `totals` counts the tasks and adds up their minutes by status.

Dexie has no joins, so each of its columns is a way to write them by hand:

| Provider | How it works |
| --- | --- |
| `dexie` | Reads the comments of all tasks with one `anyOf()` and groups them. Its live lists use the faster `dexieRow` form |
| `dexieRow` | Runs one query per task in the same transaction |
| `dexieEach` | Adds up the totals with `each()` instead of loading the table |
| `immutable` | The live queries of `dexie` with `cache: 'immutable'` |
| `dexieCards` | One live query for the list and one for each card, as components that load their own data do. Each reads what belongs to its card in one transaction. It counts keys, since a live `count()` on an index runs again after every write to its table |

`first` is the time from the subscription to the first complete list. The other live samples last from the call that writes to the result that shows the change everywhere, including the commit. The `live` operations compare one live query for the whole list and `cards` compares the same QuarkStore result with one live query per card. A list made of cards updates less at a time, but its parts can show different commits for a moment. Four live queries for each card were slower to load. With 500 cards, which makes 2,001 live queries, they also overflowed the stack of Firefox 153, because Dexie 4.4.7 calls the subscribers of a change inside each other. The oldest queries then stopped following changes.

The runner compares the results of all providers before and after each group. Each provider takes every position and follows every other one equally often, after three warmup passes and with a pause of 5 ms between samples. Lists of 500 rows use half of the pairs.

## Collections of TanStack DB

Run `node bench/db/tanstack.mjs chromium firefox`, then `node bench/db/tanstack.mjs webkit` with `WORKER=1`, and `npm run bench:db-report` with `OUTPUT=artifacts/db-tanstack`. The default is 40 pairs with 1,000, 10,000 and 100,000 rows. Set `PAIRS` and `SIZES` for a shorter run. A run that was cut off goes on after its last complete round. Build the packages first with `npm run build`.

Every provider has its own database on disk with the same tasks, and runs the same live queries on the same copy of TanStack DB. It is the copy that npm installs with the Dexie adapter, or the one of this repository without `DEXIE_ADAPTER`. The samples name its version.

| Provider | How it works |
| --- | --- |
| `quark` | `quarkStoreCollectionOptions()` on a table with the indexes `['status', 'updated']` and `['project', 'updated']` |
| `official` | `indexedDBCollectionOptions()` of TanStack DB with its default settings, which keep no index in memory |
| `indexed` | The same collection with `autoIndex: 'eager'` and `BTreeIndex` |
| `dexie` | `dexieCollectionOptions()` of `tanstack-dexie-db-collection`. This repository does not depend on it. Install it in another folder and pass its path in `DEXIE_ADAPTER` |

| Operation | What it measures |
| --- | --- |
| `open` | From nothing to the 50 newest open tasks on a fresh page. The database exists already |
| `next` | The 50 tasks after those |
| `filter`, `filterAgain` | The 50 newest tasks of one project, then those of another one |
| `update`, `insert` | From the call until the write is confirmed, with the first list open |
| `updateShown`, `insertShown` | From the call until that list shows the saved row |
| `insert1000` | 1,000 tasks that no list shows, from the call until the write is confirmed |
| `count` | The number of tasks by status, with the first list open |
| `ask` | From a write in one tab to the live query of another tab. It is half of a round trip, over three round trips after one that warms up both tabs |
| `openCount` | The number of tasks by status as the only query of a fresh page |

Each round uses three fresh pages for each provider. It also writes and deletes 1,000 rows, so a table of 1,000 rows gets a new database in every round and one of 10,000 rows after ten. The order rotates and then reverses, after one warmup round. The runner calculates the expected rows itself and stops at the first wrong result. Before the next step and before it closes a page it waits until no tab reads the table, because the Dexie adapter reads all of it again after its first load and after each write. That adapter confirms a write before this read. Until the read ends, the list shows the row as it was before the write. In Chromium, `memory` has the JavaScript heap after a forced collection, before the collection opens (`empty`) and with the first list (`open`).

A collection that holds the whole table answers later queries without IndexedDB, so the comparison includes the cases that favour it: small tables, the next page, totals and changes from another tab.

The files `results/tanstack-*.json` hold every sample, and `tanstack-summary.json` compares them. A ratio below one means that QuarkStore took less time. These runs have 16 rounds in Chromium and 8 in Firefox and in a worker of WebKit, on a Windows 11 computer that was also running other programs. The timer of WebKit has steps of 1 ms.

## Physical devices

Install the existing QR dependency with `npm ci --prefix bench/advanced --workspaces=false --ignore-scripts`. Run `npm run test:db-phones` without arguments to verify two contexts on each desktop engine. Run `npm run test:db-phones -- 192.168.1.23` with this computer's actual private Wi-Fi address for LAN testing. Use a trusted test network. The server defaults to an ephemeral port and a random session URL. It runs for one hour, or for the number of hours in `PHONE_HOURS`, and stores only synthetic test documents in an in-memory SQLite database.

### Checks without timings

Add `--checks` for a run that takes seconds instead of many minutes. It leaves out the startup trials and the timings of single operations, and needs one port only. `npm run test:db-phones -- --checks` rehearses it in the desktop browsers. Name some of them, as in `--checks firefox webkit`, to rehearse in those. `npm run test:db-phones -- 192.168.1.23 --checks` serves the phones, and the QR code opens the page directly.

Both kinds of run have 21 checks, listed in `phone-checks.js`. Ten of them are older: indexed pages, reopening, commits of a worker, a live page, migration, compression, an outbox that survives a lost network, reconnection and files. The other eleven cover version 2: queries, update callbacks, transactions, errors, lost connections, exact values in a backup, related rows and totals, live results, large results, 500 live queries and Sync rules for each row. They compare the answers with plain JavaScript over the same rows. The checks of version 2 continue after one that fails, and the server receives a report after each of them. The browser tests of related rows run the same cases.

After every check and the document of the other device, a phone also measures [related rows](#related-rows-totals-and-live-results) next to Dexie with the desktop workload. Set `PAIRS` to change the number of runs, or to 0 to leave them out. A rehearsal measures them only when `PAIRS` is set. Keep the screen on. The report says whether the page was in the background meanwhile. `results/v2-rc1-related-phones.json` holds the checks and samples of the two phones on the site, without identifiers of the devices or the session.

### Full run

Open `artifacts/db-phones.png` on the computer. Scan it from Safari on iPhone and Chrome on Android. Use a fresh browser tab on each device. The QR opens 16 top-level trials on distinct ports before continuing automatically to the full suite. The server links each completed startup run to one device report and checks the browser identifier. Keep both pages visible until both have received a peer document. A full report has all 21 checks. Reports of 1.1.0 and earlier have ten. Inspect both user agents, session provenance, results, errors and the SHA-256 manifest in `artifacts/devices-<hash>`. A second browser context can satisfy the peer check. Confirm the devices manually before classifying a run as physical. Avoid sharing the LAN link or recording the temporary token. No phone performance data is inferred from desktop results.

The phone page opens the database in parallel with fetching the session configuration. It records the total open, the remaining wait after initialization, and wall time through the first commit. Compression and sync start after storage measurements. The first run records opening the database, inserting 150 rows, their combined time and the first 50-row page separately. Protocols 3 and 4 rotate through all six orders of the current build, the saved build and raw IndexedDB. They use six fresh files per provider. Each file has one unmeasured warmup and four measured passes for 24 warm samples. After replacing the 150 rows, each pass rotates the order of six operations identically across providers, alternating forward and reverse cycles. A read no longer always follows a particular write. Each update and single-put sample averages four independent commits. A single-get sample averages four separately awaited reads. Protocol 2 used twelve warm samples in a fixed order and did not measure single gets. The page validates every returned ID and the cursor, verifies the write results, then closes and reopens the file to check persistence. The native control creates the same tables and indexes and waits for write completion. It does not perform revision updates, cross-context notifications or schema validation on reopen. The multi-get cases use string keys. The two sets of keys differ in spacing and are separate from desktop integer range reads. The comparison uses the selected source snapshot or reports its absence on shallow clones. Treat runs flagged as backgrounded separately.

Protocol 4 also runs the separate five-row commit comparison for 24 samples after the main comparison. It checks 224 increments and 281 revisions in each tracked database, including warmup and the seed. The previous source must be available for this panel. The 150-row suite and this control use different workloads and are reported separately.

For the additional frame comparison, allow eight more temporary test ports on the same trusted Wi-Fi network. The test uses a separate storage origin for each first open, with identical stores and indexes, a randomized first engine and balanced ABBA ordering. Both engines use the same probe bundle. Timings separate the native call, time to the upgrade event, synchronous schema setup, transaction completion, success dispatch, wrapper time and reopening. Origin creation does not reproduce a browser process restart, cold OS caches or the same device conditions as an earlier visit. Four pairs are diagnostic. Keep this four-pair comparison separate from the eight top-level pairs. A frame has 30 seconds to reply, including page navigation. The storage timer measures only the opening phases. A blocked iframe or port is reported separately from the functional checks. Use `artifacts/db-cold.png` to run just this diagnostic. These reports use the `diagnostic-` prefix and never count as full phone runs.

Run `node bench/db/phone-report.mjs <directory> <session>` with the two values printed after the QR URL. This checks the manifest digest and session, looks up peer IDs, and reports medians for individual startup phases and win counts. Operation tables use arithmetic means for both the displayed latencies and percentages. The paired median is the median difference in milliseconds between providers in the same pass. The eight top-level pairs include the very first navigation. Compare the result with the separately reported sensitivity to removing that pair. Record the starting provider in every report. Different builds or starting orders cannot be pooled as one experiment. Legacy reports compare operations only with the saved build, except for the separate first-open controls. An exit code of 2 indicates complete paired functional evidence with incomplete foreground timings. Keep the URL private. One complete report alone is insufficient to verify an Android and iPhone pair.

### Top-level first-open control

Set `TRACKED=1` before starting `phones.mjs` or `first-open.mjs` to add a third startup control. This mode runs 18 top-level pages in six triples, once per permutation of QuarkStore, raw IndexedDB and tracked IndexedDB. Each provider occupies each position twice. The tracked client uses the same schema and initializes its sender and BroadcastChannel when opening. QuarkStore defers those until use. Neither control advances the revision on open. The report includes the median and mean of setup plus open. Inspect the first triple separately, especially after restarting the browser. Do not pool different sessions or compare the first navigation alone.

With `TRACKED=1` and a previous source, phone protocol 5 also measures independent commits on one shared 150-row database. Each provider owns two connections. An untimed write after each provider change lets each implementation observe the new revision before the timed operations. Each block measures four commits, with four warmup and 40 measured passes. The report checks all 160 individual durations for each provider and workload against their pass averages. The p95 table uses individual commit times on the shared file and whole transaction times for groups of four. The five-row control also runs 40 passes and verifies 352 increments and revision 441 for each tracked provider. Earlier protocol 4 sessions retain their 24-pass checks. Alternate switches writers on every put. Mixed alternates an increment with a put. The eight handles must agree on the final value, 1,056 increments and revision 2,641. The raw control waits for transaction completion and skips the revision and notification. The tracked control updates the revision atomically and posts one table invalidation after commit. This tests the write guarantees used here. It excludes full schema validation on reopen, sync hooks and reactive subscribers.

Set `STARTUP_ROUNDS=2` together with `TRACKED=1` for 36 fresh origins. The second pass reverses the order of the six triples. To balance the initial browser startup cost across providers, run three fresh sessions with `FIRST=native`, `FIRST=quark` and `FIRST=tracked` in turn. Each pass must contain all six permutations. The test waits for the previous database deletion to finish outside the timing window. With a pinned baseline this selects phone protocol 6. It keeps the protocol 5 timing series and adds a separate diagnostic database after all primary measurements.

The diagnostic run traces 40 individual puts and 40 atomic updates per provider. Each trace saves the request count and cumulative millisecond timestamps at transaction entry, transaction creation, first request success, last request success, transaction completion and promise delivery. Only the disposable connection is instrumented. The trace verifies the last row, 176 increments and revision 397. Its extra event listeners affect timing. Compare the phases within that run and use the uninstrumented series for performance claims. P95 uses nearest rank. The reader also understands earlier sessions.

The main QR starts with native IndexedDB by default, followed by the balanced top-level trials. The full suite then opens its own database and also measures four pairs in frames. To repeat the top-level control in isolation, run `node bench/db/first-open.mjs` on loopback to verify Chromium, Firefox and WebKit or append the computer's private Wi-Fi address to generate a separate QR. Only one phone is needed. Close the browser before opening the QR in a visible tab. The test navigates through 16 top-level pages on separate ports. The same JavaScript and schema run in all trials. Each group of four uses native, QuarkStore, QuarkStore and native, in that order. Set `FIRST=quark` and launch a new server for the reverse run. Use separate sessions when comparing first loads after closing the browser.

The server stores timings, the user agent, visibility, session identifier and the measured bundle with its SHA-256 in `artifacts/top-open-<session>`. The server closes after an hour. A visible run requires 16 samples by default, 18 with the tracked control or 36 with two tracked rounds. Analyze sample zero separately. Navigation, network transfer and module loading are outside the open timer. Creating a storage origin does not flush OS caches or guarantee a new browser process.

## Limits

The page and worker volume matrices are partial. The sync backlog uses small JSON documents and loopback, with no network shaping. Heap counters are coarse where available. Browser automation does not measure power consumption or prove universal compatibility. The reference server is intended for single-instance testing. Recheck quotas, cold restore, user isolation and permission revocation against the target deployment.

### Reviewing a full run

Use a fresh directory for each build. Save the 100-pair page and worker runs for the five browsers at 1,000 records in `matrix`. Repeat both Firefox contexts with `ISOLATED=1` in `clock`. Use `volume` for the size sweep, `shared` for shared-store reads, `atomic` for paired writes, `control` for a separate committed-write run and `live` for reactive comparisons. Run `npm run bench:db-report` in each of these output directories by setting `OUTPUT` to its path. Run `npm run size:db -- --wasm` with `OUTPUT` set to their parent.

Run `node bench/db/score.mjs <parent>` to generate `score.md`. For a second run without concurrent benchmarks, put the corresponding reports and raw files in `independent/matrix` and `independent/clock`. The review checks workload hashes and browser versions before comparing the two panels. It reports timer sensitivity and individual slowdowns alongside the geometric mean. A positive latency change is a slowdown. The 30% overall savings and 3% per-case limits are separate checks.

### Reopening an existing schema

Set `BASELINE_TS` to the previous DB source and run `node bench/db/reopen.mjs`. The benchmark uses the same physical database across native IndexedDB, the saved build and the current build. All six orders run 17 times after 12 warmup rounds, for 102 samples per provider and schema. Each table has two indexes. The library checks all table and index descriptors. The raw IndexedDB control measures opening a handle. The test checks the store count and persisted data outside the timed region. Results default to `artifacts/db-reopen`. This test does not measure fresh-origin startup.

## First usable board

Run `node scripts/examples.mjs` and `node bench/db/board-startup.mjs` to compare the same React Kanban build with and without the early storage script and its module preloads. Both cases load the same JavaScript files. Each arm opens a fresh browser context and displays seven visible cards. The test alternates first position and discards two warmups. It records the time from navigation to the open call, its completion and the first complete board. Local HTTP, module loading and rendering all contribute. This measures the effect of overlap in the application. It is separate from the first IndexedDB call on a fresh mobile origin.

### Cross-version and application checks

Build the platform first. `npm run test:db-versions` builds the original preview from Git commit `0425ba62ca82159b7276b3120034ee32d2f13ae3` in memory and tests both creation orders on Chromium, Firefox, WebKit, Chrome and Edge. Supply browser names after `--` to run a subset. Set `DB_MODULE` to point to a local extracted package's ESM entry or use the workspace build. Use `CONTRACT_OUTPUT` to keep the JSON. For shallow checkouts, the normal browser suite also creates the original physical schema without reading Git history. The unit suite checks notification order, opt-in detail, empty batches, hook behavior and rollback. `npm run test:pack` compares the public declarations and exports against the checked-in API snapshot.

`npm run bench:db-memory` bundles the React Kanban source against two builds and measures offline use on Chromium. Select Chrome or Edge with `CHANNEL=chrome` or `CHANNEL=msedge`. The default reference is the first preview. You can pin both `BASELINE_TS` and `BASELINE_LIVE_TS` to the corresponding DB and reactive TypeScript entry files. The benchmark alternates order across 40 paired fresh contexts following two warmups. Use `PAIRS` and `OUTPUT` to adjust the run and its destination.

Each context seeds nine tasks, loses network access, imports 5,000 more records in five atomic batches and creates and moves twelve tasks through the real React UI. The first two edits warm the UI. The benchmark times submission to the committed DOM change and checks each move against an indexed read. It verifies 5,021 rows before closing the context. A DOM mutation can precede the next paint.

Renderer heap measurements use the Chrome DevTools Protocol after garbage collection for each checkpoint, outside the timed operations. The additional sample before final collection includes transient allocations. Heap deltas can be negative. They exclude native IndexedDB storage, total browser process memory, peak usage and physical device RAM. Report the raw paired results alongside medians and the number of observations.

### Mobile protocol 8

With a pinned previous build, TRACKED=1 and STARTUP_ROUNDS=2, the phone runner uses 100 measured passes for each write comparison. Shared-file tests retain 400 independent commits per operation per provider. Separate-file groups retain 100 transactions per provider. The main timing runs have no instrumentation. Use nearest-rank p95 and p99, keep the maximum and report the number over 10 ms. The two mobile builds use the same input, commit boundary and provider rotation.

A separate diagnostic database traces 200 individual puts and 200 individual increments per provider. It also traces 40 commits per provider for four dependent increments in a transaction, an increment on another connection and a put back on the first connection. All eight connections must agree on 1,696 increments and revision 2,233. Timelines include request counts and distinguish time to first success, gaps between requests, the wait for commit and notification delivery. These samples cannot identify the cause of an outlier from another run. Earlier protocols retain their own validation rules.

Keep startup separate from writes. The cold trial uses 36 navigations through fresh origins, 12 opens per implementation. Compare medians, means and maxima. Repeat the run with a different first provider before attributing an initial spike to any implementation. The cold control does not reset OS caches.

Protocol 8 also creates a fresh database on the active origin 40 times per provider, after four warmup rounds. It rotates the two builds and both native providers. File cleanup finishes before starting the next trial. The four timing columns in `paired.lifecycle` measure setup plus creation, time until the native upgrade event, reopen time and reopen including synchronous schema validation. For the native providers the fourth column adds the time to inspect both stores and the application key and index descriptors. QuarkStore already does this work during reopen. Each timing is in milliseconds. Keep this comparison separate from the fresh-origin trial and the uninstrumented write tests.
