<script setup>
import Applications from './.vitepress/theme/Applications.vue'
</script>

# Choose a package

The five storage packages are local previews. Core is at `1.0.0-alpha.3`, localForage and idb at `1.0.0-alpha.4`, idb-keyval at `1.0.0-alpha.5` and Dexie at `1.0.0-alpha.6`. Install one archive at a time in a test app. The [RC4 download](./guide) remains available separately.

| Starting point | Preview | Default database and store | Keys |
| --- | --- | --- | --- |
| New project or QuarkStore core | `@quarkstore/core` | `quarkstore` / `kv` | Strings |
| localForage | `@quarkstore/localforage` | `localforage` / `keyvaluepairs` | Strings, with localForage coercion |
| idb-keyval | `@quarkstore/idb-keyval` | `keyval-store` / `keyval` | Native IndexedDB keys |
| idb | `@quarkstore/idb` | Caller-defined schema | Native IndexedDB keys |
| Dexie | `@quarkstore/dexie` | Versioned schema | Declared primary keys and indexes |

All five packages expose ESM, CommonJS and TypeScript entry points. Each can run on its own with zero runtime dependencies.

::: warning Before switching
Make a restorable backup. Keep the original origin, storage partition, database name and object store. An empty result can mean the app opened a different database. Test on a copy before directing any production writes to the new package.
:::

## Install locally

From the [source branch containing the previews](https://github.com/jeeanribeiro/quarkstore/tree/feat/scoped-packages), run `npm ci`, `npm run build` and `npm run test:pack`. Choose the archive in `artifacts/` and check its matching `.sha256` file. Copy it into your test app, then run the corresponding command.

::: code-group

```sh [Core]
npm install ./quarkstore-core-1.0.0-alpha.3.tgz
```

```sh [localForage]
npm install ./quarkstore-localforage-1.0.0-alpha.4.tgz
```

```sh [idb-keyval]
npm install ./quarkstore-idb-keyval-1.0.0-alpha.5.tgz
```

```sh [idb]
npm install ./quarkstore-idb-1.0.0-alpha.4.tgz
```

```sh [Dexie]
npm install ./quarkstore-dexie-1.0.0-alpha.6.tgz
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

Single writes stay independent. Explicit batches are atomic. See the [core API](./api) for the shared methods. The optional cache, sync and devtools modules still use RC4 subpaths.

## localForage

Verify `old.driver() === old.INDEXEDDB` after `await old.ready()` in the original application. This probe uses the original configured names.

```js
import storage from '@quarkstore/localforage'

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

Concurrent `getItem` calls on the same instance can share a read transaction. Writes stay independent by default. Explicit `batching: 'atomic'` groups adjacent non-Blob writes. Native WebSQL and arbitrary plugin internals remain outside this preview. Retain the original dependency for a WebSQL export or any unverified plugin.

## idb-keyval

The full alpha.5 export surface measures 1,712 minified bytes and **809 gzip bytes** versus 2,085 and 813 for idb-keyval 6.3.0. Both go through the same ES2020 esbuild configuration and gzip level 9. This comparison includes all 13 functions. A production build that imports just a few functions may differ. The default store can request an early commit. Custom providers retain control over their transactions.

The scoped package implements the 13 named functions in the [idb-keyval 6.3.0 main entry point](https://github.com/jakearchibald/idb-keyval/tree/v6.3.0). Existing custom store providers can be passed as the final argument. Check the values on the original application origin.

```js
import * as previous from 'idb-keyval'
import * as preview from '@quarkstore/idb-keyval'

const keys = [7, '7', ['project', 4]]
console.log(await previous.getMany(keys), await preview.getMany(keys))
```

`update` resolves to `undefined` after commit. A batch containing an invalid key or an uncloneable value rolls back as a unit. This preview uses modern IndexedDB with `getAll` and `getAllKeys`. It does not implement legacy distribution paths. The [RC4 core migration](./migration#idb-keyval) has different key and return types.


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

## Application results

The archived charts below measure the alpha.2 key-value previews. They predate the idb-keyval size reduction. The [optional Wasm codec](./lab#optional-wasm-codec) is a separate experiment.

The preview passed 878 checks across the pinned [localForage tests](https://github.com/localForage/localForage/tree/1.10.0/test) and [idb-keyval tests](https://github.com/jakearchibald/idb-keyval/blob/v6.3.0/test/index.ts) in Chromium, Firefox and WebKit. These counts cover the fixtures and drivers exercised on Windows. The [physical device checks](./databases#physical-device-checks) include 14 key-value cases on both phones. Desktop Safari still needs verification.

<Applications />

**Application modules** uses the [JupyterLite settings service](https://github.com/jupyterlite/jupyterlite/blob/795cca294d00c5ed0f87fd4de913e181a7831c6a/packages/services/src/settings/settings.ts) and [Excalidraw file and library adapters](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/excalidraw-app/data/LocalData.ts) with synthetic data. Each workload runs 20 paired trials after three warm-ups. The original provider and preview alternate first place in the run order. Three JupyterLite lists used 288 read transactions with localForage and three with the preview. Both sides retained 96 separate setting writes and 48 separate file writes.

**JupyterLite app** runs the packaged 0.8.8 workspace with all 90 built-in settings. Each pair opens the app with each provider on the same origin. The command changes scrollbar theming and fetches the setting. The next launch checks that the saved preference survived. The test ends by reopening a QuarkStore write with the original app. It uses 12 pairs after two warm-ups.

**Chromium repeat** repeats the module measurements in a fresh browser. Excalidraw library timings varied between runs. The first Chromium comparison showed a slower median for library saves and reads. Review the paired samples and p95 before choosing a provider. The Excalidraw adapter bundle grew by 193 gzip bytes. The JupyterLite settings bundle shrank by 5,079 gzip bytes. The measurements cover the selected modules and commands. Production traffic, a complete Excalidraw session and mobile devices are outside this test.

## idb and Dexie

See the [database previews](./databases) for typed transactions, cursors, live queries and measured results from tldraw, Workbox and LobeChat. Both previews passed the [physical device checks](./databases#physical-device-checks), including the connection limit and abort checks.
