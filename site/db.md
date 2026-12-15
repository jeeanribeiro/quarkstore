<script setup>
import {withBase} from 'vitepress'
import DatabaseLab from './.vitepress/theme/DatabaseLab.vue'
</script>

# QuarkStore DB

**Developer preview · 0.1.0-alpha.1** · For new JavaScript and TypeScript projects.

Define your schema, query an index and receive a complete page after the next commit. IndexedDB owns the records. You choose which integrations to load. Existing projects can keep using the [compatibility packages](./packages).

<div class="db-actions">
<a :href="withBase('/studio/vanilla.html')">Open the playground ↗</a>
<a :href="withBase('/studio/migrate.html')">Rehearse a migration ↗</a>
<a :href="withBase('/studio/conflict.html')">Resolve a conflict ↗</a>
</div>

## Try it locally

Download the archives below into one directory and install them together. The preview is distributed here as local files. Verify the matching SHA-256 checksums before installing.

```sh
npm install ./quarkstore-db-0.1.0-alpha.1.tgz
```

For React, Vue or Svelte, install the framework in your application and include the reactive package and the chosen adapter in the same command.

```sh
npm install ./quarkstore-db-0.1.0-alpha.1.tgz ./quarkstore-reactive-0.1.0-alpha.1.tgz ./quarkstore-react-0.1.0-alpha.1.tgz
```

<DatabaseLab panel="archives" />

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

The public examples use local storage. The conflict exercise simulates two devices locally with the real merge function. For the HTTP and SQLite example, clone the [development branch](https://github.com/jeeanribeiro/quarkstore/tree/feat/scoped-packages), install Node 22.15 or newer and Rust with the wasm32-unknown-unknown target, then run these commands.

```sh
npm ci
npm run build
npm run wasm:build
npm run examples
```

Open the Svelte example at [127.0.0.1:4391](http://127.0.0.1:4391/svelte.html) in two browser profiles. Add a task and let both clients receive it. Disconnect one profile, edit the same title on each side and reconnect. Choose a version or combine both titles. The demo credential expires in an hour.

## Adoption status

The preview meets the current bundle budgets. Broader performance and physical-device qualification are still in progress. Test your own workload and keep an independent backup. [Inspect the measured results and limits](./db-benchmarks).

<style>
.db-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(195px,100%),1fr));gap:10px;margin:20px 0}.db-actions a{padding:16px;border:1px solid var(--vp-c-divider);background:var(--vp-c-bg-soft);border-radius:12px;font-weight:600;text-decoration:none!important}.db-actions a:hover{border-color:var(--vp-c-brand-1)}
</style>
