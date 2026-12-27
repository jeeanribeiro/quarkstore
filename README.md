<p align="center">
  <a href="https://jeanribeiro.dev/quarkstore/"><img src="site/public/mark.svg" width="76" height="76" alt="QuarkStore"></a>
</p>

<h1 align="center">QuarkStore</h1>

<p align="center"><strong>A local database for JavaScript and TypeScript web apps.</strong><br>
Query data in the browser, keep every result on screen up to date and sync it with your own server.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@quarkstore/db"><img alt="DB on npm" src="https://img.shields.io/npm/v/%40quarkstore%2Fdb?label=npm%20%C2%B7%20db&color=087f68"></a>
  <a href="https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml"><img alt="Linux, Windows and macOS CI" src="https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="bench/db/sizes.json"><img alt="Measured DB size 11.79 KB minified and gzipped" src="https://img.shields.io/badge/DB%20%C2%B7%20gzip-11.79%20KB-087f68"></a>
  <a href="LICENSE"><img alt="DB license MIT" src="https://img.shields.io/badge/DB%20license-MIT-395baa"></a>
</p>

<p align="center">
  <a href="https://jeanribeiro.dev/quarkstore/db"><b>Quick start</b></a> ·
  <a href="https://jeanribeiro.dev/quarkstore/#query">Run a query</a> ·
  <a href="https://jeanribeiro.dev/quarkstore/platform/db">API</a> ·
  <a href="https://jeanribeiro.dev/quarkstore/migration">Migrate</a> ·
  <a href="https://jeanribeiro.dev/quarkstore/db-benchmarks">Benchmarks</a> ·
  <a href="https://jeanribeiro.dev/quarkstore/agents">For agents</a>
</p>

> **QuarkStore 2.0.1** fixes writes that could get stuck or lost. 2.0 added related rows, totals, live results that follow an edit without reading again and a Sync server for Postgres. Coming from 1.1.0, [check your `update()` callbacks and the tables Sync will upload](https://jeanribeiro.dev/quarkstore/release-2-0) before you switch.

## Store your first record

Install the database in a web app that bundles npm imports. This example saves one task and looks up open tasks by status. It works offline without a server.

```sh
npm install @quarkstore/db
```

```ts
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

Rows stay on disk. The query finds open tasks through the `status` index and reads up to 50 of them, however many the table has. [Copy the JavaScript version](https://jeanribeiro.dev/quarkstore/db#start-with-an-index) or [try the query in your browser](https://jeanribeiro.dev/quarkstore/#query). For server-rendered apps, import the module anywhere and read or write only on the client.

## Keep the screen up to date

Install the binding for your framework: `@quarkstore/react`, `@quarkstore/vue` or `@quarkstore/svelte`. Without one, use `live` from `@quarkstore/reactive`.

```tsx
import { include, one, summarize } from '@quarkstore/db'
import { useLive, useQuery } from '@quarkstore/react'

function Board() {
  // Open tasks, each with the user that its `owner` field names.
  const tasks = useQuery(include(open, { user: one(db.users, 'owner') }))
  // [{ status: 'done', tasks: 3 }, { status: 'open', tasks: 12 }]
  const totals = useLive(summarize(db.tasks, { tasks: 'count' }, { by: 'status' }))
  return (
    <main>
      <p>{totals.data?.map((group) => `${group.tasks} ${group.status}`).join(', ')}</p>
      {tasks.data.map((task) => (
        <button key={task.id} onClick={() => db.tasks.update(task.id, { status: 'done' })}>
          {task.title} {task.user?.name}
        </button>
      ))}
    </main>
  )
}
```

Both results follow every commit, including those of other tabs. A small edit on this page changes the list, the related rows and the totals in memory, without reading the tables again. [Try it with 5,000 tasks](https://jeanribeiro.dev/quarkstore/studio/team.html). See [related rows](packages/db/README.md#related-rows), [sums and groups](packages/db/README.md#counts-sums-and-groups) and [what each change costs](packages/reactive/README.md#what-a-commit-costs).

## Sync with your server

[`@quarkstore/sync`](packages/sync) sends edits when the device is online and merges what others changed. Its server connects the tables of a Postgres database that you already have, or keeps everything in one SQLite file.

```ts
// In the app
const sync = createSync(db, { endpoint: '/api/sync', workspace: 'acme', token, tables: ['tasks'] })
void sync.start().catch(console.warn)

// On the server
const server = await createSyncServer({
  pool, // from `pg` or `postgres`
  authorize: (token, workspace) => lookupMembership(token, workspace),
  tables: { tasks: { from: 'tasks', workspace: 'team', columns: ['id', 'title', 'status', 'owner'] } },
})
```

Other programs keep using the same table with SQL. [Rules](packages/sync/README.md#who-can-read-and-write) decide who reads and writes each row.

## Choose a package

Most apps need one storage package and the binding for their framework. The bindings already include the reactive layer.

- **Find records by a field**, like all open tasks in a project. Use [`@quarkstore/db`](#store-your-first-record).
- **Read and write a value by key**, like a theme or draft. Use [`@quarkstore/core`](packages/core). For expiring entries or change notifications across tabs, use [`quarkstore-idb`](https://jeanribeiro.dev/quarkstore/guide).
- **Keep an existing API** from localForage, idb-keyval, idb or Dexie. [Choose the matching adapter](#moving-an-existing-app).

| Use case | Package | Reference |
| --- | --- | --- |
| Typed tables, indexes, relations, totals, transactions, migrations | [@quarkstore/db](packages/db) | [API](https://jeanribeiro.dev/quarkstore/platform/db) |
| Live lists, totals and computed values | [@quarkstore/reactive](packages/reactive) | [Subscriptions](https://jeanribeiro.dev/quarkstore/platform/reactive) |
| React 18 and 19 | [@quarkstore/react](packages/react) | [Kanban](https://jeanribeiro.dev/quarkstore/studio/react.html) |
| Vue 3 | [@quarkstore/vue](packages/vue) | [Document library](https://jeanribeiro.dev/quarkstore/studio/vue.html) |
| Svelte 5 | [@quarkstore/svelte](packages/svelte) | [Tasks](https://jeanribeiro.dev/quarkstore/studio/svelte.html) |
| TanStack DB collections that read only what they show | [@quarkstore/tanstack-db](packages/tanstack-db) | [Collections](https://jeanribeiro.dev/quarkstore/platform/tanstack-db) |
| Offline edits, with servers for Postgres and SQLite | [@quarkstore/sync](packages/sync) | [Conflict demo](https://jeanribeiro.dev/quarkstore/studio/conflict.html) |
| Embedded development inspector | [@quarkstore/devtools](packages/devtools) | [Playground](https://jeanribeiro.dev/quarkstore/studio/vanilla.html) |
| Optional Rust/LZ4 compression | [@quarkstore/wasm](packages/wasm) | [Codec guide](https://jeanribeiro.dev/quarkstore/platform/wasm) |
| String-keyed storage | [@quarkstore/core](packages/core) | [Key-value guide](https://jeanribeiro.dev/quarkstore/guide) |
| Key-value storage with cache and notification entry points | [quarkstore-idb](packages/quarkstore) | [API](https://jeanribeiro.dev/quarkstore/api) |

### Moving an existing app

These adapters target existing library APIs. `@quarkstore/db` has its own query API and requires a [separate migration](https://jeanribeiro.dev/quarkstore/migration#move-to-quarkstore-db).

| Existing API | Package | Check before switching |
| --- | --- | --- |
| localForage 1.10 | [@quarkstore/localforage](packages/localforage) | Pin the driver, database and store. Export WebSQL data first. |
| idb-keyval 6 | [@quarkstore/idb-keyval](packages/idb-keyval) | Keep native key types. Review the smaller opt-in entry points. |
| idb 8 | [@quarkstore/idb](packages/idb) | Preserve upgrade callbacks and transaction lifetimes. This is a different package from `quarkstore-idb`. |
| Dexie 4.4.7 | [@quarkstore/dexie](packages/dexie) | Test schema upgrades and add-ons separately. The adapter is a Dexie fork. |

Back up the original store. Verify records on a copy, test rollback and then switch providers. For a new schema, [rehearse an import](https://jeanribeiro.dev/quarkstore/studio/migrate.html) into a separate destination. See the [compatibility evidence](https://jeanribeiro.dev/quarkstore/databases) for tested versions and limits.

## Evidence and trade-offs

[Release verification](VERIFICATION.md) · [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md)

- **Sync** in 1.1.0 took a median 113.9 ms to replicate 50 queued rows on Linux, down from 135.5 ms in 1.0.0. On Windows the median fell from 197.3 to 167.6 ms, while conflict handling at p95 rose from 49.5 to 53.7 ms. Each comparison used 100 paired Chromium runs with local SQLite. [See the workloads](https://jeanribeiro.dev/quarkstore/db-benchmarks).
- **Bundle size** is 11,789 bytes for DB and 13,922 bytes including live queries after esbuild minification and gzip. Related rows add 3.2 KB and totals 2.0 KB to an app that imports them. Compare [current sizes](bench/db/sizes.json) with [1.1.0](bench/db/sizes-1.1.0.json).
- **Latency** of 2.0.0 was 25.2% lower than Dexie by geometric mean over 99 desktop cases, and 2.0.1 [takes as long as 2.0.0](bench/evidence/2026-12-27/README.md#db-201-compared-with-200). Excluding timings near the clock’s resolution, reads of consecutive keys and updates that repeat a stored value reduced the advantage to 7.4%. DB was 5% to 8% slower in six cases, five reads of 50 rows in Firefox and a batch of writes in a Chrome worker. [See each operation](https://jeanribeiro.dev/quarkstore/db-benchmarks) or [download the paired summary](bench/db/candidate-summary.json). The [1.0.0 measurements](https://jeanribeiro.dev/quarkstore/db-benchmarks) used another setup and stay separate.
- **Live results** in 2.0.0, for 500 tasks with their owner, labels and comments, followed an edit in a median 0.5 to 0.6 ms in Chromium and 0.7 to 0.9 ms in Firefox, including the commit. Dexie took 1.2 to 8.2 ms with one live query per task and 29 to 51 ms with one for the list. Reading that list once took as long as the fastest join we wrote by hand for Dexie in Chromium and 39% less time in Firefox. Totals of a whole table took up to 45% longer to read. [See the comparison](https://jeanribeiro.dev/quarkstore/db-benchmarks#related-rows-and-live-results).
- **Phones** ran 2.0.0 and passed the same 21 checks as the desktop browsers, an iPhone with Safari 16.6 and an Android phone with Chrome 159. They exchanged a file through the sync server. The list of 500 tasks followed an edit in a median 2 ms on the iPhone and 6 to 10 ms on the Android phone. One Dexie live query for the list took 145 to 150 ms and 293 to 336 ms. Reading totals took 19% longer than Dexie on the Android phone. [See the phone results](https://jeanribeiro.dev/quarkstore/db-benchmarks#on-phones).
- **Storage** is subject to browser quota and eviction. Keep backups. The SQLite server runs as a single instance. Several Postgres servers can share a database. Both need the authentication of your application. Public demos use local data.

## Contributing and automation

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, [AGENTS.md](AGENTS.md) for the repository map and [RELEASING.md](RELEASING.md) for artifact verification. Report vulnerabilities [privately](SECURITY.md).

For integrations, use the [agent index](https://jeanribeiro.dev/quarkstore/llms.txt), [complete Markdown](https://jeanribeiro.dev/quarkstore/llms-full.txt) or [JSON package catalog](https://jeanribeiro.dev/quarkstore/platform/packages.json). The catalog includes dependency ranges, entry points and SHA-256 digests.

## License

Original code is [MIT](LICENSE). The [Dexie fork](packages/dexie/NOTICE) uses Apache-2.0. The [idb declarations](packages/idb/UPSTREAM-LICENSE) retain ISC terms. See [codec notices](packages/wasm/LZ4-LICENSE) and each package's license files for details.
