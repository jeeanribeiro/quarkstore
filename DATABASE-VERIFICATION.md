# QuarkStore database verification

December 14, 2026 · Windows, iPhone and Android · `1.0.0-alpha.3`

**Release decision.** Keep both packages in evaluation. Compare against the exact dependency version and workload an application actually ships. Do not change a production database schema to run a comparison. A code rollback cannot undo a destructive schema change.

## Archives

| Package | Public API target | Original minified | Preview minified | Original gzip | Preview gzip |
| --- | --- | ---: | ---: | ---: | ---: |
| [@quarkstore/idb](packages/idb/README.md) | idb 8.0.4 | 3,480 B | 3,006 B | 1,413 B | 1,347 B |
| [@quarkstore/dexie](packages/dexie/README.md) | Dexie 4.4.7 | 100,489 B | 88,194 B | 32,818 B | 31,448 B |

These figures measure the named export surface with esbuild targeting ES2020, minification and gzip level 9. Application sizes below include the JavaScript that the application imports. The two packages ship ESM, CommonJS, TypeScript declarations and no runtime dependencies. [Installation guide](site/packages.md) · [Reproduction commands](bench/advanced/README.md)

- `quarkstore-idb-1.0.0-alpha.3.tgz` has SHA-256 `efeeb564f0e0d39bd10093daeae8a1ac3050f06f44a8ffc6d98f7b130c57009f`.
- `quarkstore-dexie-1.0.0-alpha.3.tgz` has SHA-256 `f57a52167ce9c0f44adf23f2d3b1a93cefb92aca6f65a49731b7bb7ef97e58e5`.

Relative to alpha.2, idb stayed at 1,347 gzip bytes, and Dexie grew by 102 gzip bytes. Installation archives contain multiple entry points and declarations. They grew from 16,530 to 16,543 bytes for idb and from 155,446 to 155,960 bytes for Dexie.

## Changes and compatibility

- [QuarkStore idb](packages/idb/README.md) implements the public idb API with the original ISC-licensed declarations. The listener helper registers and removes handlers directly and preserves user-supplied event handlers when wrapping a request more than once. One-shot writes can commit early and still await completion. Caller-owned transactions retain their original lifetime. Cursor iteration explicitly assigns the next request result before yielding again.
- [QuarkStore Dexie](packages/dexie/README.md) is an Apache-2.0 fork built from the pinned upstream 4.4.7 TypeScript source map. Simple primary-key `anyOf(...).toArray()` queries can confirm an exact dense range using a bounded key probe before reading values. Sparse reads use point requests on Chromium or seek directly to the next desired primary key on other engines. They never fetch a whole range of unrelated values. Middleware, read hooks, live observations, filters and write transactions keep their regular paths. The minifier reserves Vue compiler macros, including `$`, after a linked workspace build exposed a collision.
- An unfiltered primary-key update with a numeric or string key can determine existence and fetch an inline row in a single immutable read. Dexie still applies the modification, hooks, error aggregation and transaction completion. The browser regression test records two fewer `getAllKeys` calls across an existing and a missing row. It compares the full outcome against Dexie on unique conflicts, changing a primary key, filtering, hooks, missing records and rollback. Middleware and explicit write transactions retain the original path. Keeping the optimization flag on the options object also frees the table name `_qsPlain`.
- A [deterministic test](bench/evidence/2026-12-14/database-live-race.json) starts an asynchronous live query, unsubscribes while its first value is pending, publishes a second value from a new subscription, then releases the older result. With Dexie 4.4.7 the observer saw 2, but `getValue()` returned 1. The preview returned 2 in each engine. The preview changes the cache only after rejecting superseded runs and checking for overlapping changes. This divergence fixes a stale read. It does not establish what caused earlier timing failures in the upstream live-query matrix.

## Upstream tests

The [idb 8.0.4 test modules](https://github.com/jakearchibald/idb/tree/v8.0.4/test) and [Dexie 4.4.7 test entry](https://github.com/dexie/Dexie.js/blob/v4.4.7/test/tests-all.js) ran with their original assertions and internal waits. The harness adapts module resolution, compilation, globals and the browser runner. See the protocol for details. Both reference and preview passed the type checks.

| Test suite | Chromium | Firefox | WebKit on Windows |
| --- | ---: | ---: | ---: |
| [idb 8.0.4 · original](bench/evidence/2026-12-14/idb-reference.json) | 93/93 | 93/93 | 93/93 |
| [idb 8.0.4 · QuarkStore](bench/evidence/2026-12-14/idb-candidate.json) | 93/93 | 93/93 | 93/93 |
| [Dexie 4.4.7 · original](bench/evidence/2026-12-14/dexie-reference.json) | 317/317 | 316/317 | 317/317 |
| [Dexie 4.4.7 · QuarkStore](bench/evidence/2026-12-14/dexie-candidate.json) | 317/317 | 317/317 | 317/317 |
| [React hooks · original](bench/evidence/2026-12-14/dexie-react-hooks.json) | 4/4 | 4/4 | 4/4 |
| [React hooks · QuarkStore](bench/evidence/2026-12-14/dexie-react-hooks.json) | 4/4 | 4/4 | 4/4 |
| [Export and import on the main thread, ephemeral · original](bench/evidence/2026-12-14/dexie-reference-export-import.json) | 8/8 | 8/8 | 6/8 |
| [Export and import on the main thread, ephemeral · QuarkStore](bench/evidence/2026-12-14/dexie-candidate-export-import.json) | 8/8 | 8/8 | 6/8 |
| [Export and import in a worker, on disk · original](bench/evidence/2026-12-14/dexie-reference-export-import-profile-worker.json) | 8/8 | 8/8 | 8/8 |
| [Export and import in a worker, on disk · QuarkStore](bench/evidence/2026-12-14/dexie-candidate-export-import-profile-worker.json) | 8/8 | 8/8 | 8/8 |

**Separate Linux result.** The [initial GitHub Actions job](https://github.com/jeeanribeiro/quarkstore/actions/runs/49385728158/job/151996132726) on `b8b35ad` passed 317/317 Dexie preview cases in Chromium and WebKit and 316/317 in Firefox. With three connections open, the [upstream test](https://github.com/dexie/Dexie.js/blob/v4.4.7/test/tests-max-connections.js) opened a fourth and expected the tracked count to remain three. The assertion failed. The initial log did not include the actual count. A fresh Firefox run on Windows passed 317/317 for both the original and the preview. That result does not establish a cause for the Linux failure. The phone fixture tests a different set of behaviors. Treat the connection limit as an open question for stable releases. Reproduce with `npm run test:databases -- dexie firefox --both`. Keep the full suite, its order and all original assertions intact.

**Local test correction.** A [subsequent Linux job](https://github.com/jeeanribeiro/quarkstore/actions/runs/49386850915/job/152000124024) stopped at 104 of 105 project tests before reaching the upstream suite. Its Firefox failure combined four comparisons into a single boolean, so the log cannot identify the precise difference. The test required identical row order even for a [multi-index `or()` query](https://dexie.org/docs/Collection/Collection.or%28%29), whose order is unspecified. The revised test compares the fields of all 22 expected union rows after sorting by primary key. It preserves duplicates for detection and checks the original order for every ordered query. No package code or upstream assertion changed.

Rows show counts of passing tests. Core, add-on and diagnostic runs are reported separately. React's deliberate invalid-key case exercises an error boundary. The [React test app](https://github.com/dexie/Dexie.js/tree/v4.4.7/libs/dexie-react-hooks/test) uses React 19.2.4 and dexie-react-hooks 4.4.0. The [export and import tests](https://github.com/dexie/Dexie.js/tree/v4.4.7/addons/dexie-export-import/test) use dexie-export-import 4.4.2.

The first full run overlapped with other browser jobs. Stock Dexie failed the live-query matrix in Firefox under load. The [Firefox rerun](bench/evidence/2026-12-14/dexie-reference-firefox.json) passed 317 of 317. The preview passed the full suite on its first run. Each provider also passed the same matrix in three fresh WebKit browsers and six additional browsers run in pairs. Both the 200 ms internal wait and the upstream assertions are unchanged. Scheduling delays can still affect these results.

In a non-persistent WebKit context, each provider failed the blob write in the export-format case and exceeded the 90-second runner deadline for the Unicode case. A separate [native IndexedDB probe](bench/evidence/2026-12-14/native-blob.json) also failed that blob write. With a [temporary on-disk profile](bench/evidence/2026-12-14/native-blob-webkit-profile.json) native storage handled the blob and [both](bench/evidence/2026-12-14/dexie-reference-webkit-export-import-profile.json) [implementations](bench/evidence/2026-12-14/dexie-candidate-webkit-export-import-profile.json) passed 7/8. The Unicode case reads a large archive in 1 KB chunks. The [extended reference](bench/evidence/2026-12-14/dexie-reference-webkit-export-import-profile-complete.json) completed the Unicode case in 918.662 seconds. The [extended preview](bench/evidence/2026-12-14/dexie-candidate-webkit-export-import-profile-complete.json) finished in 920.791 seconds. Each passed all eight with a 30-minute watchdog. This diagnostic used two independent disk profiles concurrently. Both still fail the 90-second target.

The same upstream entry ran in dedicated workers against the same extension with its built-in synchronous file reader. All three engines passed within the original watchdog in the reported worker runs. On Windows WebKit, the preview completed the Unicode case in 57.494 seconds. A previous [concurrent preview run](bench/evidence/2026-12-14/dexie-candidate-export-import-profile-worker-loaded.json) timed out on Unicode and failed three later cases. QUnit can continue after a timeout with older asynchronous work still running. The repeat passed with fewer other browser jobs active. The worker results do not establish a latency bound or a controlled speedup over stock.

A [separate recovery test](bench/evidence/2026-12-14/database-restore.json) used the default chunk size on the main thread with on-disk profiles. Stock and preview exported and restored 20,021,118-byte archives in both directions. On all three engines the exporting provider reopened the result and verified every one of the 1,000 keys and full Unicode strings. In a second import a duplicate on the final row caused a BulkError and rolled back all earlier chunks. Use a new database, verify it, and keep the old data until recovery is confirmed.

The [seeded comparison](bench/evidence/2026-12-14/database-differential.json) produced 800 equivalent idb results, 1,000 equivalent Dexie query results and 1,000 matching update or database comparisons using fake-indexeddb. Browser timings always use real IndexedDB. The workspace coverage summary measures the key-value TypeScript code only. A clean Windows installation passed 48 unit and 105 browser tests, including the new transaction, update, middleware and site checks. All six tarballs passed the isolated consumption checks and the npm publication dry run. Each preview was rebuilt independently. The compiled site and checked-in data were checked against 113 sets of raw pairs. The first module run started while one extended I/O diagnostic was finishing. The legacy Vue run overlapped with part of a build. The initial current-version Vue run ended while a build was starting. The additional Firefox runs followed it. Run benchmarks on an idle target device before making production decisions.

## Device checks

**Latest five-package results.** Both phones passed [32/32 checks on December 15](QUALIFICATION.md#physical-device-checks), including compact imports and the batch worker.

**Earlier five-package follow-up.** Both the [iPhone](site/public/scoped/all-device-ios.json) and [Android phone](site/public/scoped/all-device-android.json) passed all 25 checks on build `1bcf3ed6c8d056f2`. This includes the earlier ten checks, 14 key-value cases and a separate connection limit regression check. The Dexie package is now alpha.4. The [follow-up report](SCOPED-FOLLOWUP.md) covers this build. The remaining data in this document identifies the earlier alpha.3 database pair.

### Earlier database checks

On December 14, 2026, the same device test build (`8c45a86d0cfb0ade`) passed on two physical phones. Both reports include SHA-256 digests of the tested `@quarkstore/idb` and `@quarkstore/dexie` modules at `1.0.0-alpha.3`. Times are UTC. The browsers supplied their version strings.

| Device | Browser | Time | Checks | Cursor keys | Evidence |
| --- | --- | --- | ---: | --- | --- |
| iPhone | Safari 16.6.2 | 20:16:22 | 10/10 | `next,old` | [iPhone JSON](site/public/scoped/database-device-ios.json) |
| Android | Chrome 158 | 20:16:27 | 10/10 | `next,old` | [Android JSON](site/public/scoped/database-device-android.json) |

Each phone ran ten checks across the two packages. The [fixture](bench/advanced/phone.js) reads indexed and binary values, cancels writes, compares cursors, tests dense and sparse queries, mounts a React hook, observes live updates and reopens data with the original libraries. The [desktop run](bench/evidence/2026-12-14/database-devices-desktop.json) also passed in Chromium, Firefox and WebKit. These checks measure behavior. They provide no mobile latency estimates or coverage of the three key-value previews.

**Abort follow-up.** The [independent probe](bench/advanced/abort-probe.js) uses a fresh database for each path. Both phones returned `000|000|000` for native IndexedDB with automatic commit (`raw`), native IndexedDB requesting explicit commit when available (`commit`), idb 8.0.4 (`idb`) and the preview (`qs`). Within each group a zero means that `get`, `getAllKeys` or a cursor, in that order, found no canceled key `t`. The three groups cover the state after abort, after the next committed write and after reopening. All three cursors on the shared store also agreed.

**Earlier evidence.** An [earlier Android run](bench/evidence/2026-12-14/database-device-android-before.json) passed. In the [earlier iPhone run](bench/evidence/2026-12-14/database-device-ios-cursor.json), a direct read found no canceled record, but the native, original and preview cursors on the same store all listed `t` after another write. The follow-up did not reproduce it. The earlier cause and persistence after reopening remain unknown. A separate intermediate diagnostic failed because of a shadowed variable in the fixture and is excluded.

See the [device workflow](bench/advanced/README.md#react-integration-and-physical-devices) to repeat the checks. Run `node bench/advanced/verify.mjs` after a build to validate the archived reports against the compiled modules.

## Application findings

- **Workbox 7.4.1.** Deleting 64 separately committed queue entries against idb 8.0.4 took 31.8 → 27.0 ms (18 of 20 pairs faster) on Chromium and 34.0 → 22.0 ms (19 of 20 pairs faster) on Firefox. The Firefox repeat was 26.0 → 17.0 ms (19 of 20 pairs faster).
- **tldraw 5.7.0.** The mounted React editor took 371.6 → 372.2 ms (8 of 12 pairs faster) from editing 120 shapes through commit. Mount time was 91.0 → 88.2 ms (7 of 12 pairs faster). The editor bundle against idb 7.1.1 was 642,428 → 642,502 B gzip. The original provider reopened the last saved drawing.
- **Firefox full snapshots.** Saving 256 drawing records versus idb 8.0.4 took 32.0 → 33.0 ms (8 of 20 pairs faster) and 31.0 → 32.0 ms (6 of 20 pairs faster). The 100-pair follow-up measured 27.0 → 26.0 ms (44 of 100 pairs faster). The median of the paired differences was 0 ms. This quantity can differ from subtracting the two p50 values.
- **LobeChat v1.22.0.** Updating 96 sparse messages among 384 against Dexie 4.4.7 took 63.8 → 37.9 ms (20 of 20 pairs faster) on Chromium and 67.5 → 37.6 ms (20 of 20 pairs faster) on repeat. Firefox measured 37.0 → 37.0 ms (6 of 20 pairs faster) then 37.0 → 35.0 ms (10 of 20 pairs faster). Against Dexie 3.2.7 it measured 28.0 → 28.0 ms (7 of 20 pairs faster) on Firefox. The integrations measured 35,111 → 33,830 B gzip against 4.4.7 and 29,745 → 33,830 B gzip against 3.2.7.
- **Vue application.** Clicking the first checkbox through the corresponding DOM update against Dexie 4.4.7 took 4.8 → 4.8 ms (7 of 20 pairs faster) on Chromium, 16.0 → 18.0 ms (8 of 20 pairs faster) on Firefox and 26.0 → 28.0 ms (6 of 20 pairs faster) on Windows WebKit. App size was 56,395 → 55,459 B gzip against 4.4.7 and 46,973 → 55,459 B gzip against the older 3.0.3. Do not attribute gains over 3.x to the fork alone.

### Longer checks

- **Firefox, 100 pairs per operation.** Deleting 64 Workbox entries fell from 27 to 18 ms with 96 faster pairs. Updating scattered LobeChat messages went from 36 to 34 ms with 61 faster pairs. Reading all messages stayed at 3 ms. Its p95 increased from 6 to 7 ms. Toggling a Vue task took 12 ms for both.
- **Windows WebKit, 100 Vue pairs.** Toggling a task took 26 → 25 ms. Sorting took 17 ms for both. The initial two-millisecond increase failed to repeat.
- **Firefox snapshots.** The second 100-pair run measured 24 → 24 ms, p95 of 36 → 40 ms and a paired median of +1 ms. QuarkStore was faster in 32 pairs, tied in 13 and slower in 55. The [control](bench/evidence/2026-12-14/idb-apps-firefox-snapshot-control.json) comparing two bundles of the original library showed 24 → 24 ms at p50, 36 → 39 ms at p95 and +0 ms for the median paired change. The [reversed initialization](bench/evidence/2026-12-14/idb-apps-firefox-snapshot-reversed.json) with QuarkStore opening and seeding first showed 24 → 23 ms at p50, 33 → 37 ms at p95 and +0 ms for the median paired change. All comparison columns still put the original first. These runs leave uncertainty about small latency differences. Treat this workload as unresolved for a no-regression requirement.

The tldraw editor and Vue sample run as mounted applications. Workbox and the historical LobeChat model use their actual storage code with synthetic data. The LobeChat results exclude the UI, network and AI processing. Workbox results exclude service worker startup and network replay. Historical module versions are within the applications' dependency ranges. The Vue legacy version is the exact version in its lockfile. The Vue runner omits one unavailable and unused build dependency from its installation copy. It keeps the original components, compiler and database code.

## Limits

These results cover the named versions and specific workflows. They do not establish universal compatibility, broader Dexie Cloud or plugin support, operating system recovery, private mode or performance on other hardware. Retest production data, backup and restore, quota exhaustion, background suspension, multi-tab upgrades and permissions with the actual devices and extensions before switching. Keep one provider per transaction. The static documentation is published separately. No npm package or downstream pull request is part of this run.

## Timing tables

Each row shows original → preview in milliseconds. Lower is better. The paired change is the preview time minus the original time. Negative values favor the preview. The last column counts faster, equal and slower preview operations. Nearest-rank p95 can be dominated by a few slow samples. The module runs use 20 pairs, with smaller inputs and 10 pairs on Windows WebKit. The editor has 12 pairs. Vue has 20 per engine. The additional Firefox snapshot, LobeChat and Vue runs each use 100 pairs. The WebKit Vue repeat also uses 100 pairs. Absolute times vary with background load. Compare within a row and inspect the raw samples.

### tldraw React editor against idb 7.1.1

[Raw pairs](site/public/scoped/tldraw-editor.json) · Application gzip 642,428 → 642,502 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | mount | 91.0 → 88.2 | 143.0 → 109.8 | -2.70 | 7 / 0 / 5 |
| chromium | edit | 371.6 → 372.2 | 385.2 → 387.5 | -0.80 | 8 / 0 / 4 |
| chromium | write | 6.7 → 7.2 | 9.1 → 8.4 | -0.80 | 7 / 0 / 5 |

### tldraw and Workbox modules against idb 8.0.4

[Raw pairs](site/public/scoped/idb-apps.json) · tldraw gzip 14,698 → 14,602 B, workbox gzip 2,429 → 2,374 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | snapshot | 48.6 → 40.7 | 77.9 → 71.7 | +0.90 | 9 / 0 / 11 |
| chromium | change | 3.7 → 4.0 | 4.6 → 20.7 | +0.10 | 8 / 1 / 11 |
| chromium | load | 3.0 → 3.0 | 4.7 → 4.2 | -0.10 | 11 / 0 / 9 |
| chromium | timestamps | 6.8 → 6.3 | 9.4 → 8.1 | -0.70 | 14 / 0 / 6 |
| chromium | queueIndex | 8.0 → 7.3 | 9.5 → 10.3 | -0.50 | 11 / 0 / 9 |
| chromium | queueDelete | 31.8 → 27.0 | 40.3 → 47.1 | -7.90 | 18 / 0 / 2 |
| firefox | snapshot | 32.0 → 33.0 | 38.0 → 41.0 | +2.00 | 8 / 1 / 11 |
| firefox | change | 5.0 → 6.0 | 6.0 → 9.0 | +0.00 | 4 / 8 / 8 |
| firefox | load | 3.0 → 4.0 | 8.0 → 7.0 | +0.00 | 5 / 7 / 8 |
| firefox | timestamps | 20.0 → 13.0 | 26.0 → 17.0 | -7.00 | 20 / 0 / 0 |
| firefox | queueIndex | 8.0 → 5.0 | 10.0 → 7.0 | -3.00 | 18 / 1 / 1 |
| firefox | queueDelete | 34.0 → 22.0 | 43.0 → 29.0 | -12.00 | 19 / 0 / 1 |
| webkit | snapshot | 288.0 → 287.0 | 345.0 → 289.0 | +0.00 | 4 / 4 / 2 |
| webkit | change | 92.0 → 92.0 | 105.0 → 93.0 | +0.00 | 2 / 3 / 5 |
| webkit | load | 60.0 → 60.0 | 60.0 → 61.0 | +0.00 | 0 / 8 / 2 |
| webkit | timestamps | 16.0 → 16.0 | 17.0 → 16.0 | -1.00 | 5 / 5 / 0 |
| webkit | queueIndex | 16.0 → 15.0 | 17.0 → 16.0 | -1.00 | 6 / 4 / 0 |
| webkit | queueDelete | 136.0 → 16.0 | 138.0 → 17.0 | -120.00 | 10 / 0 / 0 |

### tldraw and Workbox modules against idb 7.1.1

[Raw pairs](site/public/scoped/idb-apps-legacy.json) · tldraw gzip 14,557 → 14,602 B, workbox gzip 2,305 → 2,374 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | snapshot | 39.2 → 39.3 | 71.8 → 59.8 | -0.70 | 10 / 0 / 10 |
| chromium | change | 3.8 → 3.6 | 5.5 → 4.6 | -0.40 | 12 / 0 / 8 |
| chromium | load | 3.3 → 3.4 | 5.3 → 5.1 | -0.10 | 10 / 0 / 10 |
| chromium | timestamps | 8.4 → 7.1 | 10.1 → 8.1 | -1.40 | 18 / 0 / 2 |
| chromium | queueIndex | 8.6 → 8.9 | 10.4 → 9.7 | +0.20 | 7 / 1 / 12 |
| chromium | queueDelete | 32.5 → 23.9 | 46.4 → 34.8 | -7.80 | 19 / 0 / 1 |
| firefox | snapshot | 39.0 → 35.0 | 56.0 → 42.0 | -5.00 | 15 / 1 / 4 |
| firefox | change | 5.0 → 4.0 | 11.0 → 5.0 | -1.00 | 12 / 7 / 1 |
| firefox | load | 4.0 → 4.0 | 9.0 → 4.0 | +0.00 | 8 / 7 / 5 |
| firefox | timestamps | 23.0 → 15.0 | 26.0 → 17.0 | -8.00 | 20 / 0 / 0 |
| firefox | queueIndex | 9.0 → 5.0 | 12.0 → 10.0 | -4.00 | 18 / 0 / 2 |
| firefox | queueDelete | 34.0 → 22.0 | 40.0 → 28.0 | -12.00 | 19 / 0 / 1 |
| webkit | snapshot | 304.0 → 289.0 | 306.0 → 292.0 | -14.00 | 10 / 0 / 0 |
| webkit | change | 105.0 → 91.0 | 106.0 → 92.0 | -14.00 | 10 / 0 / 0 |
| webkit | load | 60.0 → 60.0 | 61.0 → 60.0 | +0.00 | 1 / 9 / 0 |
| webkit | timestamps | 16.0 → 15.0 | 17.0 → 17.0 | -1.00 | 5 / 4 / 1 |
| webkit | queueIndex | 16.0 → 16.0 | 17.0 → 16.0 | +0.00 | 3 / 7 / 0 |
| webkit | queueDelete | 135.0 → 16.0 | 137.0 → 17.0 | -119.00 | 10 / 0 / 0 |

### tldraw and Workbox repeat in Firefox against idb 8.0.4

[Raw pairs](site/public/scoped/idb-apps-firefox.json) · tldraw gzip 14,698 → 14,602 B, workbox gzip 2,429 → 2,374 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| firefox | snapshot | 31.0 → 32.0 | 39.0 → 40.0 | +1.00 | 6 / 3 / 11 |
| firefox | change | 5.0 → 5.0 | 6.0 → 6.0 | +0.00 | 5 / 8 / 7 |
| firefox | load | 3.0 → 3.0 | 4.0 → 7.0 | +0.00 | 6 / 6 / 8 |
| firefox | timestamps | 20.0 → 13.0 | 23.0 → 17.0 | -6.00 | 20 / 0 / 0 |
| firefox | queueIndex | 9.0 → 5.0 | 11.0 → 8.0 | -3.00 | 20 / 0 / 0 |
| firefox | queueDelete | 26.0 → 17.0 | 31.0 → 24.0 | -9.00 | 19 / 0 / 1 |

### tldraw snapshot diagnostic in Firefox against idb 8.0.4

[Raw pairs](site/public/scoped/idb-apps-firefox-snapshot.json) · tldraw gzip 14,698 → 14,602 B, workbox gzip 2,429 → 2,374 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| firefox | snapshot | 27.0 → 26.0 | 41.0 → 41.0 | +0.00 | 44 / 12 / 44 |

### LobeChat storage against Dexie 4.4.7

[Raw pairs](site/public/scoped/dexie-apps.json) · lobeChat gzip 35,111 → 33,830 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | batch | 26.6 → 24.7 | 30.3 → 27.9 | -1.50 | 17 / 0 / 3 |
| chromium | sparse | 63.8 → 37.9 | 86.6 → 45.3 | -28.30 | 20 / 0 / 0 |
| chromium | thread | 1.4 → 1.3 | 1.9 → 1.8 | -0.00 | 11 / 1 / 8 |
| chromium | messages | 6.6 → 6.8 | 8.7 → 8.7 | +0.00 | 9 / 2 / 9 |
| chromium | topic | 3.3 → 3.4 | 4.1 → 4.8 | -0.00 | 10 / 2 / 8 |
| firefox | batch | 53.0 → 49.0 | 58.0 → 56.0 | -5.00 | 16 / 0 / 4 |
| firefox | sparse | 37.0 → 37.0 | 41.0 → 45.0 | +0.00 | 6 / 5 / 9 |
| firefox | thread | 1.0 → 1.0 | 2.0 → 2.0 | +0.00 | 5 / 10 / 5 |
| firefox | messages | 3.0 → 4.0 | 6.0 → 7.0 | +1.00 | 3 / 4 / 13 |
| firefox | topic | 2.0 → 2.0 | 4.0 → 6.0 | +0.00 | 5 / 8 / 7 |
| webkit | batch | 412.0 → 258.0 | 441.0 → 262.0 | -154.00 | 10 / 0 / 0 |
| webkit | sparse | 199.0 → 199.0 | 202.0 → 202.0 | -1.00 | 5 / 1 / 4 |
| webkit | thread | 15.0 → 16.0 | 16.0 → 16.0 | +0.00 | 2 / 4 / 4 |
| webkit | messages | 15.0 → 15.0 | 16.0 → 16.0 | +0.00 | 3 / 3 / 4 |
| webkit | topic | 15.0 → 16.0 | 16.0 → 16.0 | +0.00 | 0 / 6 / 4 |

### LobeChat storage repeat in Chromium against Dexie 4.4.7

[Raw pairs](site/public/scoped/dexie-apps-chromium.json) · lobeChat gzip 35,111 → 33,830 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | batch | 42.9 → 40.6 | 58.5 → 45.7 | -3.10 | 18 / 0 / 2 |
| chromium | sparse | 67.5 → 37.6 | 70.8 → 48.4 | -28.30 | 20 / 0 / 0 |
| chromium | thread | 1.4 → 1.4 | 1.8 → 1.7 | +0.00 | 9 / 4 / 7 |
| chromium | messages | 7.4 → 7.8 | 11.6 → 11.8 | +0.20 | 7 / 1 / 12 |
| chromium | topic | 4.0 → 3.6 | 5.6 → 5.4 | -0.30 | 13 / 0 / 7 |

### LobeChat storage repeat in Firefox against Dexie 4.4.7

[Raw pairs](site/public/scoped/dexie-apps-firefox.json) · lobeChat gzip 35,111 → 33,830 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| firefox | batch | 46.0 → 43.0 | 58.0 → 63.0 | -3.00 | 15 / 1 / 4 |
| firefox | sparse | 37.0 → 35.0 | 55.0 → 61.0 | -1.00 | 10 / 3 / 7 |
| firefox | thread | 2.0 → 2.0 | 3.0 → 3.0 | +0.00 | 9 / 6 / 5 |
| firefox | messages | 5.0 → 5.0 | 11.0 → 13.0 | +0.00 | 9 / 3 / 8 |
| firefox | topic | 3.0 → 3.0 | 4.0 → 7.0 | +0.00 | 5 / 9 / 6 |

### LobeChat storage against Dexie 3.2.7

[Raw pairs](site/public/scoped/dexie-apps-legacy.json) · lobeChat gzip 29,745 → 33,830 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | batch | 32.0 → 33.6 | 37.2 → 36.2 | +0.40 | 9 / 0 / 11 |
| chromium | sparse | 55.1 → 32.1 | 57.0 → 35.0 | -22.60 | 20 / 0 / 0 |
| chromium | thread | 1.6 → 1.3 | 2.0 → 1.7 | -0.30 | 18 / 1 / 1 |
| chromium | messages | 7.0 → 6.7 | 8.3 → 8.0 | -0.30 | 12 / 0 / 8 |
| chromium | topic | 3.7 → 3.5 | 4.4 → 4.1 | -0.30 | 15 / 1 / 4 |
| firefox | batch | 44.0 → 47.0 | 54.0 → 54.0 | +0.00 | 8 / 3 / 9 |
| firefox | sparse | 28.0 → 28.0 | 31.0 → 34.0 | +0.00 | 7 / 3 / 10 |
| firefox | thread | 1.0 → 1.0 | 1.0 → 2.0 | +0.00 | 6 / 12 / 2 |
| firefox | messages | 3.0 → 3.0 | 7.0 → 6.0 | +0.00 | 8 / 7 / 5 |
| firefox | topic | 2.0 → 2.0 | 3.0 → 3.0 | +0.00 | 7 / 8 / 5 |
| webkit | batch | 411.0 → 257.0 | 413.0 → 258.0 | -154.00 | 10 / 0 / 0 |
| webkit | sparse | 197.0 → 197.0 | 198.0 → 198.0 | -1.00 | 6 / 4 / 0 |
| webkit | thread | 16.0 → 15.0 | 17.0 → 16.0 | -1.00 | 8 / 2 / 0 |
| webkit | messages | 16.0 → 15.0 | 17.0 → 16.0 | -1.00 | 8 / 0 / 2 |
| webkit | topic | 16.0 → 15.0 | 16.0 → 16.0 | -1.00 | 8 / 0 / 2 |

### Vue example against Dexie 4.4.7

[Raw pairs](site/public/scoped/vue-todo.json) · Application gzip 56,395 → 55,459 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | toggle | 4.8 → 4.8 | 7.6 → 8.5 | +0.10 | 7 / 0 / 13 |
| chromium | sort | 2.5 → 2.6 | 5.6 → 6.1 | +0.10 | 6 / 2 / 12 |
| firefox | toggle | 16.0 → 18.0 | 25.0 → 28.0 | +0.00 | 8 / 5 / 7 |
| firefox | sort | 4.0 → 4.0 | 8.0 → 7.0 | +0.00 | 9 / 3 / 8 |
| webkit | toggle | 26.0 → 28.0 | 35.0 → 34.0 | +2.00 | 6 / 1 / 13 |
| webkit | sort | 17.0 → 17.0 | 19.0 → 18.0 | +0.00 | 6 / 10 / 4 |

### Vue example against Dexie 3.0.3

[Raw pairs](site/public/scoped/vue-todo-legacy.json) · Application gzip 46,973 → 55,459 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| chromium | toggle | 7.8 → 7.6 | 10.4 → 10.3 | -0.20 | 11 / 0 / 9 |
| chromium | sort | 8.3 → 5.1 | 14.5 → 5.9 | -3.40 | 19 / 0 / 1 |
| firefox | toggle | 17.0 → 18.0 | 25.0 → 30.0 | +2.00 | 6 / 2 / 12 |
| firefox | sort | 10.0 → 4.0 | 14.0 → 8.0 | -6.00 | 20 / 0 / 0 |
| webkit | toggle | 31.0 → 27.0 | 34.0 → 30.0 | -3.00 | 12 / 1 / 7 |
| webkit | sort | 1740.0 → 17.0 | 1745.0 → 17.0 | -1724.00 | 20 / 0 / 0 |

### LobeChat Firefox diagnostic against Dexie 4.4.7

[Raw pairs](site/public/scoped/dexie-apps-firefox-repeat.json) · lobeChat gzip 35,111 → 33,830 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| firefox | batch | 31.0 → 30.0 | 53.0 → 50.0 | -2.00 | 69 / 11 / 20 |
| firefox | sparse | 36.0 → 34.0 | 51.0 → 52.0 | -1.00 | 61 / 12 / 27 |
| firefox | thread | 1.0 → 1.0 | 2.0 → 2.0 | +0.00 | 29 / 49 / 22 |
| firefox | messages | 3.0 → 3.0 | 6.0 → 7.0 | +0.00 | 38 / 30 / 32 |
| firefox | topic | 3.0 → 3.0 | 7.0 → 5.0 | +0.00 | 36 / 30 / 34 |

### Vue Firefox diagnostic against Dexie 4.4.7

[Raw pairs](site/public/scoped/vue-todo-firefox-repeat.json) · Application gzip 56,395 → 55,459 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| firefox | toggle | 12.0 → 12.0 | 51.0 → 32.0 | -1.00 | 50 / 15 / 35 |
| firefox | sort | 5.0 → 4.0 | 11.0 → 12.0 | +0.00 | 35 / 27 / 38 |

### tldraw and Workbox Firefox diagnostic against idb 8.0.4

[Raw pairs](site/public/scoped/idb-apps-firefox-repeat.json) · tldraw gzip 14,698 → 14,602 B, workbox gzip 2,429 → 2,374 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| firefox | snapshot | 24.0 → 24.0 | 36.0 → 40.0 | +1.00 | 32 / 13 / 55 |
| firefox | change | 3.0 → 3.0 | 4.0 → 4.0 | +0.00 | 16 / 61 / 23 |
| firefox | load | 2.0 → 2.0 | 6.0 → 6.0 | +0.00 | 25 / 55 / 20 |
| firefox | timestamps | 17.0 → 11.0 | 28.0 → 17.0 | -5.00 | 93 / 1 / 6 |
| firefox | queueIndex | 7.0 → 5.0 | 15.0 → 9.0 | -2.00 | 86 / 7 / 7 |
| firefox | queueDelete | 27.0 → 18.0 | 71.0 → 25.0 | -9.00 | 96 / 0 / 4 |

### Vue Windows WebKit diagnostic against Dexie 4.4.7

[Raw pairs](site/public/scoped/vue-todo-webkit-repeat.json) · Application gzip 56,395 → 55,459 B

| Engine | Operation | p50 | p95 | Paired p50 change | Faster / tied / slower |
| --- | --- | ---: | ---: | ---: | ---: |
| webkit | toggle | 26.0 → 25.0 | 33.0 → 34.0 | +0.00 | 49 / 8 / 43 |
| webkit | sort | 17.0 → 17.0 | 18.0 → 18.0 | +0.00 | 26 / 51 / 23 |
