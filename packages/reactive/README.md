# QuarkStore Reactive

[Documentation](https://jeanribeiro.dev/quarkstore/platform/reactive) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/reactive) · MIT

```sh
npm install @quarkstore/reactive @quarkstore/db
```

Subscribe to committed query results. Equivalent live queries on a database handle share work and data. Treat returned rows as read-only.

```ts
import { live, optimistic } from '@quarkstore/reactive'
const stream = live(query)
const sub = stream.subscribe({ next: render, error: showError })
await stream.refresh()
sub.unsubscribe()
```

A commit affecting up to 64 rows can update the shared result in memory. The query applies the changes in order and publishes once. Changes outside the current result can be skipped. Removing a row from a full page triggers a bounded reread before publishing. Larger batches, missed revisions and cross-context notifications trigger fresh reads. Cancellation suppresses stale results. An error goes to the `error` handler of each subscriber, or to the console when there is none. The query keeps its last data and reads again after the next commit, or once the page returns to view or comes back online. A subscriber that throws does not affect the others. The last subscriber releases the timers, channel and event handlers. An external writer should call `db.refresh('tasks')` after its transaction completes.

A commit does not restart a read that is already running. The query publishes that result and then reads once more. Before the next read it waits for as long as the last one took, because a read blocks writes to the same table. Frequent commits from another tab are combined this way, and the last one is always shown. Call `refresh()` to read immediately.

Use `getSnapshot()`, `getServerSnapshot()` and `listen(notify)` to build bindings. Snapshots contain data, loading and error. For optimistic UI, `await optimistic(() => { showDraft(); return undoDraft }, saveDraft)` rolls back the UI if saving rejects. Optimism never writes an unconfirmed row into the shared query.

## Live values

Use the database and the tables that can affect the answer. With the workspace database from the DB quick start, this example watches two counts in one read-only snapshot.

```ts
import { live } from '@quarkstore/reactive'
import { db } from './workspace.js'

const summary = live(db, ['tasks', 'archive'], async (tx) => ({
  open: await tx.tasks.where({ status: 'open' }).count(),
  archived: await tx.archive.count(),
}))
const subscription = summary.subscribe({ next: console.log, error: console.error })
await summary.refresh()
subscription.unsubscribe()
```

The same `Live` interface supports both forms. A computed value starts with `{ data: undefined, loading: true }`. A list starts with an empty array. A local or remote commit on a named table schedules another snapshot. Only await operations on `tx`. Capture parameters before entering the callback. Failures reach the error handler and the next change retries the read.

Values use `Object.is` for repeat notifications. Equal primitives and the same object reference are suppressed. A newly created object publishes even when its fields are equal. Subscribers to the same computation share a read. Separate calls can capture different parameters, so keep the returned stream to share a computation.
