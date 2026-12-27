# QuarkStore DB

[Documentation](https://jeanribeiro.dev/quarkstore/platform/db) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/db) · MIT

```sh
npm install @quarkstore/db
```

A typed IndexedDB database for browser applications and workers, without dependencies. Rows stay on disk. A page that lists 50 of 100,000 tasks reads 50 tasks.

## Quick start

```ts
import { database, table } from '@quarkstore/db'

type Task = { id: string; title: string; status: 'open' | 'done' }

const db = database('my-app', {
  version: 1,
  tables: { tasks: table<Task>().primaryKey('id').index('status') },
})

await db.tasks.put({ id: 'a', title: 'Try offline mode', status: 'open' })
await db.tasks.update('a', { title: 'Try it offline' })
console.log(await db.tasks.where({ status: 'open' }).toArray())
await db.tasks.delete('a')
```

Declare an index for each field that you filter or sort by. The first read or write opens the database. To add a table or an index later, raise `version`.

To keep a result on screen up to date, pass the query to [`live`](https://jeanribeiro.dev/quarkstore/platform/reactive) or to the hooks for [React](https://jeanribeiro.dev/quarkstore/platform/react), [Vue](https://jeanribeiro.dev/quarkstore/platform/vue) and [Svelte](https://jeanribeiro.dev/quarkstore/platform/svelte).

Importing the module during server rendering is safe. Read and write in the browser only.

### Lists with several conditions

A compound index answers its fields together. This one finds the open tasks of a project, already in order. The other guides import this file as `workspace.js`.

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

## Tables and writes

Use a single key field. A numeric key accepts `primaryKey('id', { autoIncrement: true })`. Add a uniqueness constraint with `index('email', { unique: true })`. Index only fields with valid IndexedDB key values. Missing values are absent from native indexes. Keep each component of a compound index populated.

| Method                                         | Result                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------ |
| `get(key)`, `getMany(keys)`                    | A row or undefined, or an ordered array including missing keys                 |
| `has(key)`, `count()`                          | Boolean membership or a count                                                  |
| `put(row)`, `add(row)`                         | Stored key. Add rejects duplicates                                             |
| `bulkPut(rows)`, `bulkDelete(keys)`            | One atomic batch                                                               |
| `update(key, fn)`                              | Return the whole row to save it, `undefined` to keep it or `null` to delete it |
| `update(key, patch)`                           | Shallow merge into an existing row, excluding its primary key                  |
| `query.updateAll(change)`, `query.deleteAll()` | Number of rows written or deleted in one transaction                           |
| `delete(key)`, `clear()`                       | Delete one key or all rows                                                     |

A patch in `update` or `updateAll` skips a row that already has the same values. Nothing is written, no observer runs and Sync has nothing to send. Objects, arrays and dates in a patch always count as a change.

Invalid keys in `get`, `has`, `delete`, `update`, `getMany` and `bulkDelete` reject with the table name and value kind. Check for a missing route parameter before using it as a key.

A row can hold anything that the browser's structured clone accepts. A write with a function, a symbol or a proxy from Vue or Svelte state rejects with a `DataCloneError` that names the table and the field, such as `tasks[3].owner`. The number is the position in the batch.

Independent calls have independent outcomes. For dependent edits that should succeed or fail together, use `db.transaction`. The database queues consecutive puts and deletes in request order, then reads the result of preceding writes for each update. Each transaction with changes publishes one revision. A constraint failure rolls back the full group. Synchronization hooks retain their ordered success callbacks.

Each changed transaction advances a persistent revision in the same IndexedDB transaction as its rows. For direct writes the revision read can start before the browser serializes the payload. On pipelined connections an atomic update queues both reads together. A warm writer starts with the row so the updater can run while the revision is in flight. A new writer or a writer that just missed a prediction starts with the revision so it can avoid a correction. Consecutive writers in the same JavaScript context can share a prediction for the same database. The hint contains no records or connection handles. The stored revision decides the final number. The transaction corrects a stale prediction before committing, including when another tab has written in the meantime. Observers receive only committed revisions. Values use structured clone. Treat submitted values and query options as immutable until completion. The transaction promise resolves with the callback result after commit.

### Several keys at once

`await db.tasks.getMany(ids)` reads a group of keys in one transaction. Results follow input order, including duplicate keys. A missing key returns `undefined` in its original position. Consecutive integer keys can use a bounded range read. Sparse and string keys use exact lookups. Independent writes still commit separately.

### Reads and generated keys

Queue writes synchronously or await operations on the supplied `tx`. A write returns a `PromiseLike` for its request result. Reads, including `getMany`, `has` and query chains, see preceding writes. Only the named tables are available. The scope ends when the callback returns or its promise settles.

```ts
const shop = database('orders-demo', {
  version: 1,
  tables: {
    orders: table<{ id: number; total: number }>().primaryKey('id', { autoIncrement: true }),
    items: table<{ id: number; orderId: number; sku: string }>()
      .primaryKey('id', { autoIncrement: true })
      .index('orderId'),
  },
})
const id = await shop.transaction(['orders', 'items'], async (tx) => {
  const orderId = await tx.orders.add({ total: 10 })
  await tx.items.add({ orderId, sku: 'x' })
  return orderId
})
const receipt = await shop.transaction(
  ['orders', 'items'],
  async (tx) => ({
    order: await tx.orders.get(id),
    items: await tx.items.where({ orderId: id }).toArray(),
  }),
  { mode: 'readonly' },
)
console.log(receipt)
```

The default mode is `readwrite`. A `readonly` transaction gives a consistent snapshot without blocking other readers or advancing the revision. The exported `Transaction` type describes the callback scope.

A throw, rejection or failed operation aborts the whole transaction. **Catching an operation's error inside the callback cannot save the transaction.** The caller receives the first error.

Keep timers, network requests and calls through the outer database handle outside the callback. Microtask-only waits, including already fulfilled promises, are safe. Once the native transaction starts, resuming from another task or leaving the callback idle aborts the transaction, even if a request is still in flight. A wait that finishes while the database is still opening is indistinguishable from a local wait, so the transaction still runs as a whole. A separate write through the outer handle has its own outcome. Updater functions and native migration callbacks must still be synchronous.

Browsers differ on a few built-in promises such as `crypto.subtle.digest()`, which keeps the transaction active in Chromium and lets it become inactive in Firefox. WebKit can also resume a callback that waited for a fetch response body inside a request event of its own transaction. A request is accepted there, as it is in plain IndexedDB, so that wait passes for a local one and the transaction can commit. The same wait can abort on the next run. Finish this work before entering the transaction callback.

Within an explicit transaction, consecutive updates of the same string or numeric key can reuse a private snapshot of a plain scalar record after the preceding put succeeds. Four increments then need one row read and four writes. Every intermediate constraint still runs. Hooks, observers, complex records, other keys and intervening commands retain the native read path. No row snapshot survives the transaction.

```ts
await db.transaction(['tasks', 'archive'], (tx) => {
  tx.archive.put(task)
  tx.tasks.delete(task.id)
})
await db.tasks.update(id, (row) => ({ ...row, updatedAt: Date.now() }))
```

## Queries

| Method                                              | Result                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| `where({ field: value })`                           | Rows with exactly these values                                     |
| `between(field, low, high)`                         | Rows in a range                                                    |
| `anyOf(field, values)`, `startsWith(field, prefix)` | Rows with one of several values, or whose text starts with another |
| `filter(test, ...values)`                           | Rows that pass a function                                          |
| `orderBy(field, 'asc' \| 'desc')`, `limit(count)`   | The order and the size of the result                               |
| `scan()`                                            | Accepts fields without an index                                    |
| `toArray()`, `first()`, `count()`                   | All rows, the first one or their number                            |
| `page(cursor?)`                                     | Some rows and the cursor for the next ones                         |
| `each(visit)`                                       | Calls a function for each row without keeping them                 |
| `updateAll(change)`, `deleteAll()`                  | Changes or deletes every match in one transaction                  |
| `explain()`                                         | The index that the query uses, and what it checks afterwards       |

Combine `where({ field: value })` with any number of `between(field, low, high, { openLow, openHigh })` calls. Each row must satisfy every interval, including repeated intervals on the same field. Bounds are inclusive by default. Pass `undefined` for an unbounded side. Even with both sides unbounded, the field must contain a valid IndexedDB key. Invalid bounds such as `null` reject the read. Empty intervals return no rows, but the usual index and pagination requirements still apply.

Add `orderBy(field, 'asc' | 'desc')` and an optional positive `limit(n)`. Execute with `first()`, `count()`, `toArray(signal?)` or `page(cursor?)`. Page size defaults to 100. Treat cursors as opaque, reuse only with the original query, and restart pagination when order changes. Pages use a primary key tiebreaker. Separate pages can see separate commits.

Use `explain()` to inspect the chosen index, direction, interval and suggested index. Equality fields should lead a compound index, followed by the range or order field. One range or one set of exact values can drive the read. The database checks the conditions in `remaining` before applying the limit. When equality fixes every field of an index, its entries already follow primary key order. For example, `db.tasks.where({ status: 'open' }).orderBy('id', 'desc')` can read the status index backwards. Adding `between('id', low, high)` lets the cursor jump to the requested range and stop at its end.

IndexedDB leaves a row out of an index when any component is missing or invalid. An exact index takes priority over a longer one with the same usable prefix. `explain().requires` lists the additional fields that need valid keys for a row to appear. If these can be missing, add an index on the queried fields alone. With a diagnostics listener, the database reports these requirements once per table and index. DevTools also shows which index would find the omitted rows.

`scan()` permits a scan when there is no usable index. The planner can still use an index for ordering and pagination, or choose an index that matches more equality conditions and sort in memory. Only an in-memory sort puts missing or invalid sort keys last in both directions, breaking ties by primary key in the requested direction. In-memory sorts cannot return cursor pages. Cursor read diagnostics show how many rows were examined and returned.

An index on the sort field leaves out rows where that field is missing, `null` or otherwise invalid, even with `scan()`. To include every task, read `await db.tasks.toArray()` without `orderBy()` and sort the returned array in JavaScript.

### Conditions in JavaScript

```ts
const day = 86_400_000
const late = db.tasks
  .where({ projectId: 'work', status: 'open' })
  .filter((task, now) => now - task.updatedAt > 7 * day || task.title === '', Date.now())
  .limit(20)
console.log(await late.toArray())
```

`filter` sees the rows that the index finds, before the limit applies. Use it for what no index can answer, such as a choice between fields, a boolean, a missing value or text anywhere in a field. The query reads every candidate, so keep an indexed condition that leaves few of them. The function must be synchronous. Several filters must all pass.

**Pass the values that the function needs as extra arguments, like `now` above.** Live queries share one result between components and tell filters apart by their source and these values. They cannot see a variable that the function captured. A live query throws if it gets something that it cannot compare, such as a bound function or an instance of a class without readable fields.

After `scan()`, the other conditions and `orderBy` accept every field, also in TypeScript: `db.tasks.scan().where({ title: 'Review storage' })`. Each such query reads the whole table or the part that another index leaves.

`each` goes through any number of rows in batches and keeps none of them. An order without an index still needs all rows in memory first.

```ts
let letters = 0
await db.tasks.each((task) => {
  letters += task.title.length
})
console.log(letters)
```

### Membership, prefixes and query writes

`anyOf(field, values)` matches each row once. Repeated values have no effect and an empty list matches nothing. With equality on the preceding index fields, `explain().interval.values` lists the requested values. The query reads one interval per distinct key in the same transaction. For ordered results it can merge the intervals on the next field or, for fixed index keys, the primary key. Each interval contributes at most the requested limit of matches. A page may look ahead one row per interval. Residual filters can require examining more rows.

`startsWith(field, prefix)` uses a case-sensitive string range. An empty prefix matches every string. The same index and scan rules apply as for `between`. Non-string prefixes, invalid equality values, membership keys and bounds reject the read with the table, field and value kind. IndexedDB cannot index booleans. Store 0 and 1 or a string instead.

```ts
const recent = db.tasks
  .where({ projectId: 'work' })
  .anyOf('status', ['open', 'done'])
  .orderBy('updatedAt', 'desc')
  .limit(10)
console.log(recent.explain(), await recent.page())
console.log(await db.tasks.startsWith('id', 'a').toArray())
await db.tasks.update('a', { status: 'done' })
const changed = await recent.updateAll((row) =>
  row.status === 'open' ? { ...row, status: 'done' } : undefined,
)
const removed = await db.archive.limit(5).deleteAll()
console.log(changed, removed)
```

Query writes select the matching rows in order, including any limit, before changing them. Budget memory for that selection. `updateAll` accepts the same shallow patch or synchronous function as `update`. Returning `undefined` skips a row and `null` deletes it. A constraint failure or a changed primary key rolls back every change. Observers receive one commit with the individual changes.

### Array membership

```ts
const notes = database('notes-demo', {
  version: 1,
  tables: {
    notes: table<{ id: number; tags: string[] }>().primaryKey('id').index('tags', { multi: true }),
  },
})
await notes.notes.put({ id: 1, tags: ['work', 'urgent'] })
console.log(await notes.notes.where({ tags: 'work' }).first())
console.log(await notes.notes.anyOf('tags', ['work', 'urgent']).orderBy('id').toArray())
```

A multi-entry index stores one key per distinct array element. Use element values in `where` and `anyOf`. Ranges, prefix searches, ordering by the array field and compound indexes containing it are unsupported. Order by the primary key instead. When replacing a regular index, bump the version and declare the old index in `drop`, for example `drop: ['notes.tags']`.

## Related rows

`include` adds the rows that belong to each result. The [live team board](https://jeanribeiro.dev/quarkstore/studio/team.html) shows it with 5,000 tasks on disk.

```ts
import { database, include, list, many, one, summarize, table } from '@quarkstore/db'

const team = database('team', {
  version: 1,
  tables: {
    users: table<{ id: string; name: string }>().primaryKey('id'),
    labels: table<{ id: string; color: string }>().primaryKey('id'),
    tasks: table<{ id: string; title: string; status: string; owner?: string; labels: string[] }>()
      .primaryKey('id')
      .index('status'),
    comments: table<{ id: string; task: string; author: string; at: number; votes: number }>()
      .primaryKey('id')
      .index(['task', 'at']),
  },
})
const board = include(team.tasks.where({ status: 'open' }).limit(50), {
  user: one(team.users, 'owner'),
  tags: list(team.labels, 'labels'),
  latest: many(team.comments.orderBy('at', 'desc').limit(2), 'task'),
  totals: many(summarize(team.comments, { comments: 'count', votes: { sum: 'votes' } }), 'task'),
})
for (const task of await board.toArray())
  console.log(task.title, task.user?.name, task.tags, task.latest, task.totals.votes)
```

| Relation            | What it adds                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `one(rows, field)`  | The row whose primary key is in `field`, or `undefined`                                                                                                        |
| `list(rows, field)` | The rows whose primary keys are in the array `field`, in the order of the array. A key without a row is left out                                               |
| `many(rows, field)` | The rows whose `field` has the primary key of this one. Accepts conditions, an order and a limit for each row, or a [summary](#counts-sums-and-groups) of them |

One transaction reads everything, so a row and its relations belong to the same moment. Each related row is read once, however many results refer to it. Those results share the object, so treat it as read-only.

`many` needs an index that starts with its field. After `scan()` it goes through the related table once for all results instead, which takes longer the more rows that table has. `one` and `list` look up primary keys and need no index. Relations can be nested, for example `many(include(team.comments, { by: one(team.users, 'author') }), 'task')`. The result has `toArray`, `first`, `page`, `where` and `explain`.

- **To save a change, write to the table**, as in `team.tasks.update(task.id, { status: 'done' })`. A `put` of the whole result would store the related rows inside the task.
- **To filter by a related field, use two queries.** Read the keys of the related rows, then pass them to `anyOf`.

## Counts, sums and groups

```ts
const shopping = database('shopping', {
  version: 1,
  tables: {
    orders: table<{ id: number; customer: string; status: string; total: number; day: string }>()
      .primaryKey('id')
      .index('status'),
  },
})
const paid = shopping.orders.where({ status: 'paid' })

const totals = summarize(paid, {
  orders: 'count',
  revenue: { sum: 'total' },
  ticket: { average: 'total' },
  last: { max: 'day' },
})
console.log(await totals.read()) // { orders: 2, revenue: 30, ticket: 15, last: '2026-12-22' }

const months = summarize(
  paid,
  { revenue: { sum: 'total' } },
  { by: { month: (order) => order.day.slice(0, 7), customer: 'customer' } },
)
console.log(await months.read()) // [{ month: '2026-12', customer: 'ana', revenue: 10 }, ...]
```

The measures are `'count'`, `sum`, `average`, `min` and `max`. Name a field or pass a function of the row. Sums and averages skip what is not a finite number. Extremes skip what IndexedDB cannot compare, such as a missing value. Without rows a count and a sum are 0 and the rest is `undefined`.

`by` takes a field, a list of fields or an object like the one above. Groups come in the order of their columns. If a column holds an array, the row counts once in the group of each distinct element.

**Pass what a function needs from outside as `values`.** Each function gets them after the row. Live results tell two summaries apart by the source of their functions and by these values. They cannot see a variable that a function captured.

```ts
const inEuros = (rate: number) =>
  summarize(
    paid,
    { revenue: { sum: (order, rate) => order.total * rate } },
    { by: 'customer', values: [rate] },
  )
console.log(await inEuros(0.92).read())
```

A count alone reads only the index. Other measures go through the rows in batches and keep none of them. `explain()` shows the index that finds the rows. Sums are exact until they are rounded once at the end, so ten times 0.1 is 1.

A summary can be [live](https://jeanribeiro.dev/quarkstore/platform/reactive#totals). It then follows each commit by its difference, without another look at the rows.

## Tests without a browser

[fake-indexeddb](https://github.com/dumbmatter/fakeIndexedDB) runs the database in Node. This is how most of the tests of this package run.

```sh
npm install --save-dev fake-indexeddb
```

```ts
import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { database, table } from '@quarkstore/db'

// In your app, export this function and call it once with a fixed name.
const open = (name: string) =>
  database(name, {
    version: 1,
    tables: { tasks: table<{ id: string; status: string }>().primaryKey('id').index('status') },
  })

test('a finished task leaves the open list', async () => {
  const db = open(crypto.randomUUID())
  await db.tasks.put({ id: 'a', status: 'open' })
  await db.tasks.update('a', { status: 'done' })
  expect(await db.tasks.where({ status: 'open' }).toArray()).toEqual([])
  db.close()
})
```

- Give each test a database name of its own. The data then never leaks from one to the next.
- Fake only the clock that you need, for example `vi.useFakeTimers({ toFake: ['Date'] })`. A database whose timers never fire does not answer.
- The jsdom environment of Jest has no `structuredClone`. [Its documentation](https://github.com/dumbmatter/fakeIndexedDB#jsdom-often-used-with-jest) shows how to add it.
- Quotas, blocked upgrades and speed need a real browser, for example with Playwright.

## Upgrades

If the declared tables differ from the stored ones, the first operation rejects and names the change that solves it, for example `Missing table tags in workspace. Set version: 2 or higher`. Nothing is created or removed until you change the declaration.

Increase the version when the schema changes. Declare destructive operations by exact name, for example `drop: ['archive', 'tasks.status']`. Replacing a primary key recreates the store and discards its rows. Take a backup first. Use `migrations: { 2(tx) { tx.objectStore('tasks').put(row) } }` for native upgrade requests. A thrown exception aborts the upgrade. Use `blocked(event)` to tell the user another connection is open. The database closes on version changes. Reopen with matching schema and version. Use `close()` to release a connection.

A browser can close a connection by itself, for example when the user clears the site data or its storage process restarts. The next operation then opens the database again. An operation that had not started continues on the new connection. One that was running rejects, because its transaction was lost.

A device can skip releases, so keep the migrations of earlier versions. Pending versions run in ascending order, and each one starts after the previous one has finished. New tables and indexes exist before the first migration. Dropped tables and indexes stay readable until the last one is done. There are two exceptions before any migration runs. A dropped unique index is removed, because it could reject the new rows. A table with a new primary key is recreated without its rows. To keep them, copy them to a table with a different name.

A new database starts with the final schema. As in 1.0, it runs all configured migrations up to the requested version, including seed inserts. If those functions only copy data from obsolete stores, set `migrateOnCreate: false` and initialize fresh data separately. Existing databases still run pending migrations.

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

Backup yields ordered byte frames with a final marker. Restore into a fresh matching schema. Quiesce writers during export. Partial restores leave staging rows, so discard the incomplete staging database before retrying. JSON-like values, including `undefined`, `NaN`, infinities and negative zero, dates, regular expressions, bigints, maps, sets, sparse arrays, typed arrays, files and blobs are supported. Cycles and shared object identity are outside this format. Boxed primitives and `Error` objects are not supported either. The export stops at the first such row and names its table and key. Supply the same optional byte codec to `backup(db, { codec })` and `restore(copy, stream, codec)`.

## Compatibility and notifications

The IndexedDB layout remains compatible with the first DB preview. Internal names including `channel`, `connection`, `pending`, `listeners`, `receive` and `broadcast` are valid table names. The `$` prefix, `then` and existing database methods are reserved. New internal state must not take another table name.

`update` resolves to the stored row. Returning `undefined` discards any edits to the callback argument and skips the write, revision, hooks and notifications. Earlier versions deleted the row in this case. To delete it now, return `null`. A deletion or a missing key resolves to `undefined`, and a missing key skips the callback.

Returning a row still advances the persistent revision even when the updater returns the same value. A transaction with writes advances it once. Empty batches leave it unchanged. Aborts publish nothing.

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

By default a local batch produces one table marker per nonempty command. With `detailed: true`, local batches of up to 64 rows can supply individual changes in request order. Live queries use that option. With active write hooks the original detailed hook and observer delivery is preserved, including larger batches. Messages across contexts carry only table names. Add `old: true` to receive the previous version of each row in `old`. Small local writes then read the rows that they replace. Read the affected query again if a change has no key. Notifications are invalidations, not a persistent change log.

The API snapshot in `tests/contracts/db.api.md` in the source repository covers JavaScript exports and TypeScript declarations for the main entry and the migration helpers. The packaging check compares it with the build and verifies dependency isolation and server-side imports. Review any API change, document migration effects and rerun the compatibility checks before deliberately recording a new baseline.

## Faster starts

When the first screen depends on local data, start opening the database in a small browser entry module and load the view in parallel.

```ts
import { database, table } from '@quarkstore/db'

const db = database('board', {
  version: 1,
  tables: { tasks: table<{ id: string }>().primaryKey('id') },
})
const [view] = await Promise.all([import('./view.js'), db.open()])
view.render(db)
```

This overlaps the browser's first open with UI loading. The Kanban example uses the same database instance and one shared promise across its bootstrap and React modules. Measure the time to usable data separately from the isolated database open. Keep the promise in the startup error path, and call `db.close()` when the application releases the database. Do not open databases at module scope in a server-rendered entry point.

On Node 22.12 or newer, `require('@quarkstore/db')` and `require('@quarkstore/db/migrate')` load the same ES modules as `import`. The migration entry also provides types for TypeScript projects using `moduleResolution: "node10"`.

## How writes are scheduled

### Batch scheduling

Ordinary pages and workers queue point requests together. Some page event loops deliver consecutive IndexedDB success events a display frame apart, and chaining requests is faster there. The library watches up to six gaps per document. Two gaps of at least 8 ms among them only raise a suspicion, because large values, hooks and other work on the page cause the same delays. The next transaction then sends four requests that carry no value and times the last three. A transaction with a callback sends them after its callback has settled and chains its own requests while a new suspicion has no answer. It chains requests if both gaps between those results reach 8 ms. It queues them if the first result arrives within 8 ms and both gaps stay below 8 ms. Anything else is no answer and changes nothing. The first check on a page asks once more right away. Chaining is confirmed every ten seconds. Every other result is asked again after one second, then two, four and eight, then every ten seconds. When chaining stops, the library watches six more gaps. A page that never raises a suspicion sends no extra requests. Databases on the same page share the answer. The shared state contains only timing counters and that answer. Workers continue to pipeline requests. A large initial batch can switch after its first six requests. Chained requests stay inside one transaction. The measurement involves no user-agent check, early commit or reduced durability.

Set `serial: true` in the database options to always chain requests, including in workers, or `serial: false` to always queue them. Either value turns the measurement off for that database. With a diagnostics listener, a database reports `schedule` with the detail `serial` or `pipelined` when its writes and transactions change mode.

Deferred writes and writes with local observers or synchronization hooks snapshot their inputs. Budget for this additional copy with large binary batches. Sparse reads preserve caller order, missing keys and independent clones for repeated keys. Explicit sorted scans retain at most twice the requested limit during selection. Unlimited sorted scans retain all matching rows.

### Files and callbacks in WebKit

A window of WebKit can refuse a row that holds a `Blob` or a `File`. In a private window it always does. The write then rejects with the error of the browser and the database keeps working.

WebKit has a defect here. If another request of the transaction is on its way when it refuses the file, the transaction never ends and the table stays blocked until someone loads the page again. In a WebKit window the database therefore sends a row that holds a file only when nothing else is on its way. An ordinary write sends its row before it reads the revision, and a batch or a transaction waits for its earlier requests before each group of files.

A transaction callback in a WebKit window reads the revision along with its second request. If the first results take 8 ms or longer, it reads the revision at the end, where the wait is shortest. This decision and the one about files depend on `navigator.vendor`. Workers and other browsers are not affected.

### Mobile writes and reopening

Writers using the same database in one module can reuse a send-only broadcast channel. Every commit still carries its own persisted revision and table invalidation. Closing a writer releases the shared sender. The next write can recreate it. Observer channels and synchronization hooks retain independent lifetimes. A missed revision prediction disables speculation for the next transaction. The stored revision always wins.

When consecutive updates in a transaction target the same scalar key, a successful write can supply the next plain scalar row. This also applies when the browser spaces request events a frame apart. Every returned row is still written and validated. Observers, hooks and complex rows retain the native read path.

Reopening checks all application table and index descriptors. This read-only schema check excludes the revision store. For startup-sensitive applications, call and await db.open() as early as the application can safely start storage, then reuse that database instance. Opening a new origin still depends on the browser delivering its IndexedDB upgrade event.
