<script setup>
import {withBase} from 'vitepress'
import DatabaseLab from './.vitepress/theme/DatabaseLab.vue'
</script>

# QuarkStore DB

**Version 1.0.0** · For new JavaScript and TypeScript projects.

Define your schema, query an index and receive a complete page after the next commit. IndexedDB owns the records. You choose which integrations to load. Existing projects can keep using the [compatibility packages](./packages).

<div class="db-actions">
<a :href="withBase('/studio/vanilla.html')">Open the playground ↗</a>
<a :href="withBase('/studio/migrate.html')">Rehearse a migration ↗</a>
<a :href="withBase('/studio/conflict.html')">Resolve a conflict ↗</a>
</div>

## Install

```sh
npm install @quarkstore/db
```

DB has zero runtime dependencies. Use it directly in a browser or worker. In a server-rendered application, run database operations on the client. Add only the bindings you use.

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

```sh [Vanilla JS]
npm install @quarkstore/db @quarkstore/reactive
```

:::

## Start with an index

```ts
import { database, table } from '@quarkstore/db'

type Note = { id: number, topic: string, title: string }
const db = database('notes', {
  version: 1,
  tables: { notes: table<Note>().primaryKey('id').index('topic') }
})

await db.notes.put({ id: 1, topic: 'work', title: 'Test offline' })
const page = db.notes.where({ topic: 'work' }).limit(50)
console.log(page.explain(), await page.toArray())
```

## Explore the platform

| Package | Guide |
| --- | --- |
| [DB](./platform/db) | Tables, typed queries, transactions, migrations and backups |
| [Reactive](./platform/reactive) | Committed results, shared subscriptions and manual refresh |
| [React](./platform/react) | Query, mutation and connection hooks |
| [Vue](./platform/vue) | Parameterized queries with refs |
| [Svelte](./platform/svelte) | Readable stores and mutations |
| [Wasm](./platform/wasm) | Optional worker compression |
| [Sync](./platform/sync) | Offline changes, attachments, SQLite and Docker |
| [DevTools](./platform/devtools) | Inspect queries and export diagnostics |

## Run an application

<div class="db-actions">
<a :href="withBase('/studio/react.html')">React · Kanban ↗</a>
<a :href="withBase('/studio/vue.html')">Vue · Document library ↗</a>
<a :href="withBase('/studio/svelte.html')">Svelte · Tasks ↗</a>
<a :href="withBase('/studio/vanilla.html')">JavaScript · Inspector ↗</a>
</div>

The public examples use local storage. The conflict exercise simulates two devices locally with the real merge function. For the HTTP and SQLite example, clone the [repository](https://github.com/jeeanribeiro/quarkstore), install Node 22.15 or newer and Rust with the wasm32-unknown-unknown target, then run these commands.

```sh
npm ci
npm run build
npm run wasm:build
npm run examples
```

Open the Svelte example at [127.0.0.1:4391](http://127.0.0.1:4391/svelte.html) in two browser profiles. Add a task and let both clients receive it. Disconnect one profile, edit the same title on each side and reconnect. Choose a version or combine both titles. The demo credential expires in an hour.

## Adoption status

The database and live query bundles meet their size targets. Latency varies by engine and workload. Test your own workload and keep an independent backup. [Inspect the measured results and limits](./db-benchmarks).

## Offline installation

Download the packages you need, verify the SHA-256 digests and install the archives together. Include DB for its adapters and Reactive for UI bindings. Frameworks and third-party dependencies must also be available locally.

<DatabaseLab panel="archives" />

<style>
.db-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(195px,100%),1fr));gap:10px;margin:20px 0}.db-actions a{padding:16px;border:1px solid var(--vp-c-divider);background:var(--vp-c-bg-soft);border-radius:12px;font-weight:600;text-decoration:none!important}.db-actions a:hover{border-color:var(--vp-c-brand-1)}
</style>
