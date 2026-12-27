# QuarkStore TanStack DB

[Documentation](https://jeanribeiro.dev/quarkstore/platform/tanstack-db) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/tanstack-db) · MIT

```sh
npm install @quarkstore/tanstack-db @quarkstore/db @tanstack/db
```

[TanStack DB](https://tanstack.com/db) collections for tables in IndexedDB. A collection reads the rows that its live queries ask for through the indexes of the table, and leaves the others on disk. The first page of 50 rows takes 51 rows from IndexedDB, however large the table is.

```tsx
import { createCollection, eq, useLiveQuery } from '@tanstack/react-db'
import { database, table } from '@quarkstore/db'
import { quarkStoreCollectionOptions } from '@quarkstore/tanstack-db'

type Task = { id: string; title: string; status: 'open' | 'done'; updated: number }

const db = database('workspace', {
  version: 1,
  tables: { tasks: table<Task>().primaryKey('id').index(['status', 'updated']) },
})
const tasks = createCollection(quarkStoreCollectionOptions({ table: db.tasks }))

function OpenTasks() {
  const { data } = useLiveQuery((q) =>
    q
      .from({ task: tasks })
      .where(({ task }) => eq(task.status, 'open'))
      .orderBy(({ task }) => task.updated, 'desc')
      .limit(50),
  )
  const finish = (id: string) => tasks.update(id, (task) => void (task.status = 'done'))
  return data.map((task) => (
    <button key={task.id} onClick={() => finish(task.id)}>
      {task.title}
    </button>
  ))
}
```

This component uses `@tanstack/react-db`. The collection works in the same way with the other framework packages of TanStack DB, and without one. It takes the [options of any collection](https://tanstack.com/db/latest/docs/guides/collection-options-creator), such as `id`, `schema` and `onInsert`, except for `getKey` and `syncMode`. The key is the primary key of the table, a string or a number.

## What a query reads

| Live query | Rows taken from IndexedDB |
| --- | --- |
| `eq`, `inArray`, `gt`, `gte`, `lt`, `lte` or `like('start%')` on an indexed field | The matching rows |
| `orderBy` and `limit` in the order of an index | The page and one more row |
| The next page | The new rows |
| A join | The matching rows of the other table |
| `or`, `not`, `ilike`, a boolean or a field inside another | All that the other conditions leave. The collection keeps the matching ones |
| A total, a group or an order that no index has | All matching rows |

An index serves a page if it has the fields of the conditions first and the field of the order last, as `['status', 'updated']` does above. A page includes all rows that have the same value as its last one, so sort by a field with many different values. Queries that ask for the same rows share them. The rows of a query leave the memory with the last query that uses them.

To count rows without loading them, ask the table: `await db.tasks.where({ status: 'open' }).count()`.

Text is sorted by its code units, because an index does. An order for a language, such as `{ stringSort: 'locale' }`, takes all matching rows.

## Fields without a value

An index leaves out the rows that have no value in one of its fields. TypeScript asks about each indexed field that can be empty.

```ts
type Task = { id: string; title: string; status: 'open' | 'done'; updated: number; due?: number }

const tasks = createCollection(
  quarkStoreCollectionOptions({ table: db.tasks, nullable: { due: true } }),
)
```

With `true`, a query that needs the rows without a value looks for them in the whole table. TanStack DB puts them first in both directions, so ask for `orderBy(({ task }) => task.due, { nulls: 'last' })` to read them after all others. With `false` you say that every row has a value, and the index is trusted.

## Writes

`insert`, `update` and `delete` show their result at once and settle after the IndexedDB transaction has committed. If it fails, the change is taken back and the promise rejects.

```ts
await tasks.update(id, (task) => void (task.title = 'New title')).when('settled')
```

- The changes of one call are saved together or not at all.
- An update saves only the fields that it changed, so it keeps what another tab has changed in the same row. It fails if the row no longer exists.
- An insert never replaces a row, even one that no query has loaded.
- `onInsert`, `onUpdate` and `onDelete` run before the table changes. Throw in one of them to refuse the change. Until such a handler has finished, TanStack DB does not show the rows that other queries are waiting for.
- A collection cannot insert a row whose key IndexedDB generates. Create the key in your app, for example with `crypto.randomUUID()`.

To change several tables at once, save a manual transaction with `acceptMutations`. All tables have to be in the same database.

```ts
import { createTransaction } from '@tanstack/db'
import { acceptMutations } from '@quarkstore/tanstack-db'

const move = createTransaction({
  mutationFn: ({ transaction }) => acceptMutations(transaction),
})
move.mutate(() => {
  projects.insert({ id: 'p1', name: 'Garden' })
  tasks.update('a', (task) => void (task.project = 'p1'))
})
```

## Other writes and other tabs

Live queries follow every write to the table. It can come from the collection, from `db.tasks`, from another tab or from [Sync](https://jeanribeiro.dev/quarkstore/platform/sync). A write in the same tab is applied without another read. After a write in another tab, the collection reads the rows of its open queries again.

`tasks.get(id)` and `tasks.toArray` only know the rows that a live query has loaded. Read others with `db.tasks.get(id)`.

## When to use another collection

TanStack DB has its own [IndexedDB collection](https://tanstack.com/db/latest/docs/collections/indexed-db-collection), and there is an unofficial one [for Dexie](https://github.com/HimanshuKumarDutt094/tanstack-dexie-db-collection). Both load the whole table and then answer every query from memory. They need no indexes, and they are the simpler choice for a small table or for one whose rows are all in use.

| 100,000 tasks in Chromium 151 | QuarkStore | TanStack DB | Dexie collection |
| --- | ---: | ---: | ---: |
| First 50 tasks on a new page | 14 ms | 1,804 ms | 1,223 ms |
| Memory with these tasks | 2.5 MB | 60 MB | 100 MB |
| Next 50 tasks | 4.8 ms | 1.2 ms | 1.2 ms |
| First 50 tasks of a project | 4.2 ms | 16 ms | 15 ms |
| Save a change and show it | 3.0 ms | 2.7 ms | 657 ms |
| Save a new task and show it | 1.6 ms | 1.6 ms | 686 ms |
| Save 1,000 new tasks | 116 ms | 133 ms | 737 ms |
| Show a change from another tab | 2.8 ms | 1.8 ms | 1,249 ms |
| Count the tasks by status | 1,128 ms | 265 ms | 226 ms |
| Count them on a new page | 818 ms | 1,898 ms | 1,379 ms |

Once the table is in memory, both are faster at the next page and at a total. The collection of TanStack DB also shows a change from another tab sooner. With `autoIndex: 'eager'` it shows another project in 5.6 ms and holds 80 MB. The total is the worst case for QuarkStore. All rows are read then, and each of them also passes through the list that is open.

The Dexie collection saves a change in 4.5 ms, and then reads the whole table again. Until that read ends, the list shows the row as it was before the change.

With 1,000 tasks the differences are small. The first list takes 15 ms with QuarkStore, 40 ms with TanStack DB and 31 ms with the Dexie collection. The total takes 26 ms, 8.8 ms and 8.6 ms. The collection of TanStack DB is then faster in all of these steps except the first list, the 1,000 new tasks and the count on a new page.

| 100,000 tasks in Firefox 153 and WebKit 26.5 | QuarkStore | TanStack DB | Dexie collection |
| --- | ---: | ---: | ---: |
| First 50 tasks on a new page, Firefox | 21 ms | 2,002 ms | 1,018 ms |
| First 50 tasks on a new page, WebKit | 43 ms | 7,360 ms | 1,304 ms |
| Save 1,000 new tasks, Firefox | 167 ms | 138 ms | 1,071 ms |
| Save 1,000 new tasks, WebKit | 172 ms | 105 ms | 581 ms |
| Count the tasks by status, Firefox | 2,218 ms | 456 ms | 457 ms |
| Count the tasks by status, WebKit | 1,051 ms | 624 ms | 254 ms |

These are medians on Windows 11 with TanStack DB 1.0.0-rc.1.10 and version 0.1.4 of the Dexie collection, from 16 runs in Chromium, 8 in Firefox and 8 in a worker of WebKit. [See the method, the other table sizes and every sample](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/db#collections-of-tanstack-db).

[SQLite persistence](https://tanstack.com/db/latest/docs/guides/sqlite-persistence) from TanStack DB also loads rows on demand. It needs WebAssembly, a worker and a browser with OPFS.
