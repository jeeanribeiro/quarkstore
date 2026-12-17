# Key-value benchmarks

**Looking for the stable database?** [See DB 1.0 latency and size](./db-benchmarks). This page covers key-value operations. Run the browser test on this device or explore the older RC4 measurements below.

Compare RC4 with localForage, Dexie and idb-keyval below. The [performance lab](./lab) also compares three QuarkStore releases. The [automated runs](https://github.com/jeeanribeiro/quarkstore/actions/workflows/benchmarks.yml) produce separate reports on Linux. The charts show reviewed samples, with the browser version and machine identified for each series.

Compare wall time in milliseconds. Lower is better. The default keeps independent commits. Auto groups adjacent calls atomically. Many uses one explicit batch. Compare methods with the same failure semantics before drawing conclusions.

For earlier versions of the adapters, explore the [JupyterLite and Excalidraw results](./packages#application-results) and the [tldraw, Workbox and LobeChat comparisons](./databases#application-measurements). The [iPhone and Android checks](./databases#physical-device-checks) passed 32/32 per phone. They cover correctness only.

## Run locally

<Lab :start="3"/>

## Recorded measurements

W = write, R = read. Each percentile is the nearest rank across full runs, not per record. Limited samples make p95 sensitive to outliers. A ratio above 1 favors QuarkStore auto. Timer resolution varies by engine.

<Results/>

## Reading the comparison

| Method | Calls measured | Write transaction boundary |
| --- | --- | --- |
| localForage | setItem / getItem | Per key |
| localForage + plugins | setItems / getItems | Per batch |
| idb-keyval | setMany / getMany | Per batch |
| Dexie | bulkPut / bulkGet | Per batch |
| IndexedDB | put / get | Per batch |
| QuarkStore | set / get | Per key |
| QuarkStore auto | set / get | Per adjacent group |
| QuarkStore many | setMany / getMany | Per batch |
| QuarkStore compat auto | setItem / getItem | Per adjacent group |

The RC4 archive uses 15 measured rounds after two warm-ups. The [Linux run](https://github.com/jeeanribeiro/quarkstore/actions/runs/49308974450) measured 1,000 records on all three engines. Windows uses the same workload for Chromium and Firefox, with 100 records for WebKit due to high per-request latency. That smaller workload is exploratory and cannot qualify a release. Select RC1 for historical scenarios, including sequential calls, JSON and binary data. Compare methods within the same run. Repeat on an idle device with representative data before making production decisions.

## Method

Playwright runs headless on a desktop. The JSON files include versions, OS, CPU, warm-ups, rounds and samples. No results from physical phones or Safari are inferred. Background load, disk, quota, power mode and the browser's storage implementation can change the ranking.

Each run rotates methods. Database opening, cleanup and payload generation are outside the timers. We clear each store, write all records, read all records and compare the returned contents. Text contains 512 ASCII characters. JSON contains a 64 KiB string plus a tag. Binary uses 64 KiB Uint8Arrays. The cold and warm figures are single observations of a new QuarkStore database and a second lookup. Chromium heap deltas can include garbage collection and exclude native IndexedDB memory.

For concurrent runs, localForage and plain QuarkStore use Promise.all with one transaction per write. Auto and compat auto use the same call pattern with grouping. Plugins, idb-keyval, Dexie, native IndexedDB and many use bulk transactions. Sequential runs await each record. The 10,000-record profile compares ten consecutive batches of 1,000 records each. Independent 10,000-write stress runs are available with `--stress` and may take many minutes.

Sizes use full public entry points, minified ES2020 via esbuild, gzip level 9 and Brotli. Every optional module includes any shared code it needs. The combined row deduplicates shared logic. Feature scope differs substantially, especially for Dexie and localForage.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
npm run bench:primary
npm run test:pack
npm run docs:build
```
