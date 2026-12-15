# @quarkstore/idb-keyval

Local preview · 1.0.0-alpha.5 · MIT · No runtime dependencies

A standalone implementation of the 13 named functions in the idb-keyval 6.3.0 main entry point. It uses `keyval-store` and `keyval` by default. Keys use IndexedDB's native types. The number `7` and the string `'7'` stay distinct.

```js
import { getMany, setMany, update } from '@quarkstore/idb-keyval'

await setMany([[7, 'numeric'], ['7', 'text']])
await update('visits', n => (n ?? 0) + 1)
console.log(await getMany([7, '7', 'visits']))
```

Use `createStore(dbName, storeName)` to supply a custom `UseStore` as the final argument. Keep the original names, origin and storage partition during migration. Verify a backed-up copy before changing imports. Missing values read as `undefined` and `update` resolves to `undefined` after commit. Update callbacks must be synchronous.

The other exports are `get`, `set`, `del`, `delMany`, `clear`, `keys`, `values`, `entries` and `promisifyRequest`. A synchronous failure aborts the entire write batch. The package closes its own connections on version changes. It targets modern browsers with `getAll` and `getAllKeys`. Legacy bundles and deep imports are outside this preview.

## Install from a local archive

From the [QuarkStore repository](https://github.com/jeeanribeiro/quarkstore), run `npm ci`, `npm run build` and `npm run test:pack`. Copy `artifacts/quarkstore-idb-keyval-1.0.0-alpha.5.tgz` and its SHA-256 file to your app. Check the digest before installing.

```sh
npm install ./quarkstore-idb-keyval-1.0.0-alpha.5.tgz
```

Use a modern browser or worker with IndexedDB. Imports are safe during server rendering. Only access the database on the client.

Direct calls on stores returned by `createStore` request an early commit when supported. Each ordinary write still uses its own transaction and settles on completion. A custom or wrapped provider controls its own transaction. `getMany` waits for the requested reads, so a provider can queue unrelated work in the same transaction.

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
