# Key-value API

This reference covers **`quarkstore-idb`**. For indexed tables and queries, see [QuarkStore DB](./platform/db). For the idb wrapper, see [`@quarkstore/idb`](./databases#idb).

## createStore

```ts
import { createStore } from 'quarkstore-idb'
const db = createStore({
  name: 'quarkstore',
  storeName: 'kv',
  batching: 'independent',
  onBlocked: name => console.warn(name)
})
```

Defaults shown above except the optional callback. A blocked schema change waits until the other tab closes its connection. QuarkStore yields connections on version changes and reopens lazily. Imported types include `Store<S>`, `Options`, `Key<S>`, `Pair<S>` and `Change`.

| Method | Result |
| --- | --- |
| `get(key)` | Value or `undefined` when absent. Use `has` to distinguish a stored undefined. |
| `set(key, value)` | Insert or replace. Resolves to void. Keep objects unchanged until commit. |
| `has(key)` / `count()` | Boolean for a key or total number of records. |
| `delete(key)` / `clear()` | Remove the key or all contents of this store. |
| `keys()` | All string keys in IndexedDB order. |
| `entries({ after, limit })` | Pairs [key, value]. Both fields are optional. Exclusive cursor, positive integer limit. Each page is a new snapshot. |
| `getMany(keys)` | Values in input order, including duplicates and missing keys. |
| `setMany(pairs)` / `deleteMany(keys)` | One atomic transaction. Last write to a duplicate key wins. |
| `update(key, fn)` | Atomic read, synchronous transform, write. Returns the new value. A throw or thenable aborts it. |
| `close()` | Synchronous. Pending work drains. New calls reject. Create a fresh instance to reopen. |

```js
let after
for (;;) {
  const page = await db.entries({ after, limit: 100 })
  if (!page.length) break
  console.log(page)
  after = page[page.length - 1][0]
}
```

## /cache

```js
import { createCache } from 'quarkstore-idb/cache'
const cache = createCache({
  name: 'feed', ttl: 60_000, maxEntries: 250, maxBytes: 2_000_000
})
await cache.set('front', ['a', 'b'], { ttl: 30_000 })
console.log(await cache.get('front'), await cache.stats())
console.log(await cache.purge())
cache.close()
```

Each name owns a database. Use identical limits and size functions in every tab. TTL is measured in milliseconds from the write, omitted means no expiry and zero expires immediately. Reads refresh LRU order without extending TTL. Operations remove expired entries transactionally, including `stats()` and `purge()`. No background timer. `purge` returns the number removed. `delete(key)` and `clear()` stay inside this cache.

`stats()` returns count and logical bytes. Defaults use the UTF-8 JSON length or byte size for top-level buffers, typed arrays and blobs. Supply `sizeOf(value, key)` for custom types, maps, sets or cycles. Keys, indexes and metadata are excluded. Entry and byte limits are optional. Least recently used records are evicted first. An oversized item rejects and rolls back. Browser quota errors propagate, leaving the previous transaction state intact.

### Optional Storage Buckets

The cache accepts an explicit IndexedDB factory for a **new** isolated cache. Feature-detect the bucket and its factory before calling the cache API. Keep using the original factory for existing data. Changing factories opens a separate namespace. No migration or cross-bucket lookup occurs.

```js
import { createCache } from 'quarkstore-idb/cache'

if (navigator.storageBuckets) {
  const bucket = await navigator.storageBuckets.open('thumbnails')
  if (bucket.indexedDB) {
    const images = createCache({
      factory: bucket.indexedDB,
      name: 'preview',
      maxEntries: 50,
      ttl: 60_000,
    })
    try {
      await images.set('home', new Uint8Array([1, 2]))
    } finally {
      images.close()
    }
  }
}
```

## /sync

This module tells other tabs on the same origin that a key changed. For a client and server that replicate records across devices, see [`@quarkstore/sync`](./platform/sync).

```js
import { createSyncedStore } from 'quarkstore-idb/sync'
const preferences = createSyncedStore({ name: 'preferences' })
const off = preferences.watch('theme', event => console.log(event))
await preferences.set('theme', 'dark')
off()
preferences.close()
```

Use `watch(null, fn)` for all keys. Committed operations send `{ type, keys }` locally and via BroadcastChannel to matching instances. Clear reaches all watchers. Notifications exclude values. Re-read the key for current state. This is best-effort invalidation for active listeners. Native IndexedDB, core-only writers and other libraries cannot send these events.

Calling `close()` stops local listeners immediately. While the page stays alive, notifications for previously accepted writes can still reach other instances after commit. Aborted transactions send no notifications. Await pending writes before closing a tab or navigating away.

## /devtools

```js
import { instrument } from 'quarkstore-idb/devtools'
const tools = instrument(db)
await tools.store.count()
console.log(tools.stats(), await tools.estimate())
tools.reset()
```

Aggregates calls, errors, totalMs and maxMs in memory. No stored keys, payloads or telemetry. Estimates reflect the entire origin when supported. Concurrent operation durations overlap.

## /compat

See [migration](./migration) for defaults, method parity and limitations.
