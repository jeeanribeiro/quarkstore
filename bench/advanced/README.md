# Reproducing the database previews

Use Node 22.12+, npm, Git, tar and a recent Playwright installation. Run these from the QuarkStore root. Fixtures use independent lockfiles under `bench/`. The production libraries have no runtime dependencies and make no network requests.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
node bench/advanced/verify.mjs
npm ci --prefix bench/advanced --workspaces=false --ignore-scripts
npm ci --prefix bench/editor --workspaces=false --ignore-scripts
npm run test:databases -- --both
node bench/advanced/differential.mjs
npm run test:databases -- dexie webkit --both --matrix
npm run test:databases -- dexie webkit --both --matrix --paired
npm run test:hooks
npm run test:database-devices
node --test bench/advanced/device-server.test.mjs
npm run test:databases -- dexie --both --export-import
node bench/advanced/native-blob.mjs
node bench/advanced/native-blob.mjs webkit --profile
npm run test:databases -- dexie webkit --both --export-import --profile
npm run test:databases -- dexie webkit --both --export-import --profile --complete-io
npm run test:databases -- dexie --both --export-import --profile --worker
node bench/advanced/restore.mjs
npm run bench:databases
npm run bench:databases -- --legacy
npm run bench:databases -- dexie chromium
npm run bench:databases -- dexie firefox
npm run bench:databases -- idb firefox
npm run bench:databases -- idb firefox --snapshot
npm run bench:databases -- idb firefox --snapshot --control
npm run bench:databases -- idb firefox --snapshot --reversed
npm run bench:databases -- dexie firefox --repeat
npm run bench:databases -- idb firefox --repeat
npm run bench:editor
npm run bench:vue
npm run bench:vue -- --legacy
npm run bench:vue -- firefox --repeat
npm run bench:vue -- webkit --repeat
```

The verification command recomputes the checked-in p50, p95 and pair wins and compares the recorded candidate hashes to the current ESM builds. A new runtime build requires new benchmark evidence. After a change to a package that it covers, run `npm run test:phones`, copy `artifacts/all-devices-desktop.json` to a dated folder in `bench/evidence/` and name that file in `verify.mjs`. The first two database runners accept positional `idb`, `dexie`, `chromium`, `firefox` and `webkit` arguments. The editor runs in Chromium. For development, add `--quick` to benchmark scripts to collect two pairs. Results go to `artifacts/`. Use the [reviewed data](../../site/public/scoped/) separately. Run measurement jobs sequentially with as little background activity as possible. The recorded laptop is a shared machine with variable load.

Run `node bench/advanced/verify.mjs --fresh` after all application benchmarks to recompute the 113 comparisons in `artifacts/` against the current compiled modules. The default check preserves the two physical device reports and the published application results for alpha.3, using their recorded build digests.

Run `npm run test:phones` for the expanded suite in desktop browsers. Pass `-- 192.168.1.10` with your own private address for the local QR server. The three key-value packages account for 14 checks, the connection cap for one, and the original database suite for ten. Results are kept under `artifacts/all-device-*.json`, separate from earlier phone runs. Use `npm run test:phones -- --reports` to verify both devices for the current build.

## Compatibility harness

The script checks out [idb v8.0.4](https://github.com/jakearchibald/idb/tree/v8.0.4/test) and [Dexie v4.4.7](https://github.com/dexie/Dexie.js/blob/v4.4.7/test/tests-all.js) under `.cache/advanced/`, checks the commit and requires clean source and test directories. Upstream files stay out of the distributed archives. The default runs the candidate. `--reference` runs the corresponding original. `--both` runs each original followed by the preview.

- The idb runner loads the three Mocha test modules in upstream order, with test imports resolved to the selected build. It compiles the upstream TypeScript assertions against each set of declarations.
- The Dexie runner takes the original `tests-all.js` entry, QUnit 1.23.1, original Karma environment, worker and RxJS. It transpiles the test modules to ES5 following the project test configuration. One file references the browser's global `module`, which would be shadowed by CommonJS. The harness binds that name to the QUnit import. Internal RangeSet imports point to the public implementation under test. Worker imports use the selected standalone build. The upstream typing entry and its imports compile against that provider's declarations.
- The harness requires 93 idb and 317 Dexie passing tests per engine with no failures or skips. It keeps upstream assertions and their internal deadlines. The generic harness timeout only guards against an abandoned browser. The suite excludes separately distributed extensions and the upstream optional performance script excluded by its own test entry.
- Project browser tests also cover original-to-candidate-to-original schema upgrades, transaction aborts, request identity, unique constraints, partial bulk failure, read hooks, filters, key order and reactive updates. The workspace Vitest coverage configuration counts the TypeScript key-value sources only. It does not measure the JavaScript database implementations.

The deterministic differential script compares 800 idb results, 1,000 Dexie query results and 1,000 Dexie update comparisons using fake-indexeddb and seed 604193. It exercises mixed key types, missing keys, duplicates, mutations, ordered scans, sorting, filtering and pagination. The update loop compares each operation and the full contents of two independent databases after each operation. It includes nested paths, filters, missing keys and duplicate unique indexes. No timing claims use this simulator.

The optional Dexie-only `--matrix` flag isolates the original `live-query / Full use case matrix` test in three fresh browsers per provider. It saves separate files suffixed `-matrix`. The matrix contains an internal 200 ms wait. The diagnostic preserves that wait and never contributes to full suite totals. The optional `--paired` mode starts two separate browsers at the same time in each round, for six cases per provider. It uses separate reports ending in `-matrix-paired`. Concurrent workload scheduling varies across runs.

### React integration and physical devices

The [archived phone reports](../../DATABASE-VERIFICATION.md#device-checks) cover iPhone Safari and Android Chrome. Run `node bench/advanced/verify.mjs` after building the previews to validate those snapshots. Local QR runs only write to `artifacts/`. Review new results before replacing published snapshots.

`test:hooks` runs the [official dexie-react-hooks tests](https://github.com/dexie/Dexie.js/tree/v4.4.7/libs/dexie-react-hooks/test) using the checked-out TypeScript source with React 19.2.4 from the editor fixture and QUnit 2.10.0. The invalid-key case deliberately exercises a React error boundary. Its expected console error does not count as a failed assertion. The application tests are separate from the core suite.

The device workflow uses the same React hook implementation and the preview Dexie instance. `npm run test:database-devices` checks the fixture in desktop Playwright browsers. To repeat on physical phones, run `npm run test:database-devices -- 192.168.1.10` with the computer's actual private IPv4 address. On a trusted Wi-Fi network, open the printed link on both phones or scan the locally generated `artifacts/database-qr.png`. Use the same Wi-Fi network and normal tabs for the first pass. Each invocation generates a temporary address and QR. The URL grants access to a synthetic test page and its result endpoint. Do not share the image outside the test network. The server checks the test bundle identifier so a stale open page cannot submit results for another build. The loopback-only `device-server.test.mjs` checks the server, PNG, rejected stale request and desktop submission. Its local QR is for the automated check only. The server has a random path and shuts down after two successful device reports or 30 minutes. The page creates uniquely named temporary databases, reads stock data, checks binary data, indexes, transactions, cursors, dense and sparse queries, a React component, live notifications and rollback. It attempts cleanup in a finally block and sends check names or an error, sample cursor keys, the latest completed step and browser metadata. Reports use `artifacts/database-device-android.json` and `artifacts/database-device-ios.json`. Results are browser-reported. Desktop runs are always kept separate. Run `npm run test:database-devices -- --reports` to validate the latest iPhone or iPad and Android results together. It exits unsuccessfully for missing reports, a stale build, an incomplete control or a more recent failure. A passing device check covers only this fixture.

### Official export and import extension

The optional `--export-import` flag runs the eight [dexie-export-import tests](https://github.com/dexie/Dexie.js/tree/v4.4.7/addons/dexie-export-import/test) with the verified npm release 4.4.2. Both the package import and the internal `importInto` import resolve to the same release. This suite has its own report and can return a failure status on Windows WebKit. The harness uses a 90-second per-test watchdog. The Unicode test reads a large archive in 1 KB chunks. The separate `native-blob.mjs` control checks whether IndexedDB itself supports a representative blob round trip without any provider or extension.

The default Playwright test uses an isolated non-persistent context. `--profile` creates a temporary on-disk data directory for the WebKit diagnostics. Both runs use the same 90-second runner watchdog. `--extended-io` is a separate completion diagnostic for this add-on only, with a ten-minute runner watchdog. It writes a separate `-extended` report. It changes neither fixture code nor assertions. The `--complete-io` option uses a 30-minute limit instead and writes a `-complete` file. Do not count an extended completion as a pass under the original deadline.

The separate `--worker` test loads the same upstream test entry and add-on inside a real dedicated worker with QUnit's non-DOM runner. It keeps the 90-second per-test timeout and uses a fresh on-disk profile with `--profile`. The extension uses its native synchronous reader where available. This tests worker support and does not change the main thread results. A timeout in QUnit 1.x can leave asynchronous work running during later tests. Keep the entire failed run and repeat in isolation before interpreting later assertions.

`restore.mjs` checks both directions of a backup exchange. Each provider exports 1,000 rows of multibyte text, the other imports the archive into a fresh database using the extension's default chunk size, then the sender reopens it. The test compares every key and string and injects a duplicate key in the last row of a second import. It rejects partial writes. These are correctness checks with one diagnostic duration per direction. They are outside the performance comparisons.

## Application modules

Use `--legacy` to compare versions within the applications' declared dependency ranges, idb 7.1.1 and Dexie 3.2.7. The default compares idb 8.0.4 and Dexie 4.4.7. The fixture code is identical on both sides of a pair. Both versions share the origin and object stores. Each output records provider and input hashes, gzip sizes, browser, CPU, paired values and summary statistics. Gzip level 9 applies to the selected minified JavaScript bundle.

- [tldraw 5.7.0](https://github.com/tldraw/tldraw/blob/v5.7.0/packages/editor/src/lib/utils/sync/LocalIndexedDb.ts) uses the verified npm archive's compiled LocalIndexedDb class with the original utility package. The tests save 256 synthetic drawing records, change 32 shapes and reload a document with schema and session state. Save verification opens the result through the other provider.
- [Workbox 7.4.1](https://github.com/GoogleChrome/workbox/tree/v7.4.1/packages) uses its timestamp model and background sync queue classes locally. It retrieves 64 timestamps, performs 32 indexed reads of an eight-record queue and deletes 64 individually committed entries. A second provider populates the deleted queue before the measured operation. Verification checks that the other queue survived. There is no network replay or real service worker lifecycle measurement.
- [LobeChat v1.22.0](https://github.com/lobehub/lobe-chat/blob/acfbbf25623cab2f834bb567c2c70ba5b5acb4b1/src/database/client/models/message.ts) uses its historical local Dexie model. The runner verifies four source digests and compiles the message methods, base model, version 9 schema and offline sync behavior. A new database starts directly at version 9. No migrations, validation on creation, remote services, model inference or collaborative sync run in this measurement. The benchmark updates 96 adjacent messages and every fourth message among 384 records. It checks every message through the other provider. It also retrieves a thread, the complete list and a topic. The fixture covers the historical storage layer. Today's LobeChat UI is outside its scope.

The standard profile uses three warm-up pairs followed by 20 measured pairs. Windows WebKit uses two warm-ups and ten pairs with 16 shapes, four changes, eight timestamp and queue operations, 48 messages, 16 adjacent updates and 12 spaced updates. Compare providers within a profile. Never compare absolute times across different workloads.

The additional Firefox snapshot diagnostic runs the same tldraw storage operation for 100 measured pairs after five warm-ups. It checks the complete drawing through the other provider after each save. Its data is kept separate from the shorter runs. The optional `--control` diagnostic times two independent bundles of idb 8.0.4. The separate `--reversed` diagnostic initializes and seeds the preview first, and still records the original in column zero. Both use 100 pairs and retain the same cross-check. Neither replaces a regular result. The median of per-pair differences and the difference between two medians can differ. The Firefox `--repeat` runs for the Vue app, tldraw, Workbox and LobeChat use the same 100 pairs and five warm-ups per operation. Vue also has a 100-pair WebKit repeat. They write separate files. A paired change is the preview duration minus the original duration. The displayed median uses nearest rank. A negative value favors the preview. Record ties as their own group because Firefox often reports durations in whole milliseconds.

## React editor

`npm run bench:editor` builds the same locally mounted tldraw 5.7.0 React editor twice with different idb aliases, checking each resolved module. Playwright blocks remote resources. The application runs locally with its own persistence scheduler. After initial seeding, each navigation reopens 120 shapes and verifies every coordinate. Mount time runs from React initialization through the editor callback. After settling, the editor updates 120 shapes. A passive observation of the records store measures the time from the edit through transaction completion and from the first observed shape write through completion. The last visit reopens a candidate write with the original library. The two warm-up pairs precede 12 measured pairs. CDN assets, network load, production-host behavior, pointer handling and general rendering speed are outside the measurement.

## Vue todo application

The [upstream Vue example](https://github.com/dexie/Dexie.js/tree/v4.4.7/samples/vue) runs from the same tagged Dexie checkout. The runner copies its unmodified components, Vite configuration, entry and database code. Its lockfile retains Vue 3.2.39, Vite 3.1.3 and the actual compiler plugin @vitejs/plugin-vue 3.1.0. The unused vite-plugin-vue 0.0.0 entry is unavailable at the npm registry and is omitted from the private copy. Install scripts are disabled. The built chunks must contain the selected provider. The legacy baseline is the locked Dexie 3.0.3. The other baseline uses Dexie 4.4.7.

Each fresh page loads the compiled app and 120 tasks from the same IndexedDB. The sample's initial comparator can produce different orders across browsers. Before timing, the runner requires the same initial order across providers within each engine. It clicks Oldest first when necessary. Programmatic clicks toggle the first checkbox and sort by newest. A MutationObserver times the click through the corresponding DOM change, before paint. All 120 labels, positions and completion flags are checked after each action and reload. A final candidate operation is reopened by the original. Three warm-up pairs precede 20 alternating pairs for each engine. These durations include the app, database and Vue updates. The example demonstrates an integration and cannot predict production UI performance.

## Interpretation

Pairs alternate execution order. Arrays are original then candidate. Percentiles use nearest rank. Wins count strictly shorter durations. A win count is descriptive and provides no statistical guarantee. Small browser timings can tie at clock resolution. A single slower result can affect p95 for small samples. Check the raw samples and run your own production build. Never infer mobile Safari behavior from the Windows WebKit run.

## Buffered extension and live-query diagnostics

Run the original add-on tests against the independent package entry points. The default invocation without `--buffered` continues to load the pinned upstream extension.

```sh
npm run test:databases -- dexie --export-import --profile --buffered
npm run test:databases -- dexie --export-import --profile --worker --buffered
npm run test:databases -- dexie webkit --export-import --buffered --portable
node bench/advanced/restore.mjs --buffered
npm run test:databases -- dexie firefox --both --matrix
npm run test:databases -- dexie firefox --both --matrix --paired
npm run bench:apps -- chromium --repeat
```

The portable mode explicitly registers the Blob adapter on new databases. It is a separate on-disk representation. The 90-second add-on deadline and 200 ms live-query deadline remain unchanged. For the full live-query matrix, failures list missing, extra and changed query names. The application repeat uses 100 pairs. JupyterLite exercises settingsSave and settingsList. Excalidraw exercises filesSave, filesLoad and libraryRoundTrip. Run `node bench/advanced/verify.mjs --current` after generating the desktop reports and `--fresh` after the full application matrix.

## December 15 qualification

Run `npm run build` first. Run timing commands separately on an idle machine. Each command below has a separate report under `artifacts/`.

- `npm run bench:batch` needs the historical Git object at a8901bd. Use a full clone. Add `-- --installed` for local Chrome and Edge. The four columns represent the upstream adapter, the previous implementation, direct replacement and the modified Excalidraw callbacks. Each provider appears in every position. The invalid record runs outside the timing window.
- `npm run bench:platform` checks cache isolation when Storage Buckets are available. The secondary-index experiment limits records to a known count and value size, verifies both index and primary keys in each direction and compares against a key cursor. It does not enable speculative value reads for general Dexie queries. The prefix diagnostic records 30 mutations and distinguishes observer delivery from commit timing.
- `npm run bench:variants` needs the locked Rust target and Binaryen dependency. All variants must round-trip the same inputs and reject corrupted checksums. Sizes include both the full namespace wrapper and partial imports.
- `node bench/advanced/assess.mjs artifacts/excalidraw-batch.json artifacts/downstream.json` recomputes median and p95 values plus a paired 95% bootstrap interval for the difference in medians, in milliseconds. Every operation is assessed separately across browsers using an equal-weight geometric mean of median latency ratios. A zero median makes the ratio indeterminate. A new fast path needs at least 10% lower aggregate latency and at most 5% higher median latency on any browser. Functional failures block promotion regardless of speed. Explicit batching keeps its separate visibility contract.

The alpha.5 five-package device fixture ran 30 checks and records native blob capability separately. Those reports live in `site/public/dec15/` and retain the exact distribution hashes.

After `npm run wasm:build`, run `npm run bench:responsiveness` to measure queued task delay while a codec runs, separately from storage timings. The recorded memory is Wasm linear memory. The task delay is a proxy for event-loop availability. It does not measure user interaction latency.

Run `npm run bench:databases -- idb chromium --snapshot` for 100 tldraw snapshot pairs. Repeat with `--control` (two copies of idb), `--reversed` (reverse seeding order) and `--previous` (compare the preview at a8901bd with the current preview, requires full Git history).

## Key-value alpha.6

- Run `npm run test:partials` after building. It builds all 31 non-empty selections of get, set, getMany, setMany and createStore against idb-keyval 6.3.0, the main package and the compact entry. Each window and dedicated worker imports the exact minified code weighed by the size test. The original library supplies the complementary methods in each case. The runner also checks the rollback of invalid compact and main batches. Pass `-- --installed` to include Chrome and Edge on Windows.
- Run `npm run test:upstream -- --full` to exercise the original fixtures. The compact configuration replaces just those five imports in the 34 key-value tests. The other eight come from the main entry. Treat these as configuration repeats.
- Run `npm run test:phones` for 32 desktop checks per engine. Supply a private LAN address as before for physical devices. The two new checks cover the compact entry and a dedicated worker that must preserve both old records on an index constraint failure. The server validates the script and worker hashes, then checks the reported error name. For the December 15 [32-check run](../../QUALIFICATION.md#physical-device-checks), the iPhone and Android reports share build `703205d03e4fa1df`. Run `npm run test:phones -- --reports` to inspect local submissions for the current build. The archived reports use [alpha6-ios.json](../../site/public/dec15/alpha6-ios.json) and [alpha6-android.json](../../site/public/dec15/alpha6-android.json).
- Run `npm run bench:batch -- --installed` to repeat the four-way file test on Windows. The optimized path uses the worker only when the platform hint selects it. The benchmark includes dispatch, cloning, transaction completion and the worker reply. A single first-save observation is recorded separately from warm trials. The worker is an additional asset measured separately. Where a worker cannot be loaded, check the window path independently.
- Use `npm run bench:batch -- --repeat` for the separate 100-round Chromium follow-up. It retains all providers, verifies every saved file and keeps the 40-round results intact.

Run `npm run bench:vue -- firefox --legacy --repeat` for 100 paired toggle and sort trials against the sample's pinned Dexie 3.0.3. Keep this result separate from the 4.4.7 baseline.
