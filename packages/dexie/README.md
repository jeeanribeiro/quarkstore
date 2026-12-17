# @quarkstore/dexie

[Documentation](https://jeanribeiro.dev/quarkstore/) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/dexie) · Apache-2.0

```sh
npm install @quarkstore/dexie
```

A modified modern build of [Dexie 4.4.7](https://github.com/dexie/Dexie.js/tree/v4.4.7). The upstream implementation and declarations remain the basis of this package. See LICENSE and NOTICE for attribution. QuarkStore builds against a pinned source map and adds a guarded path for primary-key `anyOf(...).toArray()` queries. It retains native schema handling, transaction context, hooks and live queries.

```ts
import Dexie, { type Table } from '@quarkstore/dexie'

const db = new Dexie('notes-demo')
db.version(1).stores({ notes: 'id,title' })
const notes: Table<{ id: number; title: string }, number> = db.table('notes')
try {
  await notes.bulkPut([{ id: 1, title: 'First entry' }])
  console.log(await notes.where('id').anyOf(1, 2).toArray())
} finally {
  db.close()
}
```

Keep the original origin, database name, schema declarations and migration functions. Test against a restorable copy and reopen it with the previous provider before making any deployment decision. Avoid mixing providers for application plugins or transactions. The package uses its own singleton shared by its ESM and CommonJS builds. It targets modern browsers and the public Dexie 4.4.7 main API. The Dexie Cloud service, its protocol and third-party extensions have separate compatibility requirements.

The optimized read path verifies the stored keys before fetching a range of values. A sparse lookup can use point requests or the existing cursor implementation. A single-key update on an inline numeric or string primary key can reuse one immutable read to determine existence and obtain the current value. Dexie's mutation logic, update hooks, error aggregation and commit handling still run. Queries with custom middleware, table extensions, filters or secondary indexes and explicit write transactions retain the original path. A canceled live query cannot replace a more recent cached value. The connection tracker removes dead references before evicting older entries, including when a new handle sets a lower limit. Eviction from the tracker leaves caller-owned handles usable. See DATABASE-VERIFICATION.md in the QuarkStore workspace for results and limitations.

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

### Native Blob support

Use `await probeNativeBlobs()` from `@quarkstore/dexie/portable-blobs` to check a temporary database in the current browser profile. It verifies Blob and File bytes, MIME type, file name and modification time after reopening. A failed round trip returns false. Access or quota errors may reject. Enable `portableBlobs` explicitly on a dedicated store with matching readers. The probe never converts application data.
