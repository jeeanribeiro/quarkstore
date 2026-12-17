# QuarkStore DB

`@quarkstore/db` · 0.1.0-alpha.1 · MIT · [Installation and local archives](https://jeanribeiro.dev/quarkstore/db)

A typed, dependency-free IndexedDB database for browser applications and workers. Importing the module during server rendering is safe. Start a read or a write in the browser to open the database.

### Starting the application

When the first screen depends on local data, start opening the database in a small browser entry module. Load the view in parallel. The Kanban example uses the same database instance and one shared promise across its bootstrap and React modules.

```ts
const db = database('board', {
  version: 1,
  tables: { tasks: table<{ id: string }>().primaryKey('id') },
})
const [view] = await Promise.all([import('./view.js'), db.open()])
view.render(db)
```

This overlaps the browser's first open with UI loading. Measure the time to usable data separately from the isolated database open. Keep the promise in the startup error path, and call `db.close()` when the application releases the database. Do not open databases at module scope in a server-rendered entry point.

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
    tasks: table<Task>().primaryKey('id').index('status').index(['projectId', 'status', 'updatedAt']),
    archive: table<Task>().primaryKey('id'),
  },
})

await db.tasks.put({
  id: crypto.randomUUID(),
  projectId: 'work',
  title: 'Review storage',
  status: 'open',
  updatedAt: Date.now(),
})

export const query = db.tasks
  .where({ projectId: 'work', status: 'open' })
  .orderBy('updatedAt', 'desc')
  .limit(50)

const firstPage = await query.page()
const nextPage = firstPage.cursor && (await query.page(firstPage.cursor))
console.log(query.explain(), firstPage.rows, nextPage?.rows)
```

## Reading multiple keys

`await db.tasks.getMany(ids)` reads a group of keys in one transaction. Results follow input order, including duplicate keys. A missing key returns `undefined` in its original position. Consecutive integer keys can use a bounded range read. Sparse and string keys use exact lookups. Independent writes still commit separately.

## Tables and writes

Use a single key field. A numeric key accepts `primaryKey('id', { autoIncrement: true })`. Add a uniqueness constraint with `index('email', { unique: true })`. Index only fields with valid IndexedDB key values. Missing values are absent from native indexes. Keep each component of a compound index populated.

| Method                              | Result                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `get(key)`, `getMany(keys)`         | A row or undefined, or an ordered array including missing keys               |
| `has(key)`, `count()`               | Boolean membership or a count                                                |
| `put(row)`, `add(row)`              | Stored key. Add rejects duplicates                                           |
| `bulkPut(rows)`, `bulkDelete(keys)` | One atomic batch                                                             |
| `update(key, fn)`                   | New row, or undefined. Returning undefined deletes. Missing rows stay absent |
| `delete(key)`, `clear()`            | Delete one key or all rows                                                   |

Independent calls have independent outcomes. For dependent edits that should succeed or fail together, use `db.transaction`. The database queues consecutive puts and deletes in request order, then reads the result of preceding writes for each update. Each transaction with changes publishes one revision. A constraint failure rolls back the full group. Synchronization hooks retain their ordered success callbacks.

Each changed transaction advances a persistent revision in the same IndexedDB transaction as its rows. For direct writes the revision read can start before the browser serializes the payload. On pipelined connections an atomic update queues both reads together. A warm writer starts with the row so the updater can run while the revision is in flight. A new writer or a writer that just missed a prediction starts with the revision so it can avoid a correction. Consecutive writers in the same JavaScript context can share a prediction for the same database. The hint contains no records or connection handles. The stored revision decides the final number. The transaction corrects a stale prediction before committing, including when another tab has written in the meantime. Observers receive only committed revisions. Values use structured clone. Treat submitted values and query options as immutable until completion. Each transaction enqueues synchronous commands in order. The promise settles after commit or rollback. Fetch network data before constructing commands. An async callback rejects.

Within an explicit transaction, consecutive updates of the same string or numeric key can reuse a private snapshot of a plain scalar record after the preceding put succeeds. Four increments then need one row read and four writes. Every intermediate constraint still runs. Hooks, observers, complex records, other keys and intervening commands retain the native read path. No row snapshot survives the transaction.

```ts
await db.transaction(['tasks', 'archive'], (tx) => {
  tx.archive.put(task)
  tx.tasks.delete(task.id)
})
await db.tasks.update(id, (row) => ({ ...row, updatedAt: Date.now() }))
```

## Compatibility and notifications

The preview keeps the original IndexedDB layout and the string table names accepted by the first DB preview. `publisher`, `slowPairs` and `releasePublisher` are ordinary table names. Names starting with `# QuarkStore DB

`@quarkstore/db` · 0.1.0-alpha.1 · MIT · [Installation and local archives](https://jeanribeiro.dev/quarkstore/db)

A typed, dependency-free IndexedDB database for browser applications and workers. Importing the module during server rendering is safe. Start a read or a write in the browser to open the database.

### Starting the application

When the first screen depends on local data, start opening the database in a small browser entry module. Load the view in parallel. The Kanban example uses the same database instance and one shared promise across its bootstrap and React modules.

```ts
const db = database('board', {
  version: 1,
  tables: { tasks: table<{ id: string }>().primaryKey('id') },
})
const [view] = await Promise.all([import('./view.js'), db.open()])
view.render(db)
```

This overlaps the browser's first open with UI loading. Measure the time to usable data separately from the isolated database open. Keep the promise in the startup error path, and call `db.close()` when the application releases the database. Do not open databases at module scope in a server-rendered entry point.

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
    tasks: table<Task>().primaryKey('id').index('status').index(['projectId', 'status', 'updatedAt']),
    archive: table<Task>().primaryKey('id'),
  },
})

await db.tasks.put({
  id: crypto.randomUUID(),
  projectId: 'work',
  title: 'Review storage',
  status: 'open',
  updatedAt: Date.now(),
})

export const query = db.tasks
  .where({ projectId: 'work', status: 'open' })
  .orderBy('updatedAt', 'desc')
  .limit(50)

const firstPage = await query.page()
const nextPage = firstPage.cursor && (await query.page(firstPage.cursor))
console.log(query.explain(), firstPage.rows, nextPage?.rows)
```

## Reading multiple keys

`await db.tasks.getMany(ids)` reads a group of keys in one transaction. Results follow input order, including duplicate keys. A missing key returns `undefined` in its original position. Consecutive integer keys can use a bounded range read. Sparse and string keys use exact lookups. Independent writes still commit separately.

## Tables and writes

Use a single key field. A numeric key accepts `primaryKey('id', { autoIncrement: true })`. Add a uniqueness constraint with `index('email', { unique: true })`. Index only fields with valid IndexedDB key values. Missing values are absent from native indexes. Keep each component of a compound index populated.

| Method                              | Result                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `get(key)`, `getMany(keys)`         | A row or undefined, or an ordered array including missing keys               |
| `has(key)`, `count()`               | Boolean membership or a count                                                |
| `put(row)`, `add(row)`              | Stored key. Add rejects duplicates                                           |
| `bulkPut(rows)`, `bulkDelete(keys)` | One atomic batch                                                             |
| `update(key, fn)`                   | New row, or undefined. Returning undefined deletes. Missing rows stay absent |
| `delete(key)`, `clear()`            | Delete one key or all rows                                                   |

Independent calls have independent outcomes. For dependent edits that should succeed or fail together, use `db.transaction`. The database queues consecutive puts and deletes in request order, then reads the result of preceding writes for each update. Each transaction with changes publishes one revision. A constraint failure rolls back the full group. Synchronization hooks retain their ordered success callbacks.

Each changed transaction advances a persistent revision in the same IndexedDB transaction as its rows. For direct writes the revision read can start before the browser serializes the payload. On pipelined connections an atomic update queues both reads together. A warm writer starts with the row so the updater can run while the revision is in flight. A new writer or a writer that just missed a prediction starts with the revision so it can avoid a correction. Consecutive writers in the same JavaScript context can share a prediction for the same database. The hint contains no records or connection handles. The stored revision decides the final number. The transaction corrects a stale prediction before committing, including when another tab has written in the meantime. Observers receive only committed revisions. Values use structured clone. Treat submitted values and query options as immutable until completion. Each transaction enqueues synchronous commands in order. The promise settles after commit or rollback. Fetch network data before constructing commands. An async callback rejects.

Within an explicit transaction, consecutive updates of the same string or numeric key can reuse a private snapshot of a plain scalar record after the preceding put succeeds. Four increments then need one row read and four writes. Every intermediate constraint still runs. Hooks, observers, complex records, other keys and intervening commands retain the native read path. No row snapshot survives the transaction.

```ts
await db.transaction(['tasks', 'archive'], (tx) => {
  tx.archive.put(task)
  tx.tasks.delete(task.id)
})
await db.tasks.update(id, (row) => ({ ...row, updatedAt: Date.now() }))
```

and existing database methods are reserved. New internal state must not take another table name.

A successful standalone `update` of an existing row advances the persistent revision even when the updater returns the same value. An update of a missing row and an empty batch leave it unchanged. A transaction with writes advances it once. Aborts publish nothing.

```ts
const stop = db.observe(({ revision, changes }) => {
  console.log(
    revision,
    changes.map((change) => change.table),
  )
})
const stopDetailed = db.observe(onCommittedRows, { detailed: true })
// Release both subscriptions when closing the view.
stop()
stopDetailed()
```

By default a local batch produces one table marker per nonempty command. With `detailed: true`, local batches of up to 64 rows can supply individual changes in request order. Live queries use that option. With active write hooks the original detailed hook and observer delivery is preserved, including larger batches. Messages across contexts carry only table names. Read the affected query again if a change has no key. Notifications are invalidations, not a persistent change log.

The API snapshot in `tests/contracts/db.api.md` in the source repository covers JavaScript exports and TypeScript declarations for the main entry and the migration helpers. The packaging check compares it with the build and verifies dependency isolation and server-side imports. Review any API change, document migration effects and rerun the preview compatibility checks before deliberately recording a new baseline.

## Queries

Chain equality with `where({ field: value })`, a single interval with `between(field, low, high, { openLow, openHigh })`, ordering with `orderBy(field, 'asc' | 'desc')` and an optional positive `limit(n)`. Bounds are inclusive by default. Pass undefined for an unbounded side. Execute with `first()`, `count()`, `toArray(signal?)` or `page(cursor?)`. Page size defaults to 100. Treat cursors as opaque, reuse only with the original query, and restart pagination when order changes. Pages use a primary key tiebreaker. Separate pages can see separate commits.

Use `explain()` to inspect the chosen index, direction, interval, residual fields and suggested index. Equality fields should lead a compound index, followed by the range or order field. A plan without a usable index requires `scan()`. A manually sorted scan cannot return cursor pages. Broad scans can still be expensive.

## Upgrades

Increase the version when the schema changes. Declare destructive operations by exact name, for example `drop: ['archive', 'tasks.status']`. Replacing a primary key recreates the store and discards its rows. Take a backup first. Use `migrations: { 2(tx) { tx.objectStore('tasks').put(row) } }` for native upgrade requests after schema reconciliation. Each pending version runs in ascending order, including during initial creation. A thrown exception aborts the upgrade. Use `blocked(event)` to tell the user another connection is open. The database closes on version changes. Reopen with matching schema and version. Use `close()` to release a connection.

## Migration and backups

```ts
import { discover, importStore, backup, restore } from '@quarkstore/db/migrate'

const stores = await discover('old-workspace')
const source = stores.find((item) => item.store === 'tasks')!
const options = {
  map: (value: Task, key: IDBValidKey) => ({ ...value, id: String(key) }),
  chunkSize: 100,
  onProgress: console.log,
}
await importStore(source, db.tasks, { ...options, dryRun: true })
const result = await importStore(source, db.tasks, { ...options, resume: true })
if (result.verified) console.log('Ready to switch')
await restore(emptyCopy, backup(db, { chunkSize: 50 }))
```

The importer reads physical IndexedDB stores, including Dexie, localForage IndexedDB and idb-keyval. Select the real database and object store, map out-of-line keys, and decode any custom application serialization in the mapper. Store discovery without a name needs the databases API. Use a new empty target with explicit keys. Pass an AbortSignal via `signal`. Keep source data and the mapper stable through retries. Verification rereads both sides. Switch your application only after success. Import before enabling replication.

Backup yields ordered byte frames with a final marker. Restore into a fresh matching schema. Quiesce writers during export. Partial restores leave staging rows, so discard the incomplete staging database before retrying. JSON-like values, dates, bigints, maps, sets, typed arrays, files and blobs are supported. Cycles and shared object identity are outside this format. Supply the same optional byte codec to `backup(db, { codec })` and `restore(copy, stream, codec)`.

### Batch scheduling

Ordinary pages and workers queue point requests together. Some page event loops deliver consecutive IndexedDB success events a display frame apart. The library measures up to six gaps per document and requires two consecutive gaps of at least 8 ms before chaining requests. Databases on the same page share the scheduling decision. The shared state contains only timing counters. Workers continue to pipeline requests. A large initial batch can switch after its first six requests. Chained requests stay inside one transaction. No user-agent check, early commit or reduced durability is involved.

Deferred writes and writes with local observers or synchronization hooks snapshot their inputs. Budget for this additional copy with large binary batches. Sparse reads preserve caller order, missing keys and independent clones for repeated keys. Explicit sorted scans retain at most twice the requested limit during selection. Unlimited sorted scans retain all matching rows.

### Mobile writes and reopening

Writers using the same database in one module can reuse a send-only broadcast channel. Every commit still carries its own persisted revision and table invalidation. Closing a writer releases the shared sender. The next write can recreate it. Observer channels and synchronization hooks retain independent lifetimes. A missed revision prediction disables speculation for the next transaction. The stored revision always wins.

When consecutive updates in a transaction target the same scalar key, a successful write can supply the next plain scalar row. This also applies when the browser spaces request events a frame apart. Every update is still written and validated. Observers, hooks and complex rows retain the native read path.

Reopening checks all application table and index descriptors. This read-only schema check excludes the revision store. For startup-sensitive applications, call and await db.open() as early as the application can safely start storage, then reuse that database instance. Opening a new origin still depends on the browser delivering its IndexedDB upgrade event.
