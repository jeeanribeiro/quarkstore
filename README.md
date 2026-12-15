# QuarkStore

[![Tests on Linux, Windows and macOS](https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml)
[![License MIT](https://img.shields.io/badge/license-MIT-0e7668)](https://github.com/jeeanribeiro/quarkstore/blob/main/LICENSE)

Small, typed key-value storage on IndexedDB. Zero runtime dependencies. MIT. Release candidate **1.0.0-rc.4**.

[Live demo](https://jeanribeiro.dev/quarkstore/#playground) · [Getting started](https://jeanribeiro.dev/quarkstore/guide.html) · [API](https://jeanribeiro.dev/quarkstore/api.html) · [Migration](https://jeanribeiro.dev/quarkstore/migration.html) · [Benchmarks](https://jeanribeiro.dev/quarkstore/benchmarks.html)

## Scoped previews

On December 15, 2026, iPhone Safari 16.6.2 and Android Chrome 158 each passed **32/32 functional checks** across all five storage previews. [Inspect the results](QUALIFICATION.md#physical-device-checks) or download the [iPhone](site/public/dec15/alpha6-ios.json) and [Android](site/public/dec15/alpha6-android.json) reports. Mobile performance remains unmeasured.

## Install the candidate

[Download the tarball](https://jeanribeiro.dev/quarkstore/quarkstore-idb-1.0.0-rc.4.tgz), then run `npm install ./quarkstore-idb-1.0.0-rc.4.tgz` in your application. The candidate is distributed directly while npm publication is pending. Requires a browser or worker with IndexedDB. Importing from an SSR process is safe. Open the database on the client.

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

## Verify from source

Run `npm run test:random` for the seeded model, `npm run test:random:web` for Chrome and Firefox, and `npm run test:resilience` for browser interruption, quota and concurrency checks. See `lab/README.md` for the test profiles and optional phone checks.

The repository includes a reproducible performance lab in `lab/README.md`. Large reads can skip the range check for widely spaced sequence IDs or a previously observed gap. Only a fresh range check inside the transaction can enable a bulk read. The library never caches values. The storage format and public API remain unchanged.

Use Node 22.12+ and npm. Run `npm ci`, `npx playwright install chromium firefox webkit`, `npm run verify`, then `node scripts/serve.mjs`. Open [the local site](http://127.0.0.1:4173/). The local site includes API reference, interactive migration checks, examples and measured results.

Run `npm run bench -- --quick` for smoke measurements or `npm run bench:primary` for 15 measured rounds per engine. Compare independent writes against stock localForage, and atomic batches against Dexie and idb-keyval. The [weekly reports](https://github.com/jeeanribeiro/quarkstore/actions/workflows/benchmarks.yml) include raw timings. Hardware, transaction boundaries and payloads matter.

## Contribute

See the [contribution guide](https://github.com/jeeanribeiro/quarkstore/blob/main/CONTRIBUTING.md) for development, benchmarks and review. Use [private security reporting](https://github.com/jeeanribeiro/quarkstore/blob/main/SECURITY.md) for vulnerabilities. The project uses the [MIT license](https://github.com/jeeanribeiro/quarkstore/blob/main/LICENSE).
