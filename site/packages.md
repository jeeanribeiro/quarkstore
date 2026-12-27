<script setup>
import FileComparison from './.vitepress/theme/FileComparison.vue'
import Applications from './.vitepress/theme/Applications.vue'
</script>

# Choose a package

Choose one storage API. Most new apps need just **DB** or **Core**.

[QuarkStore 2.0.1](./release-2-0.md) updates DB, Reactive, React, Vue, Svelte, Sync and DevTools. Core, `quarkstore-idb` and the localForage and idb-keyval adapters move to [1.0.1](https://github.com/jeeanribeiro/quarkstore/blob/main/CHANGELOG.md#101--2026-12-27), which fixes values that could get lost. Wasm stays at 1.1.0 and the idb and Dexie adapters at 1.0.0.

<div class="storage-choices">
  <a href="./db"><strong>Find records by a field</strong><span>Show open tasks or sort notes by date.</span><code>@quarkstore/db</code></a>
  <a href="#core"><strong>Look up a value by key</strong><span>Save a theme, a setting or a draft.</span><code>@quarkstore/core</code></a>
  <a href="./guide"><strong>Expire cached values</strong><span>Add a cache or notify other tabs of changes.</span><code>quarkstore-idb</code></a>
</div>

Already using [localForage](#localforage), [idb-keyval](#idb-keyval), [idb](./databases#idb) or [Dexie](./databases#dexie)? Use the matching adapter below to keep your API, or [import into a new DB schema](./migration#move-to-quarkstore-db).

The typed DB supports related rows, sums and groups, `anyOf`, `startsWith`, multi-entry indexes, conditions in JavaScript, patch updates and atomic query writes. Transaction callbacks can await their own reads and generated keys. For live lists, computed snapshots, frameworks, sync, compression and debugging, [see the optional DB packages](./db#explore-the-platform). The [agent catalog](./agents) lists all 15 packages.

## Key types and storage names

The table covers Core and the four compatibility adapters. **`@quarkstore/idb` implements the idb API.** The similarly named `quarkstore-idb` is a string-key store with optional modules.

| Starting point | Package | Default database and store | Keys |
| --- | --- | --- | --- |
| String-key storage | `@quarkstore/core` | `quarkstore` / `kv` | Strings |
| localForage | `@quarkstore/localforage` | `localforage` / `keyvaluepairs` | Strings, with localForage coercion |
| idb-keyval | `@quarkstore/idb-keyval` | `keyval-store` / `keyval` | Native IndexedDB keys |
| idb | `@quarkstore/idb` | Caller-defined schema | Native IndexedDB keys |
| Dexie | `@quarkstore/dexie` | Versioned schema | Declared primary keys and indexes |

All five packages expose ESM, CommonJS and TypeScript entry points. Each can run on its own with zero runtime dependencies.

::: warning Before switching
Make a restorable backup. Keep the original origin, storage partition, database name and object store. An empty result can mean the app opened a different database. Test on a copy before directing any production writes to the new package.
:::

## Install

For tables and queries, [install DB](./db#install). For Core or a compatibility adapter, select its tab and install one package in a test checkout. Review the [migration guide](./migration) and verify the same records with both providers.

::: code-group

```sh [Core]
npm install @quarkstore/core
```

```sh [localForage]
npm install @quarkstore/localforage
```

```sh [idb-keyval]
npm install @quarkstore/idb-keyval
```

```sh [idb]
npm install @quarkstore/idb
```

```sh [Dexie]
npm install @quarkstore/dexie
```

:::

## Core

```ts
import { createStore } from '@quarkstore/core'

const db = createStore<{ draft: string }>({ name: 'notebook' })
try {
  await db.set('draft', 'Hello')
  console.log(await db.get('draft'))
} finally {
  db.close()
}
```

Each write commits independently. Use `setMany` to commit a batch together. See the [Core API](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/core) for details. Cache, cross-tab notifications and instrumentation are part of [quarkstore-idb](./guide).

## localForage

Keep the original instance as `old`. Run this comparison in the original app on a backed-up copy.

```js
import storage from '@quarkstore/localforage'

await old.ready()
if (old.driver() !== old.INDEXEDDB) throw new Error('Check the active driver first')
const { name, storeName } = old.config()
const db = storage.createInstance({ name, storeName, existingOnly: true })
try {
  await db.ready()
  console.log(await old.length(), await db.length())
} finally {
  db.close()
}
```

`existingOnly` prevents creation. It still permits writes. Check representative blobs and records with the [migration checklist](./migration#localforage). The scoped package supports IndexedDB, localStorage, serializer access and registered custom drivers. Pin the original active driver. If the original driver is localStorage, use `driver: storage.LOCALSTORAGE` without `existingOnly`. Automatic fallback can open an empty store when a driver becomes unavailable. Data never moves between drivers automatically.

Concurrent `getItem` calls on the same instance can share a read transaction. Instances that need new stores at the same time share one upgrade. Writes stay independent by default. Explicit `batching: 'atomic'` groups adjacent non-Blob writes. Native WebSQL and arbitrary plugin internals remain outside the supported API. Retain the original dependency for a WebSQL export or any unverified plugin.

## idb-keyval

Use this adapter to keep numeric, string, array and other IndexedDB keys distinct. Single writes on its own stores can request an early commit. Custom providers retain control over their transactions.

The scoped package implements the 13 named functions in the [idb-keyval 6.3.0 main entry point](https://github.com/jakearchibald/idb-keyval/tree/v6.3.0). Existing custom store providers can be passed as the final argument. Check the values on the original application origin.

```js
import * as previous from 'idb-keyval'
import * as replacement from '@quarkstore/idb-keyval'

const keys = [7, '7', ['project', 4]]
console.log(await previous.getMany(keys), await replacement.getMany(keys))
```

`update` resolves to `undefined` after commit. A batch containing an invalid key or an uncloneable value rolls back as a unit. This package uses modern IndexedDB with `getAll` and `getAllKeys`. It does not implement legacy distribution paths. The [string-key migration](./migration#idb-keyval) has different key and return types.


### Compact imports

For a small client that only needs these five functions, use the compact entry. It accepts the same key types, store providers and argument order as idb-keyval 6.3.0.

```js
import { createStore, get, set, getMany, setMany } from '@quarkstore/idb-keyval/compact'

const notes = createStore('notes', 'drafts')
await set('draft', 'hello', notes)
await setMany([['a', 1], ['b', 2]], notes)
console.log(await get('draft', notes), await getMany(['b', 'a'], notes))
```

The compact entry follows the original event-property and implicit commit model. Like the original, a synchronous exception from indexedDB.open can escape immediately. A custom provider should leave the request and transaction event properties available. Use the main entry for early commits, shared listeners, explicit AbortError normalization and the other eight operations. Give both entries the same provider if calls must share one connection. The batch helper treats compact providers as external.

With esbuild targeting ES2020 and gzip level 9, get and set together use 334 bytes compared with 352 upstream. The five functions together use 419 instead of 429. The same two selections from the main entry use 502 and 569 bytes. All 31 nonempty compact selections were smaller after minification. With gzip, 18 were smaller, three tied and 10 grew by one to four bytes. Other bundlers and compressors can change these results.

### Optional file batches

```js
import { createStore } from '@quarkstore/idb-keyval'
import { setManySettled, getManyDense } from '@quarkstore/idb-keyval/batch'

const files = createStore('drawing', 'files')
const entries = [['a', { revision: 1 }], ['b', { revision: 2 }]]
const results = await setManySettled(entries, files)
const failed = entries.filter((_, i) => results[i].status === 'rejected')
const saved = await getManyDense(['b', 'a'], files)
```

Distinct string IDs can commit together on a store created by this package. A synchronous DataCloneError followed by a confirmed abort triggers independent writes. Recovery can interleave with other writers and read getters again. Pass stable values. A transaction-level failure rejects the call without replay. Other key types, duplicate IDs and external providers use independent writes from the start. Ordinary set and setMany retain their existing semantics.

For at least 16 distinct string IDs, getManyDense probes keys in one transaction. It fetches a whole range only on an exact match. For sparse data or small reads, prefer getMany to avoid the probe.

### A dedicated writer for Windows WebKit

Copy `dist/batch-worker.js` from the installed package to a same-origin URL that your Content Security Policy permits for workers. This is a self-contained classic worker. The application controls whether to start it. A bundler can instead expose the asset at `@quarkstore/idb-keyval/batch-worker.js`.

```js
import { createBatchWriter, preferBatchWorker, getManyDense } from '@quarkstore/idb-keyval/batch'

const writer = createBatchWriter('drawing', 'files',
  preferBatchWorker() ? () => new Worker('/batch-worker.js') : undefined)
try {
  const outcomes = await writer.write([['a', { revision: 1 }], ['b', { revision: 2 }]])
  const files = await getManyDense(['a', 'b'], writer.store)
  console.log(outcomes, files)
} finally {
  writer.close()
}
```

Reuse one writer for the lifetime of the file manager. Its worker owns a separate connection. Await each write before a dependent read or write. The Windows WebKit hint selects the port where a backlog of request events delayed commits. Other engines can use the in-page batch. Without a worker, the Windows WebKit path submits one request per success callback in the same transaction.

A synchronous message clone failure leaves the batch on the sending side, where per-file recovery can run. A transaction failure or a lost worker does not trigger replay. Check stored values after an unconfirmed commit. Closing the writer terminates its worker and rejects outstanding worker requests. The optional module and worker do not enter ordinary get and set bundles.


## idb and Dexie

Use [@quarkstore/idb](./databases#idb) for the idb 8 API and [@quarkstore/dexie](./databases#dexie) for the Dexie 4.4.7 API. Review [migration checks](./databases#before-migrating) for schema upgrades, add-ons and rollback.

## Excalidraw file batches

::: info Historical benchmarks
The results below cover earlier builds of the adapters. For the stable database, see [DB 1.0 performance](./db-benchmarks).
:::

The [Linux run](https://github.com/jeeanribeiro/quarkstore/blob/main/site/public/dec15/excalidraw-batch-indexed-linux.json) and [Windows run](https://github.com/jeeanribeiro/quarkstore/blob/main/site/public/dec15/excalidraw-batch-indexed-windows.json) used the same alpha.6 application bundles. Each median covers 40 trials. Each provider saved 47 valid files and preserved the old value of the invalid file. The inputs were synthetic.

| Save 48 files, median ms | Original | Direct | Explicit batch |
| --- | ---: | ---: | ---: |
| Linux Chromium | 79.5 | 73.1 | 67.9 |
| Linux Firefox | 14 | 11 | 4 |
| Linux WebKit | 20 | 14 | 4 |
| Windows Chromium | 167 | 133.9 | 120.1 |
| Windows Firefox | 22 | 17 | 7 |
| Windows WebKit | 746 | 46 | 16 |
| Windows Chrome | 7.5 | 4.9 | 2.5 |
| Windows Edge | 15.9 | 11.1 | 5.1 |

Only Windows WebKit used the dedicated worker. Its first batch took 34 ms. With a warm connection the batch won all 40 paired trials and reduced p95 from 49 to 30 ms. Loading three times, including metadata writes, fell from 2,267 to 156 ms. Desktop WebKit does not establish Safari performance on a phone.

The optimized application bundle weighs 2,504 gzip bytes versus 1,485 for direct replacement. The optional worker adds 1,085 bytes when requested. For writes only, use the batch writer and keep the original getMany read path. In Linux Chromium the three-load median rose from 94.8 to 103.1 ms. A [100-pair repeat](https://github.com/jeeanribeiro/quarkstore/actions/runs/49471484240) measured 117.9 and 123.7 ms respectively. Neither sample establishes a 5% upper bound on the slowdown.

The historical alpha.5 chart compares the original provider, the previous QuarkStore build, a direct import change and an explicit batch integration. Each run uses the same [Excalidraw file callbacks](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/excalidraw-app/data/LocalData.ts) with 48 synthetic files. A load includes three passes and a barrier for metadata writes. The canvas, image decoding and sync are outside the measurement.

<FileComparison />

::: warning Check the target browser
The chart shows the alpha.5 baseline. In Playwright WebKit on Windows, its explicit write batch took 730 ms versus 34 ms for independent writes. Loading three times took 139 ms versus 2,247 ms. This write regression exceeds the 5% budget. Keep independent writes and try `getManyDense` by itself on this platform. The iPhone test measures correctness only.
:::

The alpha.5 batch implementation adds 487 gzip bytes to this integration over the direct replacement. The separate invalid-file trial verifies 47 saved files, one error and preservation of the old record for every provider. Use the direct path when independent transaction visibility matters. For the alpha.5 build, [download the Linux assessment](https://github.com/jeeanribeiro/quarkstore/blob/main/site/public/dec15/assessment-linux.json) for paired bootstrap intervals across the application tests.

## Application results

The [December 15 report](https://github.com/jeeanribeiro/quarkstore/blob/main/QUALIFICATION.md) lists the size targets, regressions and test conditions. The December 15 charts use the alpha.5 key-value preview on Linux. The archive uses the earlier alpha.2 previews on Windows. Compare providers within each run. The [optional Wasm codec](./lab#optional-wasm-codec) is a separate experiment.

The compatibility build passed 878 checks across the pinned [localForage tests](https://github.com/localForage/localForage/tree/1.10.0/test) and [idb-keyval tests](https://github.com/jakearchibald/idb-keyval/blob/v6.3.0/test/index.ts) in Chromium, Firefox and WebKit. These counts cover the fixtures and drivers exercised on Windows. The [physical device checks](./databases#physical-device-checks) include 17 key-value checks per phone. Both phones passed all 32 checks, including the compact entry and the batch worker. Desktop Safari still needs verification.

<Applications />

**Application modules** uses the [JupyterLite settings service](https://github.com/jupyterlite/jupyterlite/blob/795cca294d00c5ed0f87fd4de913e181a7831c6a/packages/services/src/settings/settings.ts) and [Excalidraw file and library adapters](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/excalidraw-app/data/LocalData.ts) with synthetic data. Each workload runs 20 paired trials after three warm-ups. The original provider and preview alternate first place in the run order. Three JupyterLite lists used 288 read transactions with localForage and three with the preview. Both sides retained 96 separate setting writes and 48 separate file writes.

**JupyterLite app** runs the packaged 0.8.8 workspace with all 90 built-in settings. Each pair opens the app with each provider on the same origin. The command changes scrollbar theming and fetches the setting. The next launch checks that the saved preference survived. The test ends by reopening a QuarkStore write with the original app. It uses 12 pairs after two warm-ups.

**December 15 repeats** use 100 module pairs and 60 workspace pairs in Chromium. JupyterLite changed a preference in 133.7 ms versus 151.5 ms and listed settings in 20.3 ms versus 30.1 ms. The Excalidraw library round trip took 8.2 ms versus 4.6 ms in the initial run and 25.8 ms versus 26.4 ms in the repeat. The conflicting results do not establish a consistent win.

**Archived Chromium repeat** repeats the module measurements in a fresh browser. Excalidraw library timings varied between runs. The first Chromium comparison showed a slower median for library saves and reads. Review the paired samples and p95 before choosing a provider. The Excalidraw adapter bundle grew by 193 gzip bytes. The JupyterLite settings bundle shrank by 5,079 gzip bytes. The measurements cover the selected modules and commands. Production traffic, a complete Excalidraw session and mobile devices are outside this test.
