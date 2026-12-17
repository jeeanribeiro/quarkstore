<script setup>
import { withBase } from 'vitepress'
import DatabaseResults from './.vitepress/theme/DatabaseResults.vue'
</script>

# idb and Dexie compatibility

Use these adapters when you want to keep your existing code and storage layout. For a new schema with QuarkStore’s query API, [start with DB](./db).

| Existing code | Install | Check before switching |
| --- | --- | --- |
| [idb 8.0.4](#idb) | `npm install @quarkstore/idb` | Upgrade callbacks, cursor behavior and transaction completion |
| [Dexie 4.4.7](#dexie) | `npm install @quarkstore/dexie` | Schema versions, live queries and add-ons |

Both packages are standalone. The Dexie adapter is a fork. Test your own upgrades on a backup before changing imports. [Review the migration checklist](#before-migrating).

**Version 1.0.0** passed all 93 upstream idb tests and 317 Dexie tests in each of Chromium, Firefox and WebKit. [See the verification run](https://github.com/jeeanribeiro/quarkstore/actions/runs/49973213456). The [phone reports](#physical-device-checks) below cover earlier builds of the adapters. [DB 1.0 phone checks](./db-benchmarks#device-checks) are a separate test.

## Exporting and importing databases

Import the optional extension once before creating or importing a database. It uses the dexie-export-import 4.4.2 archive format. Importing the main entry alone leaves this extension out of the bundle.

```js
import Dexie from '@quarkstore/dexie'
import { exportDB, importDB } from '@quarkstore/dexie/export-import'

const db = new Dexie('notes')
db.version(1).stores({ notes: 'id' })
const archive = await exportDB(db)
const copy = await importDB(archive, { name: 'notes-copy', chunkSizeBytes: 1024 })
```

The extension reads ahead up to 256 KiB for small requests. The streaming decoder and parser still process the requested logical chunks. This avoids opening a FileReader for every tiny slice. The original progress callbacks and import transaction remain active.

### Browsers that reject native Blob writes

Only enable this adapter for a separate database when native Blob writes fail. It changes the stored representation of binary objects. Use the same adapter on every reader and writer. Raw IndexedDB and stock Dexie will see tagged maps. For migration, export through the adapter and import on a browser that supports native Blob storage.

```js
import { portableBlobs } from '@quarkstore/dexie/portable-blobs'

const cache = new Dexie('portable-cache', { addons: [portableBlobs] })
cache.version(1).stores({ attachments: 'id' })
await cache.table('attachments').put({ id: 1, data: new Blob(['example']) })
```

Pass `portableBlobs` alongside any other per-instance add-ons. For a restore, create the destination with the same add-ons, open it and use `importInto`. Use this mode for structured records with blobs or files, arrays, plain objects, sets and maps. The adapter buffers each blob in memory. Large files can run into browser memory or IndexedDB limits. Neither the default database format nor the original extension is patched globally.

## idb

```ts
import { openDB, type DBSchema } from '@quarkstore/idb'

interface Notes extends DBSchema {
  notes: { key: string; value: { title: string } }
}
const db = await openDB<Notes>('demo', 1, {
  upgrade(db) { db.createObjectStore('notes') },
})
try {
  const tx = db.transaction('notes', 'readwrite')
  await tx.store.put({ title: 'Plan' }, 'a')
  await tx.done
} finally {
  db.close()
}
```

The runtime implements database shortcuts, wrapped requests, cursors and async iteration. It retains the original type declarations. A standalone write shortcut can request an early commit. A caller-owned transaction remains available for subsequent requests.

## Dexie

```ts
import Dexie, { type Table } from '@quarkstore/dexie'

const db = new Dexie('demo-dexie')
db.version(1).stores({ notes: 'id,title' })
const notes: Table<{ id: number; title: string }, number> = db.table('notes')
try {
  await notes.bulkPut([{ id: 1, title: 'Plan' }])
  console.log(await notes.where('id').anyOf(1, 2).toArray())
} finally {
  db.close()
}
```

This is an Apache-2.0 fork of Dexie 4.4.7 built for modern engines. Eligible primary-key `anyOf` queries can check the exact stored keys and read a dense range in one operation. Sparse lookups use point reads or seek directly to the next requested key. Live queries stay on the upstream cursor path for observation tracking. Secondary indexes, filters and custom middleware keep their original paths.

A single update of an inline string or number primary key can check existence and fetch the row in one read. The same mutation code handles hooks, unique indexes, rollback and updates to a primary key. Caller-managed write transactions retain the original sequence.

## Application measurements

::: info Historical adapter results
These measurements refer to the versions shown. For the stable database and a comparison with the original Dexie library, see [DB performance](./db-benchmarks).
:::

| Package | API target | Original gzip | Preview gzip |
| --- | --- | ---: | ---: |
| `@quarkstore/idb` | idb 8.0.4 | 1,413 B | 1,347 B |
| `@quarkstore/dexie` | Dexie 4.4.7 | 32,818 B | 31,571 B |

These sizes use the named export surface, esbuild targeting ES2020, minification and gzip level 9. Your imports and bundler affect the result.

The charts below preserve the alpha.3 runs for both packages. The later Dexie connection fix has a separate verification run.

Choose a comparison, browser and percentile. Lower time is better. Wins count strictly faster QuarkStore samples within each pair. Median paired change compares the two times in each pair before taking their median. Negative values favor QuarkStore. Tied pairs often reflect timer resolution. The two libraries alternate order. Each measurement includes an independent data check outside the timed section.

<DatabaseResults />

**Editor.** A locally mounted [tldraw 5.7.0](https://github.com/tldraw/tldraw/tree/v5.7.0) React editor moved 120 shapes, committed the changes and reopened them with the next provider. We measured 12 Chromium pairs after two warm-ups. The editor's persistence delay dominates. Median edit time was 371.6 vs 372.2 ms against idb 7.1.1. The editor bundle went from 642,428 to 642,502 gzip bytes.

**Vue example.** The [Dexie Vue todo application](https://github.com/dexie/Dexie.js/tree/v4.4.7/samples/vue) reopens 120 tasks, toggles the first task and sorts by newest. Results measure the time from a programmatic click to a DOM update. The original build reads back the preview's last edit. The JavaScript bundle went from 56,395 to 55,459 gzip bytes against Dexie 4.4.7, and from 46,973 to 55,459 gzip bytes against the example's locked Dexie 3.0.3. The runner omits an unavailable, unused build dependency. The Vue components and database code are unchanged.

**Application modules.** The [tldraw storage class](https://github.com/tldraw/tldraw/blob/v5.7.0/packages/editor/src/lib/utils/sync/LocalIndexedDb.ts), [Workbox queue](https://github.com/GoogleChrome/workbox/blob/v7.4.1/packages/workbox-background-sync/src/lib/QueueDb.ts) and [LobeChat message model](https://github.com/lobehub/lobe-chat/blob/acfbbf25623cab2f834bb567c2c70ba5b5acb4b1/src/database/client/models/message.ts) used synthetic data. LobeChat uses the historical v1.22.0 offline model. These measurements cover the storage operations alone. Explore both the current API targets and the older versions from the apps' supported dependency ranges.

The standard run uses 20 pairs after three warm-ups with 256 shapes, 64 queue entries or 384 messages. Windows WebKit uses ten pairs after two warm-ups with 16 shapes, eight queue entries or 48 messages for the storage modules. Results come from one Windows laptop. WebKit here does not establish Safari or mobile performance.

### Firefox follow-up

Each row uses 100 alternating pairs after five warm-ups on the current API targets. Times show original vs preview.

| Operation | Median time | Median paired change |
| --- | ---: | ---: |
| tldraw full snapshot | 24.0 vs 24.0 ms | +1.0 ms |
| Workbox delete 64 entries | 27.0 vs 18.0 ms | -9.0 ms |
| LobeChat update 96 scattered messages | 36.0 vs 34.0 ms | -1.0 ms |
| LobeChat read all messages | 3.0 vs 3.0 ms | +0.0 ms |
| Vue toggle through DOM update | 12.0 vs 12.0 ms | -1.0 ms |

In the 100-pair Windows WebKit Vue repeat, toggling a task took 26.0 vs 25.0 ms against Dexie 4.4.7. A smaller 20-pair run had measured 26.0 vs 28.0 ms.

On Chromium the scattered update took 63.8 vs 37.9 ms against Dexie 4.4.7. The same integration went from 29,745 to 33,830 gzip bytes against Dexie 3.2.7. Test your actual dependency version and workload.

## Compatibility results

On Windows, the idb preview passed all 93 upstream cases and the Dexie fork passed all 317 in each browser. One concurrent run of stock Dexie in Firefox failed the live-query matrix. The full Firefox rerun passed. The WebKit matrix passed three isolated runs and six runs in pairs per provider without changing its 200 ms internal wait. A separate regression test checks that a canceled subscription cannot replace a newer cached result.

**Connection limit in Dexie alpha.4.** The preview now removes expired weak references and trims the list of tracked databases to the active limit. Browsers without weak references apply the same limit. Removing a handle from tracking leaves that caller's database open. The connection tests passed on Windows in Chromium, Firefox and WebKit and in three complete Firefox 153 runs on Linux. One of those three runs failed a separate live-query timing test.

**Earlier Linux result for alpha.3.** In the [first CI run](https://github.com/jeeanribeiro/quarkstore/actions/runs/49385728158/job/151996132726), the Dexie preview passed 317/317 cases in Chromium and WebKit and 316/317 in Firefox. A [repeat](https://github.com/jeeanribeiro/quarkstore/actions/runs/49388198244/job/152004898786) recorded four tracked handles with a limit of three. The original ten phone checks do not exercise this limit. See the [latest workflow runs](https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml?query=branch%3Afeat%2Fscoped-packages) for subsequent builds.

All four [React hooks tests](https://github.com/dexie/Dexie.js/tree/v4.4.7/libs/dexie-react-hooks/test) passed in each browser. A deterministic comparison also checked 800 idb outcomes, 1,000 Dexie query outcomes and 1,000 write outcomes or post-write database snapshots.

## December 15 validation

The idb and Dexie previews passed 93 and 317 original tests per engine, respectively. The [Linux stress run](https://github.com/jeeanribeiro/quarkstore/actions/runs/49458484140) retained the upstream 200 ms live-query deadline. All 18 preview sessions passed across isolated and overlapping Firefox and WebKit runs. The Windows import fixture recovered all records from a 20,021,118-byte file in both directions and rolled back a late conflict. These tests cover specific workloads.

In Chromium the tldraw snapshot median increased from 10.3 to 12.0 ms in one job and from 13.2 to 14.2 ms in another. In the 100-pair follow-up, Chromium measured 29.8 vs 29.3 ms for the median snapshot and 81.3 vs 133.0 ms for p95. Reversing the initial seeding order changed the direction of the p95 difference. The first WebKit Vue sort comparison measured 2 vs 3 ms. The 100-pair repeat measured 3 vs 3 ms. See the [qualification report](https://github.com/jeeanribeiro/quarkstore/blob/main/QUALIFICATION.md) before migrating.

## Physical device checks

On December 15, 2026, **both phones passed 32/32 checks** on build `703205d03e4fa1df`. The [five storage previews](./packages) used the same module hashes as the desktop checks in Chromium, Firefox and WebKit. The reports include each check, the browser version and the SHA-256 hashes.

<div class="phone-results">
  <article v-for="[id, phone, browser] in [['ios', 'iPhone', 'Safari 16.6.2'], ['android', 'Android', 'Chrome 158']]" :key="id">
    <strong>{{ phone }} · {{ browser }}</strong>
    <span>32/32 passed</span>
    <a :href="withBase('/dec15/alpha6-' + id + '.json')" download>Download {{ phone }} report (JSON)</a>
  </article>
</div>

The two new checks exercise **idb-keyval alpha.6**. The compact entry preserved the previous value after a failed batch. The dedicated worker rejected a duplicate unique index value with `ConstraintError` and kept both original records. Both phones also preserved native Blob and File data after reopening.

::: details What did each phone test?
| Package | Checks | Coverage |
| --- | ---: | --- |
| Core | 4 | Independent writes, rollback, concurrent updates and reopening |
| localForage | 5 | Interoperability, callbacks, blobs, rollback and localStorage |
| idb-keyval | 8 | Key types, atomic writes, updates, upgrades, reopening, per-file recovery, compact imports and the worker |
| idb | 4 | Indexes, aborts, cursors and rollback |
| Dexie | 11 | Connection limits, query cancellation, imports, blobs, key queries, aborts, React hooks, live queries and rollback |
:::

These checks used temporary data. They do not measure mobile speed or cover private browsing, background termination, storage pressure or the optional Wasm codec.

<style scoped>
.phone-results {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 235px), 1fr));
  gap: 12px;
  margin: 20px 0;
}
.phone-results article {
  border: 1px solid var(--outline);
  border-radius: 14px;
  background: var(--panel);
  padding: 18px;
  display: grid;
  gap: 8px;
  font-size: 14px;
}
.phone-results span {
  font-size: 22px;
  font-weight: 700;
  color: var(--accent);
}
</style>

### Earlier alpha.5 checks

With the alpha.5 key-value package on December 15, 2026, both phones passed **30/30 checks** on build `138ee06f3e329990`. The same tests passed on desktop Chromium, Firefox and WebKit. Each report includes the SHA-256 digests of the tested modules. Both phones preserved native Blob and File bytes and metadata after reopening. The ephemeral Windows WebKit profile failed that native probe. The portable format worked in all five environments.

| Phone | Browser | Passed | Report |
| --- | --- | ---: | --- |
| iPhone | Safari 16.6.2 | 30/30 | <a :href="withBase('/dec15/ios.json')" download>Alpha.5 iPhone report</a> |
| Android | Chrome 158 | 30/30 | <a :href="withBase('/dec15/android.json')" download>Alpha.5 Android report</a> |

The five new checks cover file-level recovery, live-query cancellation, portable rollback, Unicode import and portable blobs. The 48-file recovery case verifies all 47 successful writes and the previously stored value of the failed file. Device timings were outside the test.

### Earlier five-package checks

Both phones passed **25/25 checks** on December 14, 2026. These checks ran against the five scoped storage packages, including Dexie alpha.4 and idb-keyval alpha.3. Each report includes the SHA-256 digest of every tested module and the identifier of the shared test build, `1bcf3ed6c8d056f2`.

| Phone | Browser | Passed | Report |
| --- | --- | ---: | --- |
| iPhone | Safari 16.6.2 | 25/25 | <a :href="withBase('/scoped/all-device-ios.json')" download>iPhone JSON</a> |
| Android | Chrome 158 | 25/25 | <a :href="withBase('/scoped/all-device-android.json')" download>Android JSON</a> |

| Coverage | Checks per phone |
| --- | ---: |
| Core independent writes, rollback, concurrent updates and reopening | 4 |
| localForage interoperability, callbacks, binary objects, rollback and localStorage | 5 |
| idb-keyval native keys, failed batches, updates, upgrades and deletion | 5 |
| Dexie connection tracking after lowering the limit | 1 |
| idb and Dexie transaction, cursor, query, React and recovery checks | 10 |

All four independent abort checks returned `000|000|000` on both devices. The tests used temporary data. Performance, private browsing, background termination, storage pressure and the optional Wasm codec require separate tests.

### Previous database-only checks

On December 14, 2026, both phones passed all ten checks for `@quarkstore/idb` and `@quarkstore/dexie` at `1.0.0-alpha.3`. The checks cover indexed reads, binary data, canceled writes, cursor order, dense and sparse queries, React hooks, live updates and reopening data with the original libraries.

| Phone | Browser | Passed | Report |
| --- | --- | ---: | --- |
| iPhone | Safari 16.6.2 | 10/10 | <a :href="withBase('/scoped/database-device-ios.json')" download>Earlier iPhone report</a> |
| Android | Chrome 158 | 10/10 | <a :href="withBase('/scoped/database-device-android.json')" download>Earlier Android report</a> |

**Did a canceled write reappear?** On both phones the key stayed absent immediately after the abort, after a second write committed and after reopening the database. Direct reads, key lists and cursors agreed across four independent databases. The reports for build `8c45a86d0cfb0ade` record this as `000|000|000`.

An earlier iPhone run showed the canceled key in all three cursors over the same store. The follow-up could not reproduce that result. Its cause remains unknown.

These are functional checks on two devices. The application timings above come from desktop browsers. The backup extension has separate test coverage.

## Backups and recovery

We tested the [export and import extension](https://github.com/dexie/Dexie.js/tree/v4.4.7/addons/dexie-export-import/test) at version 4.4.2. Keep the same Dexie implementation in the app and the add-on. Use the extension's default chunk size first. Import a trusted archive into a new, unused database name. Verify keys, values and indexes before switching any application data.

| Environment | Tests passed per provider |
| --- | ---: |
| Chromium and Firefox, page | 8/8 each |
| Windows WebKit, page with in-memory profile | 6/8 |
| Windows WebKit, page with disk profile | 7/8 |
| Chromium, Firefox and Windows WebKit, dedicated worker with disk profile | 8/8 each |

The table uses a 90-second limit per test. In Windows WebKit, native IndexedDB also rejected the blob write in memory. The Unicode fixture reads a 20 MB archive in 1 KB chunks. With a separate extended deadline on disk, that test finished in 919 seconds on stock Dexie and 921 seconds on the preview. A worker can perform the same restore without blocking the page. The first preview worker run under load exceeded 90 seconds. The repeat finished in 57.5 seconds.

A separate on-disk check using the default chunk size restored the same 1,000 rows in both directions across all three browsers. Every key and Unicode string matched after reopening. A conflict at the final row rolled the import back. The extension is optional and ships separately.

## Before migrating

The [idb fixtures](https://github.com/jakearchibald/idb/tree/v8.0.4/test) and [Dexie fixtures](https://github.com/dexie/Dexie.js/blob/v4.4.7/test/tests-all.js) cover the pinned versions. Verify your own add-ons, imports and target browsers separately. Test private mode, interruptions, quota pressure and recovery on the devices you support.

1. Back up a restorable copy. Keep the origin, partition, database name, version, stores and upgrade functions identical.
2. Change the main import or alias in a test build. Keep one provider per transaction and use matching types.
3. Verify records and keys, failed writes, migrations, live subscriptions and cross-tab upgrades. Reopen the test data with the original package.
4. Measure your production bundle and workload. Revert the import if any required behavior differs. A code rollback cannot reverse a destructive schema migration.

### Native Blob support

Use `await probeNativeBlobs()` from `@quarkstore/dexie/portable-blobs` to check a temporary database in the current browser profile. It verifies Blob and File bytes, MIME type, file name and modification time after reopening. A failed round trip returns false. Access or quota errors may reject. Enable `portableBlobs` explicitly on a dedicated store with matching readers. The probe never converts application data.
