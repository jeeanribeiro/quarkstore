<script setup>
import {withBase} from 'vitepress'
import DatabaseLab from './.vitepress/theme/DatabaseLab.vue'
</script>

# QuarkStore DB

Save a task in your browser and find it by status. You only need `@quarkstore/db` for this example. It works offline and has no runtime dependencies.

[Try the interactive query](./#query) · [Compare storage APIs](./packages) · [Migrate existing data](./migration)

Already using 1.1.0? [Check your update callbacks and Sync tables before upgrading](./release-2-0.md). From 1.0, start with the [1.1.0 guide](./release-1-1.md).

## Install

```sh
npm install @quarkstore/db
```

Use a browser app with a bundler such as Vite. The snippets use top-level `await` in a module. If your app renders on a server, run the database calls on the client.

## Start with an index

Copy one version into your app. The primary key identifies each task. The status index lets IndexedDB find open tasks without reading every record.

::: code-group

```js [JavaScript]
import { database, table } from '@quarkstore/db'

const db = database('quarkstore-quickstart-v2', {
  version: 1,
  tables: {
    tasks: table().primaryKey('id').index('status'),
    users: table().primaryKey('id'),
  },
})

await db.tasks.put({ id: 'a', title: 'Go offline', status: 'open' })

const open = db.tasks.where({ status: 'open' }).limit(50)
console.log(await open.toArray())
// [{ id: 'a', title: 'Go offline', status: 'open' }]
```

```ts [TypeScript]
import { database, table } from '@quarkstore/db'

type Task = {
  id: string
  title: string
  status: 'open' | 'done'
  owner?: string
}

const db = database('quarkstore-quickstart-v2', {
  version: 1,
  tables: {
    tasks: table<Task>().primaryKey('id').index('status'),
    users: table<{ id: string, name: string }>().primaryKey('id'),
  },
})

await db.tasks.put({ id: 'a', title: 'Go offline', status: 'open' })

const open = db.tasks.where({ status: 'open' }).limit(50)
console.log(await open.toArray())
// [{ id: 'a', title: 'Go offline', status: 'open' }]
```

:::

The console should show one open task. Run it again and you still have one task because `put` updates the record with the same ID. To check that a query uses an index, print `open.explain()`.

## Update the task

Continue in the same module. Mark the task as done, then run the same query again.

```js
await db.tasks.update('a', { status: 'done' })
console.log(await open.toArray()) // []
// The task is still stored, now with status 'done'.
console.log(await db.tasks.get('a'))
```

The `open` query runs when you call `toArray()`. For automatic UI updates, [subscribe to the query](./platform/reactive) or use a framework binding. Keep one database handle while the app is using it. Call `db.close()` when you finish. Closing the connection preserves the records.

## Show related rows and totals

A task can store the ID of its owner. `include` reads that user with the task. `summarize` counts and adds up rows, here for each status.

```js
import { include, one, summarize } from '@quarkstore/db'

await db.users.put({ id: 'ana', name: 'Ana' })
await db.tasks.put({
  id: 'b',
  title: 'Invite the team',
  status: 'open',
  owner: 'ana',
})

const board = include(open, { user: one(db.users, 'owner') })
for (const task of await board.toArray())
  console.log(task.title, task.user?.name) // Invite the team Ana

const totals = summarize(
  db.tasks,
  { tasks: 'count' },
  { by: 'status' },
)
console.log(await totals.read())
// [{ status: 'done', tasks: 1 }, { status: 'open', tasks: 1 }]
```

The guides cover [lists of related rows](./platform/db#related-rows) and [sums, averages and extremes](./platform/db#counts-sums-and-groups).

## Add a table later

Declare the new table or index and raise `version`. The next open creates it and keeps the stored rows. If you forget, the first operation rejects and names the version to set.

```js
const db = database('quarkstore-quickstart-v2', {
  version: 2,
  tables: {
    tasks: table().primaryKey('id').index('status').index('owner'),
    users: table().primaryKey('id'),
    comments: table().primaryKey('id').index('task'),
  },
})
```

## Work with several rows

```js
const recent = db.tasks
  .anyOf('status', ['open', 'done'])
  .orderBy('id')
  .limit(10)
console.log(await recent.page())
console.log(await db.tasks.startsWith('id', 'a').toArray())

await db.transaction(['tasks'], async (tx) => {
  const task = await tx.tasks.get('a')
  if (!task) return
  await tx.tasks
    .where({ id: task.id })
    .updateAll({ status: 'open' })
})
```

Use `updateAll` or `deleteAll` on a query to change the selection in one transaction. In a callback, await only operations on `tx`. Use [read-only snapshots and generated keys](./platform/db#reads-and-generated-keys) for dependent reads and writes. The [array membership guide](./platform/db#array-membership) shows how to index tags.

## Add a UI binding

Choose the tab for your existing app. The framework packages include the reactive layer. Plain JavaScript only needs the extra package for subscriptions.

::: code-group

```sh [React]
npm install @quarkstore/db @quarkstore/react react
```

```sh [Vue]
npm install @quarkstore/db @quarkstore/vue vue
```

```sh [Svelte]
npm install @quarkstore/db @quarkstore/svelte svelte
```

```sh [Live queries without a framework]
npm install @quarkstore/db @quarkstore/reactive
```

:::

## Explore the platform

| Package | Guide |
| --- | --- |
| [DB](./platform/db) | Tables, queries, related rows, totals, transactions, migrations and tests |
| [Reactive](./platform/reactive) | Live lists, totals and computed snapshots |
| [React](./platform/react) | Optional queries, live values and mutation hooks |
| [Vue](./platform/vue) | Queries and live values with refs |
| [Svelte](./platform/svelte) | Readable queries, live values and mutations |
| [TanStack DB](./platform/tanstack-db) | Collections that read only the rows of their live queries |
| [Wasm](./platform/wasm) | Optional worker compression |
| [Sync](./platform/sync) | Offline changes, access rules, Postgres and SQLite servers |
| [DevTools](./platform/devtools) | Inspect queries and export diagnostics |

## Run an application

<div class="db-actions">
<a :href="withBase('/studio/team.html')">React · Related rows and live totals ↗</a>
<a :href="withBase('/studio/react.html')">React · Kanban ↗</a>
<a :href="withBase('/studio/vue.html')">Vue · Document library ↗</a>
<a :href="withBase('/studio/svelte.html')">Svelte · Tasks ↗</a>
<a :href="withBase('/studio/vanilla.html')">JavaScript · Inspector ↗</a>
</div>

<div class="db-actions">
<a :href="withBase('/studio/migrate.html')">Try a sample import ↗</a>
<a :href="withBase('/studio/conflict.html')">Resolve a conflict ↗</a>
</div>

The public examples store data in this browser. The conflict exercise simulates two devices locally with the real merge function. For the HTTP and SQLite example, clone the [repository](https://github.com/jeeanribeiro/quarkstore), install Node 22.15 or newer and Rust with the wasm32-unknown-unknown target, then run these commands.

```sh
npm ci
npm run build
npm run wasm:build
npm run examples
```

Open the Svelte example at [127.0.0.1:4391](http://127.0.0.1:4391/svelte.html) in two browser profiles. Add a task and let both clients receive it. Disconnect one profile, edit the same title on each side and reconnect. Choose a version or combine both titles. The demo credential expires in an hour.

## Performance and storage limits

Latency varies by engine and workload. Test your own workload and keep an independent backup. [Inspect the measured results and limits](./db-benchmarks).

## Offline installation

Download the packages you need, verify the SHA-256 digests and install the archives together. Include DB for its adapters and Reactive for UI bindings. Frameworks and third-party dependencies must also be available locally.

<DatabaseLab panel="archives" />

<style>
.db-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(195px,100%),1fr));gap:10px;margin:20px 0}.db-actions a{padding:16px;border:1px solid var(--vp-c-divider);background:var(--vp-c-bg-soft);border-radius:12px;font-weight:600;text-decoration:none!important}.db-actions a:hover{border-color:var(--vp-c-brand-1)}
</style>
