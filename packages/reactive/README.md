# QuarkStore Reactive

`@quarkstore/reactive` · 0.1.0-alpha.1 · MIT · [Installation and local archives](https://jeanribeiro.dev/quarkstore/db)

Subscribe to committed query results. Equivalent live queries on a database handle share work and data. Treat returned rows as read-only.

```ts
import { live, optimistic } from '@quarkstore/reactive'
const stream = live(query)
const sub = stream.subscribe({ next: render, error: showError })
await stream.refresh()
sub.unsubscribe()
```

A change outside the current result can be skipped. A single matching edit can be applied in memory. Removing a row from a full page triggers a bounded reread before publishing. Bulk changes, missed revisions and cross-context notifications trigger fresh reads. Cancellation suppresses stale results. The last subscriber releases the timer, channel and event handlers. An external writer should call `db.refresh('tasks')` after its transaction completes.

Use `getSnapshot()`, `getServerSnapshot()` and `listen(notify)` to build bindings. Snapshots contain data, loading and error. For optimistic UI, `await optimistic(() => { showDraft(); return undoDraft }, saveDraft)` rolls back the UI if saving rejects. Optimism never writes an unconfirmed row into the shared query.
