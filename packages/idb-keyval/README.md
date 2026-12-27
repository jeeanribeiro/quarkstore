# @quarkstore/idb-keyval

[Documentation](https://jeanribeiro.dev/quarkstore/) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/idb-keyval) · MIT

```sh
npm install @quarkstore/idb-keyval
```

A standalone implementation of the 13 named functions in the idb-keyval 6.3.0 main entry point. It uses `keyval-store` and `keyval` by default. Keys use IndexedDB's native types. The number `7` and the string `'7'` stay distinct.

```js
import { getMany, setMany, update } from '@quarkstore/idb-keyval'

await setMany([[7, 'numeric'], ['7', 'text']])
await update('visits', n => (n ?? 0) + 1)
console.log(await getMany([7, '7', 'visits']))
```

Use `createStore(dbName, storeName)` to supply a custom `UseStore` as the final argument. Keep the original names, origin and storage partition during migration. Verify a backed-up copy before changing imports. Missing values read as `undefined` and `update` resolves to `undefined` after commit. Update callbacks must be synchronous.

The other exports are `get`, `set`, `del`, `delMany`, `clear`, `keys`, `values`, `entries` and `promisifyRequest`. A synchronous failure aborts the entire write batch. The package closes its own connections on version changes. It targets modern browsers with `getAll` and `getAllKeys`. Legacy bundles and deep imports are outside the supported API.

Use a modern browser or worker with IndexedDB. Imports are safe during server rendering. Only access the database on the client.

On a store returned by `createStore`, `set`, `del`, `update` and `clear` ask the browser to commit early. `setMany` and `delMany` do not, because Firefox would keep the rest of a list when one value does not fit on the disk. Each ordinary write still uses its own transaction and settles on completion. A custom or wrapped provider controls its own transaction. `getMany` waits for the requested reads, so a provider can queue unrelated work in the same transaction.

### Files in private windows

WebKit refuses files in a private window, and the write rejects. A defect of WebKit needs care there, with this package as with idb-keyval: a `setMany` in which a file comes after another entry never settles. Save files one by one with `set`, or use `setManySettled` from the [batch entry](#optional-file-batches), which avoids the defect.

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
