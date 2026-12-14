# Migrate from localForage

The compatibility module reads and writes the existing IndexedDB store in place. No data copy is necessary for the supported driver. Start on a copy of your application profile.

## 1. Verify the original app

```js
await old.ready()
if (old.driver() !== old.INDEXEDDB) throw new Error('Unsupported driver')
const { name, storeName, version } = old.config()
console.log({ name, storeName, version, count: await old.length() })
```

Record the effective names, including normalization by `config`. Keep the origin and storage partition identical. Export a restorable backup that preserves binary data. For localStorage, WebSQL, custom drivers or plugins, first build a separate export and import with the original library. Do not switch drivers and assume the records moved.

## 2. Generate a read probe

<Migration/>

## 3. Compare and roll out

Close older tabs before any upgrade. Run the probe inside the application. Compare counts, keys, missing records, representative values and blob contents. The `existingOnly` option prevents creation. It still allows writes. Change the import behind a feature flag and keep default independent transactions during rollout. Only remove `existingOnly` when new installations should create stores.

Rollback by stopping writers, closing the new instance and restoring the original import and configuration. Verify records before resuming. A rollback of application code does not undo committed writes. Restore the tested backup if data recovery is needed.

## Compatibility surface

- `import localforage from 'quarkstore-idb/compat'` · `createInstance({ name, storeName, driver, version, existingOnly, batching, onBlocked })`
- Default database `localforage`, store `keyvaluepairs`, driver `asyncStorage`. `config()`, `config(key)`, `config(options)` before use, `ready`, `supports`, `driver` and `setDriver` for IndexedDB only.
- `getItem`, `setItem`, `removeItem`, `clear`, `length`, `key`, `keys`, `iterate` · Promises and error-first callbacks. Missing or undefined values read as null. Iteration starts at 1 and stops at the first non-undefined return. Legacy encoded blobs are decoded.
- `dropInstance()` removes the current store. `dropInstance({ name })` deletes a whole database. `dropInstance({ name, storeName })` removes only the named store. These are destructive operations. Never include them in a migration probe.
