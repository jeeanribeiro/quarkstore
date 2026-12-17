<script setup>
import IndexComparison from './.vitepress/theme/IndexComparison.vue'
</script>

# QuarkStore 1.1.0

December 17, 2026 · [GitHub release](https://github.com/jeeanribeiro/quarkstore/releases/tag/v1.1.0) · [Verification report](https://github.com/jeeanribeiro/quarkstore/blob/main/VERIFICATION.md#platform-110)

An open task should appear in your task list even if it has no due date. Version 1.1.0 fixes a case where the query planner could miss that task. It also keeps live views updating during frequent writes and helps devices recover offline edits after you restore a sync server.

## Upgrade from 1.0

Update the packages your app already uses. **DB, Reactive, React, Vue, Svelte, Sync and DevTools** now use 1.1.0. The bindings and DevTools pick up the new DB and Reactive implementations through their dependencies.

```sh
npm install @quarkstore/db@1.1.0
```

For a React app that already uses DB and the React hooks, update both together.

```sh
npm install @quarkstore/db@1.1.0 @quarkstore/react@1.1.0
```

Core, Wasm, `quarkstore-idb` and the localForage, idb-keyval, idb and Dexie adapters stay at 1.0.0. See the [package catalog](./platform/packages.json) for exact versions and dependencies.

## Why a query could miss a task

Suppose you have two open tasks. Only one has a due date. IndexedDB omits the other task from a compound index on `[status, due]`. If you also have a `status` index, DB now prefers that exact match for a status-only query, even when you declared the compound index first.

<IndexComparison />

```js
const open = db.tasks.where({ status: 'open' })
const { index, requires } = open.explain()
console.log(index, requires) // 'status', [] with the exact index
```

With only the compound index, `requires` contains `'due'`. That field must have a valid index key for the row to appear. If you need every open task, add a separate `.index('status')` and increase the database schema version. The package update alone does not require a schema change.

**Check ordering and pagination.** An index change can change the order of rows. Specify `orderBy` when order matters and restart pagination after changing the plan. Ordering by `due` still requires a due date. [Read the DB reference](./platform/db).

## What happens when a device skips a version?

A device going from schema 1 to 3 now finishes migration 2 before starting migration 3. Keep both functions in the application. Older stores remain available for copying until the migrations finish. A dropped unique index and a table whose primary key changes are exceptions. Copy data to a differently named table before replacing a primary key.

Fresh databases still run all configured migrations by default, including seed inserts. Set `migrateOnCreate: false` only when those migrations read obsolete stores and you initialize fresh data separately. Test both a clean install and an upgrade on a backup.

## Live queries during frequent writes

Previously, writes from another tab could keep a running read from ever reaching a subscriber. [Reactive](./platform/reactive) now publishes the completed result, combines pending changes and schedules a follow-up read. The pause before the next read gives writes a chance to commit. Use `refresh()` if you need an immediate reread.

## Recover offline changes

[Sync](./platform/sync) now confirms successful writes together and keeps edits made while the request was in flight. If `flush()` rejects, other documents may already have synced.

| What you see | What to do |
| --- | --- |
| A queued document exceeds the request limit | Reduce its size or move binary data to an attachment. Retry the remaining changes. |
| The server lacks a referenced attachment | Upload the original bytes again before retrying. |
| Two records need the same unique value | Review both keys. Change the value or choose a merged document. Choosing a null local version deletes the remote row. |
| A conflict changed while someone reviewed it | Fetch `sync.conflicts()` again. Show the current versions and pass the full conflict object to `resolve`, including its history ID. |

### Restoring the SQLite server

1. Back up the server and test recovery in a separate location. The updated server adds a `histories` table. Upgrade both the server and clients to detect restores reliably.
2. Restore offline to a new destination using the CLI restore command or `restoreBackup`. Copying the SQLite file in place can leave the old history ID intact.
3. Reconnect a test client. A changed history during a sync cycle produces HTTP 412. Start a fresh session. Devices can send missing rows back and flag concurrent edits or deletions for review.
4. Check the queue, attachments and conflicts before switching traffic. A deleted document is represented by `null`. Choosing it propagates the deletion.

[Review the sync protocol](./platform/sync#protocol-v1) · [Try the local conflict demo](./studio/conflict.html)

## Measurements and downloads

In 100 paired Chromium runs on Linux with a local SQLite server, the median time to sync 50 queued rows fell from 135.5 to 113.9 ms. On Windows, median time fell from 197.3 to 167.6 ms and p95 conflict handling rose from 49.5 to 53.7 ms. [See sizes, test conditions and limits](./db-benchmarks).

[Download all package archives](https://github.com/jeeanribeiro/quarkstore/releases/tag/v1.1.0) or use the [version manifest](https://github.com/jeeanribeiro/quarkstore/releases/download/v1.1.0/release.json) and [SHA-256 checksums](https://github.com/jeeanribeiro/quarkstore/releases/download/v1.1.0/SHA256SUMS) to verify a download.
