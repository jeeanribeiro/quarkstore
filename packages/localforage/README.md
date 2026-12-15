# @quarkstore/localforage

Local preview · 1.0.0-alpha.4 · MIT · No runtime dependencies

An independent storage adapter for localForage 1.10 applications. It supports IndexedDB, localStorage, user-defined drivers, promises, callbacks and the legacy serializer. Both the default ESM export and `require('@quarkstore/localforage')` return the default instance.

## Check an existing app

Run `await old.ready()` and record `old.driver()` and `old.config()`. Keep the same origin, browser profile, storage partition and effective database and store names. Use a restorable copy first.

```js
import storage from '@quarkstore/localforage'

await old.ready()
const { name, storeName } = old.config()
if (old.driver() !== old.INDEXEDDB) throw new Error('Check the active driver first')
const db = storage.createInstance({ name, storeName, existingOnly: true })
try {
  await db.ready()
  console.log(await db.length(), await db.getItem('draft'))
} finally {
  db.close()
}
```

`existingOnly` constrains the probe to an existing IndexedDB database and store. It still permits writes. For an existing localStorage installation, set `driver: storage.LOCALSTORAGE` and omit `existingOnly`. Pin the old driver when switching packages. Fallback between drivers cannot transfer data. Keep the original library to export WebSQL data first.

## Behavior

- The default order is IndexedDB, WebSQL if registered externally, then localStorage. Only IndexedDB and localStorage ship as built-in drivers.
- Default database `localforage` and store `keyvaluepairs`. Missing records read as `null`. localStorage uses the legacy key prefixes. As in localForage, the default store prefix includes other named stores under the same database when clearing localStorage. Back up before any clear or drop.
- `getSerializer()` exposes the JSON and binary encodings. `defineDriver` accepts localForage-style driver objects with synchronous or asynchronous availability checks. Check each plugin independently.
- Concurrent `getItem` calls on one instance may share a read transaction. Every standalone write waits for its own commit. With `batching: 'atomic'` adjacent non-Blob set and remove operations can share rollback.
- Compatible instances may reuse the most recent live connection to the same database. Each store retains its own request queue. A single read returns at request success. Await pending operations before switching drivers. `close()` releases only the caller's handle after accepted work. Schema changes retire the shared connection and trigger a fresh check on the next operation.

## TypeScript

Import the types you use explicitly. For example, use `import type { LocalForage, CompatOptions as LocalForageOptions } from '@quarkstore/localforage'`. The preview includes nullable return types for missing keys and reports configuration errors. It does not install ambient globals. When replacing a module throughout an app, update both the bundler alias and TypeScript paths. For dependencies expecting the old global names, see the JupyterLite consumer fixture in the QuarkStore repository. Keep the original declarations out of that build to avoid conflicts.

## Install a local build

Run `npm ci`, `npm run build` and `npm run test:pack` in the QuarkStore checkout. Copy the tarball and SHA-256 file from `artifacts/` into the test app. Verify the hash before installing.

```sh
npm install ./quarkstore-localforage-1.0.0-alpha.4.tgz
```
