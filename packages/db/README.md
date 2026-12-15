# QuarkStore DB

`@quarkstore/db` · 0.1.0-alpha.1 · MIT · [Installation and local archives](https://jeanribeiro.dev/quarkstore/db)

A typed, dependency-free IndexedDB database for browser applications and workers. Importing the module during server rendering is safe. Start a read or a write in the browser to open the database.

```ts
import { database, table } from '@quarkstore/db'

interface Task {
  id: string
  projectId: string
  title: string
  status: 'open' | 'done'
  updatedAt: number
}

export const db = database('workspace', {
  version: 1,
  tables: {
    tasks: table<Task>().primaryKey('id')
      .index('status')
      .index(['projectId', 'status', 'updatedAt']),
    archive: table<Task>().primaryKey('id')
  }
})

await db.tasks.put({
  id: crypto.randomUUID(), projectId: 'work', title: 'Review storage',
  status: 'open', updatedAt: Date.now()
})

export const query = db.tasks
  .where({ projectId: 'work', status: 'open' })
  .orderBy('updatedAt', 'desc').limit(50)

const firstPage = await query.page()
const nextPage = firstPage.cursor && await query.page(firstPage.cursor)
console.log(query.explain(), firstPage.rows, nextPage?.rows)
```

## Tables and writes

Use a single key field. A numeric key accepts `primaryKey('id', { autoIncrement: true })`. Add a uniqueness constraint with `index('email', { unique: true })`. Index only fields with valid IndexedDB key values. Missing values are absent from native indexes. Keep each component of a compound index populated.

| Method | Result |
| --- | --- |
| `get(key)`, `getMany(keys)` | A row or undefined, or an ordered array including missing keys |
| `has(key)`, `count()` | Boolean membership or a count |
| `put(row)`, `add(row)` | Stored key. Add rejects duplicates |
| `bulkPut(rows)`, `bulkDelete(keys)` | One atomic batch |
| `update(key, fn)` | New row, or undefined. Returning undefined deletes. Missing rows stay absent |
| `delete(key)`, `clear()` | Delete one key or all rows |

Independent calls have independent outcomes. Values use structured clone. Treat submitted values and query options as immutable until completion. Each transaction enqueues synchronous commands in order. The promise settles after commit or rollback. Fetch network data before constructing commands. An async callback rejects.

```ts
await db.transaction(['tasks', 'archive'], tx => {
  tx.archive.put(task)
  tx.tasks.delete(task.id)
})
await db.tasks.update(id, row => ({ ...row, updatedAt: Date.now() }))
```

## Queries

Chain equality with `where({ field: value })`, a single interval with `between(field, low, high, { openLow, openHigh })`, ordering with `orderBy(field, 'asc' | 'desc')` and an optional positive `limit(n)`. Bounds are inclusive by default. Pass undefined for an unbounded side. Execute with `first()`, `count()`, `toArray(signal?)` or `page(cursor?)`. Page size defaults to 100. Treat cursors as opaque, reuse only with the original query, and restart pagination when order changes. Pages use a primary key tiebreaker. Separate pages can see separate commits.

Use `explain()` to inspect the chosen index, direction, interval, residual fields and suggested index. Equality fields should lead a compound index, followed by the range or order field. A plan without a usable index requires `scan()`. A manually sorted scan cannot return cursor pages. Broad scans can still be expensive.

## Upgrades

Increase the version when the schema changes. Declare destructive operations by exact name, for example `drop: ['archive', 'tasks.status']`. Replacing a primary key recreates the store and discards its rows. Take a backup first. Use `migrations: { 2(tx) { tx.objectStore('tasks').put(row) } }` for native upgrade requests after schema reconciliation. Each pending version runs in ascending order, including during initial creation. A thrown exception aborts the upgrade. Use `blocked(event)` to tell the user another connection is open. The database closes on version changes. Reopen with matching schema and version. Use `close()` to release a connection.

## Migration and backups

```ts
import { discover, importStore, backup, restore } from '@quarkstore/db/migrate'

const stores = await discover('old-workspace')
const source = stores.find(item => item.store === 'tasks')!
const options = {
  map: (value: Task, key: IDBValidKey) => ({ ...value, id: String(key) }),
  chunkSize: 100, onProgress: console.log
}
await importStore(source, db.tasks, { ...options, dryRun: true })
const result = await importStore(source, db.tasks, { ...options, resume: true })
if (result.verified) console.log('Ready to switch')
await restore(emptyCopy, backup(db, { chunkSize: 50 }))
```

The importer reads physical IndexedDB stores, including Dexie, localForage IndexedDB and idb-keyval. Select the real database and object store, map out-of-line keys, and decode any custom application serialization in the mapper. Store discovery without a name needs the databases API. Use a new empty target with explicit keys. Pass an AbortSignal via `signal`. Keep source data and the mapper stable through retries. Verification rereads both sides. Switch your application only after success. Import before enabling replication.

Backup yields ordered byte frames with a final marker. Restore into a fresh matching schema. Quiesce writers during export. Partial restores leave staging rows, so discard the incomplete staging database before retrying. JSON-like values, dates, bigints, maps, sets, typed arrays, files and blobs are supported. Cycles and shared object identity are outside this format. Supply the same optional byte codec to `backup(db, { codec })` and `restore(copy, stream, codec)`.
