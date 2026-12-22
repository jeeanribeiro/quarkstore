<p align="center">
  <a href="https://jeanribeiro.dev/quarkstore/"><img src="site/public/mark.svg" width="76" height="76" alt="QuarkStore"></a>
</p>

<h1 align="center">QuarkStore</h1>

<p align="center"><strong>A local database for JavaScript and TypeScript web apps.</strong><br>
Save data in the browser and query it offline with IndexedDB.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@quarkstore/db"><img alt="DB on npm" src="https://img.shields.io/npm/v/%40quarkstore%2Fdb?label=npm%20%C2%B7%20db&color=087f68"></a>
  <a href="https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml"><img alt="Linux, Windows and macOS CI" src="https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="bench/db/sizes.json"><img alt="Measured DB size 10.07 KB minified and gzipped" src="https://img.shields.io/badge/DB%20%C2%B7%20gzip-10.07%20KB-087f68"></a>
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

> **QuarkStore 2.0.0-rc.1 is a release candidate.** Try it with `npm install --save-exact @quarkstore/db@2.0.0-rc.1`. The main branch and public site stay on the stable release. While the candidate is out, `npm install @quarkstore/db` still installs 1.1.0.
>
> [Upgrade from 1.1.0](site/release-2-0.md) to check your `update()` callbacks and the tables Sync will upload before you switch.

## Which package do I need?

- **Find records by a field**, like all open tasks in a project. Start with [`@quarkstore/db`](#store-your-first-record). It runs in browsers and workers with zero runtime dependencies.
- **Read and write a value by key**, like a theme or draft. Use [`@quarkstore/core`](packages/core). For expiring entries or change notifications across tabs, use [`quarkstore-idb`](https://jeanribeiro.dev/quarkstore/guide).
- **Keep an existing API** from localForage, idb-keyval, idb or Dexie. [Choose the matching adapter](#moving-an-existing-app) before changing your imports.

## Store your first record

Install the database in a web app that bundles npm imports. This example saves one task and looks up open tasks by status. It works offline without a server.

```sh
npm install --save-exact @quarkstore/db@2.0.0-rc.1
```

```ts
import { database, table } from '@quarkstore/db'

type Task = { id: string, title: string, status: 'open' | 'done' }

const db = database('quarkstore-quickstart-v1', {
  version: 1,
  tables: {
    tasks: table<Task>().primaryKey('id').index('status'),
  },
})

await db.tasks.put({ id: 'a', title: 'Try offline mode', status: 'open' })

const open = db.tasks.where({ status: 'open' }).limit(50)
console.log(await open.toArray()) // [{ id: 'a', title: 'Try offline mode', status: 'open' }]
console.log(open.explain().strategy) // 'index'
```

The first line of output contains one task. The second prints `index` because the query uses the status index. Running the example again updates the same task by ID.

[Copy the JavaScript version](https://jeanribeiro.dev/quarkstore/db#start-with-an-index) or [try the query in your browser](https://jeanribeiro.dev/quarkstore/#query). For server-rendered apps, import the module anywhere and read or write only on the client. Reuse the database handle and call `db.close()` when you finish with it.

### Optional live queries

Use this with the `db` and `open` variables above. A subscription updates your UI after a change commits. Syncing devices is a separate feature provided by [`@quarkstore/sync`](packages/sync).

```sh
npm install --save-exact @quarkstore/reactive@2.0.0-rc.1
```

```ts
import { live } from '@quarkstore/reactive'

const subscription = live(open).subscribe({
  next: rows => console.log(rows),
  error: console.error,
})

await db.tasks.update('a', task => ({ ...task, status: 'done' as const }))

// When the view unmounts
subscription.unsubscribe()
```

Individual writes commit independently. Use `bulkPut` or `db.transaction` for all-or-nothing changes. Queue writes or await reads and writes on the supplied `tx`. Keep timers, network requests and calls through the outer database handle outside the callback. Live queries publish committed results and refill a limited page after a matching record leaves it.

## Choose a package

Start with one storage API. For DB, add only the features your app needs. The framework bindings already include the reactive layer as a dependency.

| Use case | Package | Reference |
| --- | --- | --- |
| Typed tables, indexes, transactions, migrations | [@quarkstore/db](packages/db) | [API](https://jeanribeiro.dev/quarkstore/platform/db) |
| Committed lists and computed values | [@quarkstore/reactive](packages/reactive) | [Subscriptions](https://jeanribeiro.dev/quarkstore/platform/reactive) |
| React 18 and 19 | [@quarkstore/react](packages/react) | [Kanban](https://jeanribeiro.dev/quarkstore/studio/react.html) |
| Vue 3 | [@quarkstore/vue](packages/vue) | [Document library](https://jeanribeiro.dev/quarkstore/studio/vue.html) |
| Svelte 5 | [@quarkstore/svelte](packages/svelte) | [Tasks](https://jeanribeiro.dev/quarkstore/studio/svelte.html) |
| Offline edits and a Node + SQLite reference server | [@quarkstore/sync](packages/sync) | [Conflict demo](https://jeanribeiro.dev/quarkstore/studio/conflict.html) |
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
- **Bundle size** for the candidate is 10,073 bytes for DB and 11,756 bytes including live queries after esbuild minification and gzip. Compare [current sizes](bench/db/sizes.json) with [1.1.0](bench/db/sizes-1.1.0.json).
- **Latency** for the candidate was 20.9% lower than Dexie by geometric mean over 99 desktop cases. Excluding timings near the clock’s resolution, reads of consecutive keys and updates that repeat a stored value reduced the advantage to 6.6%. In two cases, both in Firefox, DB was over 5% slower. [See each operation](site/db-benchmarks.md) or [download the paired summary](bench/db/candidate-summary.json). The [1.0.0 measurements](https://jeanribeiro.dev/quarkstore/db-benchmarks) used another setup and stay separate.
- **Devices** passed ten functional checks each on Android Chrome and iPhone Safari with the 1.1.0 runtime, including a file exchanged through the sync server. The iPhone tab lost foreground visibility during the session, so its timings are inconclusive.
- **Storage** is subject to browser quota and eviction. Keep backups. The sync server is a single-instance reference with application-supplied authentication. Public demos use local data.

## Contributing and automation

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, [AGENTS.md](AGENTS.md) for the repository map and [RELEASING.md](RELEASING.md) for artifact verification. Report vulnerabilities [privately](SECURITY.md).

For integrations, use the [agent index](https://jeanribeiro.dev/quarkstore/llms.txt), [complete Markdown](https://jeanribeiro.dev/quarkstore/llms-full.txt) or [JSON package catalog](https://jeanribeiro.dev/quarkstore/platform/packages.json). The catalog includes dependency ranges, entry points and SHA-256 digests.

## License

Original code is [MIT](LICENSE). The [Dexie fork](packages/dexie/NOTICE) uses Apache-2.0. The [idb declarations](packages/idb/UPSTREAM-LICENSE) retain ISC terms. See [codec notices](packages/wasm/LZ4-LICENSE) and each package's license files for details.
