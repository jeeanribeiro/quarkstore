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

A commit affecting up to 64 rows can update the shared result in memory. The query applies the changes in order and publishes once. Changes outside the current result can be skipped. Removing a row from a full page triggers a bounded reread before publishing. Larger batches, missed revisions and cross-context notifications trigger fresh reads. Cancellation suppresses stale results. The last subscriber releases the timers, channel and event handlers. An external writer should call `db.refresh('tasks')` after its transaction completes.

A commit does not restart a read that is already running. The query publishes that result and then reads once more. Before the next read it waits for as long as the last one took, because a read blocks writes to the same table. Frequent commits from another tab are combined this way, and the last one is always shown. Call `refresh()` to read immediately.

Use `getSnapshot()`, `getServerSnapshot()` and `listen(notify)` to build bindings. Snapshots contain data, loading and error. For optimistic UI, `await optimistic(() => { showDraft(); return undoDraft }, saveDraft)` rolls back the UI if saving rejects. Optimism never writes an unconfirmed row into the shared query.
