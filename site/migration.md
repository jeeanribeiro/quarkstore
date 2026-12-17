# Migration guide

Moving to [QuarkStore DB](./db)? Use [the import rehearsal](./db#quarkstore-db) to map an existing store into a separate destination. Keep the original data until you have verified keys, counts, binary values and rollback.

This guide covers the string-keyed `quarkstore-idb` package and its compatibility module. For the standalone localForage adapter or native idb-keyval keys, see [Choose a package](./packages). Check your data model, transaction boundaries and driver before changing imports.

| Library | What carries over | What needs attention |
| --- | --- | --- |
| [localForage](https://github.com/localForage/localForage) | The IndexedDB driver and common key-value methods through `quarkstore-idb/compat` | Fallbacks, WebSQL, localStorage, custom drivers, plugins and serializer APIs |
| [idb-keyval](https://github.com/jakearchibald/idb-keyval) | String keys, structured-clone values, atomic batches and synchronous updates | Database names, named functions, non-string keys, custom store callbacks and return types |
| [Dexie](https://dexie.org/docs/API-Reference) | Simple key-value workloads after checking the schema | Secondary indexes, queries, live queries, schema migrations and multi-table transactions |
| [idb](https://github.com/jakearchibald/idb) | Simple key-value operations | Direct database handles, cursors, index access and custom transactions |

Start with the [localForage checks](#localforage) or [idb-keyval example](#idb-keyval). Keep the existing library for features your application still uses. Run probes on the original application origin. The demo on this site cannot read databases belonging to another origin.

## localForage

The compatibility module reads and writes the existing IndexedDB store in place. No data copy is necessary for the supported driver. Start on a copy of your application profile.

### 1. Verify the original app

```js
await old.ready()
if (old.driver() !== old.INDEXEDDB) throw new Error('Unsupported driver')
const { name, storeName, version } = old.config()
console.log({ name, storeName, version, count: await old.length() })
```

Record the effective names, including normalization by `config`. Keep the origin and storage partition identical. Export a restorable backup that preserves binary data. For localStorage, WebSQL, custom drivers or plugins, first build a separate export and import with the original library. Do not switch drivers and assume the records moved.

### 2. Generate a read probe

<Migration/>

### 3. Compare and roll out

Close older tabs before any upgrade. Run the probe inside the application. Compare counts, keys, missing records, representative values and blob contents. The `existingOnly` option prevents creation. It still allows writes. Change the import behind a feature flag and keep default independent transactions during rollout. Only remove `existingOnly` when new installations should create stores.

Rollback by stopping writers, closing the new instance and restoring the original import and configuration. Verify records before resuming. A rollback of application code does not undo committed writes. Restore the tested backup if data recovery is needed.

### Compatibility surface

- `import localforage from 'quarkstore-idb/compat'` · `createInstance({ name, storeName, driver, version, existingOnly, batching, onBlocked })`
- Default database `localforage`, store `keyvaluepairs`, driver `asyncStorage`. `config()`, `config(key)`, `config(options)` before use, `ready`, `supports`, `driver` and `setDriver` for IndexedDB only.
- `getItem`, `setItem`, `removeItem`, `clear`, `length`, `key`, `keys`, `iterate` · Promises and error-first callbacks. Missing or undefined values read as null. Iteration starts at 1 and stops at the first non-undefined return. Legacy encoded blobs are decoded.
- `dropInstance()` removes the current store. `dropInstance({ name })` deletes a whole database. `dropInstance({ name, storeName })` removes only the named store. These are destructive operations. Never include them in a migration probe.

## idb-keyval

The [idb-keyval default store](https://github.com/jakearchibald/idb-keyval/blob/main/src/index.ts) uses `keyval-store` and `keyval`. QuarkStore defaults to `quarkstore` and `kv`. Use the original names, including any custom names, to reach existing records. The core can create a missing database or store, so verify the names first.

On a backed-up copy, check the keys with the old library. Enumerating keys can be expensive for large stores.

```js
import * as previous from 'idb-keyval'
import { createStore } from 'quarkstore-idb'

const keys = await previous.keys()
if (keys.some(key => typeof key !== 'string')) {
  throw new Error('Plan a migration for non-string keys first')
}

const db = createStore({ name: 'keyval-store', storeName: 'keyval' })
try {
  const before = await previous.get('theme')
  const after = await db.get('theme')
  console.log({ before, after, count: await db.count() })
} finally {
  db.close()
}
```

| Original call | QuarkStore core |
| --- | --- |
| `get(key)`, `set(key, value)` | `db.get(key)`, `db.set(key, value)` |
| `getMany(keys)`, `setMany(entries)` | `db.getMany(keys)`, `db.setMany(entries)` |
| `del(key)`, `delMany(keys)` | `db.delete(key)`, `db.deleteMany(keys)` |
| `keys()`, `entries()`, `clear()` | `db.keys()`, `db.entries()`, `db.clear()` |
| `values()` | `(await db.entries()).map(([, value]) => value)` also loads keys |
| `update(key, fn)` | `db.update(key, fn)` resolves to the new value. idb-keyval resolves to `undefined`. |

IndexedDB distinguishes the number `7` from the string `'7'`. Converting every key to a string can overwrite distinct records. Dates, arrays and binary keys also require a separate migration plan. Avoid clearing a shared store. Stop writers, verify a representative sample in both directions and test rollback before removing the old dependency.
