# Benchmarks

See [RC1 vs RC2 and Rust/Wasm experiments](./lab). The live test below runs RC2. The archived timing matrix was collected with RC1 and the size table follows the current build.

Compare wall time in milliseconds. Lower is better. The default keeps independent commits. Auto groups adjacent calls atomically. Many uses one explicit batch. Compare methods with the same failure semantics before drawing conclusions.

## Run locally

<Lab :start="3"/>

## Recorded measurements · RC1

W = write, R = read. Each percentile is the nearest rank across full runs, not per record. Limited samples make p95 sensitive to outliers. A ratio above 1 favors QuarkStore auto. Timer resolution varies by engine.

<Results/>

<a href="/results.csv" download>Download all medians and p95 as CSV ↘</a>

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

On Windows, the WebKit measurement uses the smaller --compact-webkit profile with 3 runs of 1,000 records after one warm-up. Chromium and Firefox use 15 after two warm-ups. The 10,000-record results cover Chromium and Firefox only. These are exploratory results on a machine running other tasks. For production decisions repeat on an idle device with representative data.

## Method

Playwright runs headless on a desktop. The JSON files include versions, OS, CPU, warm-ups, rounds and samples. No results from physical phones or Safari are inferred. Background load, disk, quota, power mode and the browser's storage implementation can change the ranking.

Each run rotates methods. Database opening, cleanup and payload generation are outside the timers. We clear each store, write all records, read all records and compare the returned contents. Text contains 512 ASCII characters. JSON contains a 64 KiB string plus a tag. Binary uses 64 KiB Uint8Arrays. The cold and warm figures are single observations of a new QuarkStore database and a second lookup. Chromium heap deltas can include garbage collection and exclude native IndexedDB memory.

For concurrent runs, localForage and plain QuarkStore use Promise.all with one transaction per write. Auto and compat auto use the same call pattern with grouping. Plugins, idb-keyval, Dexie, native IndexedDB and many use bulk transactions. Sequential runs await each record. The 10,000-record profile compares ten consecutive batches of 1,000 records each. Independent 10,000-write stress runs are available with `--stress` and may take many minutes.

Sizes use full public entry points, minified ES2020 via esbuild, gzip level 9 and Brotli. Every optional module includes any shared code it needs. The combined row deduplicates shared logic. Feature scope differs substantially, especially for Dexie and localForage.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
npm run bench
npm run test:pack
npm run docs:build
```
