# quarkstore-idb

[Documentation](https://jeanribeiro.dev/quarkstore/) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/quarkstore) · MIT

```sh
npm install quarkstore-idb
```

Typed key-value storage on IndexedDB with optional caches, batching and a localForage adapter. For indexed queries and schemas, see [QuarkStore DB](https://jeanribeiro.dev/quarkstore/db).

Use this package in a browser or worker. Imports are safe during server rendering. Open the store on the client.

```ts
import { createStore } from 'quarkstore-idb'

const db = createStore<{ theme: 'light' | 'dark', visits: number }>({ name: 'app' })
await db.set('theme', 'dark')
await db.update('visits', n => (n ?? 0) + 1)
const [theme, visits] = await db.getMany(['theme', 'visits'])
db.close()
```

Single writes commit independently. Use `setMany` for one all-or-nothing transaction, or explicitly pass `batching: 'atomic'` to group adjacent single-key operations of the same mode in a synchronous burst. A failed write can reject the entire group. No speed guarantee for sequential awaits. Keep values immutable until promises settle.

Repeated keys inside one atomic batch keep their last value. On plain stores, QuarkStore can omit earlier small primitive writes. Objects still go through structured cloning, including overwritten objects. A read, update or separate transaction prevents coalescing across it.

| Import | Purpose |
| --- | --- |
| `quarkstore-idb` | `createStore` → get, set, has, delete, clear, count, keys, entries, getMany, setMany, deleteMany, update, close |
| `quarkstore-idb/compat` | default localForage-style instance and named createInstance |
| `quarkstore-idb/cache` | createCache with ttl in ms, maxEntries and maxBytes |
| `quarkstore-idb/sync` | createSyncedStore with watch(key or null, callback) |
| `quarkstore-idb/devtools` | instrument(store) with timing counters and storage estimates |

### Existing localForage users

Check `await old.ready()` and `old.driver() === old.INDEXEDDB`. Record the exact database and store names via `old.config()`. Back up and test on a copy. Close the old clients before changing schema. WebSQL, localStorage, custom drivers, automatic fallback and plugins require separate migration.

```js
import { createInstance } from 'quarkstore-idb/compat'
const db = createInstance({ name: 'localforage', storeName: 'keyvaluepairs', existingOnly: true })
await db.ready()
console.log(await db.length())
db.close()
```

This is in-place access to the same origin and store. `existingOnly` blocks creation, not writes. Do not use `clear` or `dropInstance` as migration steps. Missing keys read as null in compat and undefined in core. Only the cache uses expiration or eviction. Keep the database prefix `quarkstore-cache:` reserved.

### Cross-tab updates

Closing a synced store stops local listeners immediately. Writes accepted before close can still notify other active instances after commit while the page is alive. Await writes before navigation or closing a tab. BroadcastChannel notifications are best effort.
