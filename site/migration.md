<script setup>
import { withBase } from 'vitepress'
</script>

# Migration guide

Already on QuarkStore DB? [Upgrade from 1.1.0](./release-2-0.md) to review updates, transactions and Sync. From 1.0, start with the [1.1.0 guide](./release-1-1.md).

First decide whether you want to **keep your existing API** or **move the data into QuarkStore DB**. In both cases, test on a copy and verify that you can restore the original data.

## Keep your existing API

Use one adapter and keep the same browser profile, origin, storage partition, database name and object store. An empty result can mean you opened a different store. Switching an import does not copy records.

| Current library | Install | Check first |
| --- | --- | --- |
| localForage 1.10 | [`@quarkstore/localforage`](./packages#localforage) | Confirm the active driver. Export WebSQL data with the original library. |
| idb-keyval 6 | [`@quarkstore/idb-keyval`](./packages#idb-keyval) | Keep key types, including numbers, dates and arrays. |
| idb 8 | [`@quarkstore/idb`](./databases#idb) | Test upgrade callbacks, cursors and transaction lifetimes. |
| Dexie 4.4.7 | [`@quarkstore/dexie`](./databases#dexie) | Check schema versions, live queries and any add-ons on a copy. |

Compare reads from both libraries, then test writes and rollback on the copy. Keep the previous version available until the checks pass. Reverting an import cannot undo committed writes.

## Move to QuarkStore DB

Choose this path to adopt typed tables and indexed queries. It changes both your application code and where records are stored.

1. Define the tables in a **new, empty database**. Pause writes to the original store for the final copy.
2. Use [`@quarkstore/db/migrate`](./platform/db#migration-and-backups) on the app’s origin. Discover the IndexedDB stores, map the original keys and run with `dryRun: true`.
3. Import, then verify counts, keys, values and files. Keep the original database until you have tested the switch and rollback. Enable sync only after verification.

<a :href="withBase('/studio/migrate.html')">Try the import with sample data ↗</a>. This site cannot access databases on your app’s origin.

## Switch to a string-key store

The following examples target **`quarkstore-idb`**. Use them only if you want this package’s string-key API or its IndexedDB-only localForage compatibility module. To keep the original APIs, use the [adapters above](#keep-your-existing-api).

## localForage

The `quarkstore-idb/compat` module reads and writes the existing IndexedDB store in place. No data copy is necessary for the supported driver. Start on a copy of your application profile.

### 1. Verify the original app

Use the existing localForage instance as `old`.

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

The [idb-keyval default store](https://github.com/jakearchibald/idb-keyval/blob/main/src/index.ts) uses `keyval-store` and `keyval`. The standalone `quarkstore-idb` package defaults to `quarkstore` and `kv`. Use the original names, including any custom names, to reach existing records. The core can create a missing database or store, so verify the names first.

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

| Original call | `quarkstore-idb` |
| --- | --- |
| `get(key)`, `set(key, value)` | `db.get(key)`, `db.set(key, value)` |
| `getMany(keys)`, `setMany(entries)` | `db.getMany(keys)`, `db.setMany(entries)` |
| `del(key)`, `delMany(keys)` | `db.delete(key)`, `db.deleteMany(keys)` |
| `keys()`, `entries()`, `clear()` | `db.keys()`, `db.entries()`, `db.clear()` |
| `values()` | `(await db.entries()).map(([, value]) => value)` also loads keys |
| `update(key, fn)` | `db.update(key, fn)` resolves to the new value. idb-keyval resolves to `undefined`. |

IndexedDB distinguishes the number `7` from the string `'7'`. Converting every key to a string can overwrite distinct records. Dates, arrays and binary keys also require a separate migration plan. Avoid clearing a shared store. Stop writers, verify a representative sample in both directions and test rollback before removing the old dependency.
