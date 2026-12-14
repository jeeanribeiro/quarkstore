<script setup>
import { withBase } from 'vitepress'
</script>

# Get started

QuarkStore stores structured-clone values under string keys in a browser's IndexedDB. Each stored value keeps its native representation. Use it for drafts, settings and offline application state.

For the new, separately installable previews, see [Choose a package](./packages).

## Install the release candidate

<a :href="withBase('/quarkstore-idb-1.0.0-rc.4.tgz')" download>Download the npm package</a> and place it in your application directory. Compare its <a :href="withBase('/quarkstore-idb-1.0.0-rc.4.tgz.sha256')" download>SHA-256 digest</a> before installing. This candidate is distributed directly pending npm publication.

```sh
npm install ./quarkstore-idb-1.0.0-rc.4.tgz
```

For JavaScript, omit the schema and call `createStore({ name: 'notebook' })`. TypeScript can check keys and values before you run the app.

```ts
import { createStore } from 'quarkstore-idb'

type Notebook = { draft: string, edits: number }
const db = createStore<Notebook>({ name: 'notebook' })
await db.set('draft', 'Hello!')
await db.update('edits', n => (n ?? 0) + 1)
const [draft, edits] = await db.getMany(['draft', 'edits'])
console.log(draft, edits)
db.close()
```

CommonJS can use `require('quarkstore-idb')`. For a plain script, serve `dist/quarkstore.global.js` from the package on your own origin and call `QuarkStore.createStore()`. The other globals are QuarkStoreCompat, QuarkStoreCache, QuarkStoreSync and QuarkStoreDevtools in their respective `quarkstore.<module>.global.js` files. Prefer modules when mixing entry points so they share one connection pool.

## Choose a transaction boundary

Single writes are independent by default. If one value cannot be cloned, the other write can still commit. For a known list, `setMany` is usually the simplest way to request atomicity.

```js
import { createStore } from 'quarkstore-idb'
const db = createStore({ name: 'library' })
await db.setMany([['title', 'Orbits'], ['pages', 120]])
const batch = createStore({ name: 'library', batching: 'atomic' })
await Promise.all([batch.set('a', 1), batch.set('b', 2)])
batch.close()
db.close()
```

With `atomic`, consecutive single-key operations on the same instance with the same mode can share a transaction until the queued microtask runs. A read between writes, another instance using the same database, an explicit batch or an update interrupts grouping. A failure aborts all writes in that group. Sequential awaits create separate transactions. Promises settle after transaction completion. This is a browser commit, not a guarantee of permanent disk retention.

### When a key repeats

In `setMany` and atomic groups of `set` calls the last write to each key wins. For example, `await db.setMany([['n', 1], ['n', 2]])` leaves `n` set to 2. On a plain store, RC3 can skip the first write. Objects still go through structured cloning, even when overwritten. A cloning error aborts the whole batch. Independent calls keep separate transactions.

## Deployment checklist

- Requires IndexedDB and modern ES2020 browsers. Only sync requires BroadcastChannel. Access storage after hydration or inside a worker. Imports alone perform no I/O.
- Expect quota errors, private browsing restrictions and origin eviction. Preserve the original error, offer a retry after explicit cleanup and keep a separate backup of critical data.
- Reserve `quarkstore-cache:` for cache databases. Use dedicated out-of-line string-key stores. Never store secrets that must be isolated from scripts on the same origin.
- Already using localForage? Follow the [migration guide](./migration) before switching.
