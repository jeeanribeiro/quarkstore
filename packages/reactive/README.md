# QuarkStore Reactive

[Documentation](https://jeanribeiro.dev/quarkstore/platform/reactive) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/reactive) · MIT

```sh
npm install @quarkstore/reactive @quarkstore/db
```

Keep query results on screen up to date. A small edit updates the list, its related rows or a total in memory, without another look at the rows that did not change. For React, Vue and Svelte, install their package instead. It includes this one.

```ts
import { live } from '@quarkstore/reactive'
import { db } from './workspace.js'

const open = db.tasks.where({ projectId: 'work', status: 'open' }).orderBy('updatedAt', 'desc')
const subscription = live(open.limit(50)).subscribe({
  next: (tasks) => console.log(tasks),
  error: console.error,
})
await db.tasks.update('a', { status: 'done' })
// When the view goes away
subscription.unsubscribe()
```

`workspace.js` is the [database of the DB guide](https://jeanribeiro.dev/quarkstore/platform/db#lists-with-several-conditions). Equal live queries on a database handle share their work and their data, so treat returned rows as read-only.

## Related rows

Pass the result of [`include`](https://jeanribeiro.dev/quarkstore/platform/db#related-rows) to `live`. The list follows the tasks and every table that it includes.

```ts
import { include, one, summarize } from '@quarkstore/db'

const board = include(team.tasks.where({ status: 'open' }).limit(50), {
  user: one(team.users, 'owner'),
})
const names = live(board).subscribe((tasks) => {
  for (const task of tasks) console.log(task.title, task.user?.name)
})
await team.users.update('ana', { name: 'Ana Lima' })
```

Only the objects that changed are new. A task whose owner was renamed is another object, and its neighbors are the same ones as before, so a framework renders one row.

## Totals

Pass a [summary](https://jeanribeiro.dev/quarkstore/platform/db#counts-sums-and-groups). Each commit adds or takes away its difference.

```ts
const totals = live(summarize(team.comments, { comments: 'count', votes: { sum: 'votes' } }))
const count = totals.subscribe((value) => console.log(value?.comments, value?.votes))
```

A summary starts as `undefined` and a list as an empty array. Both have `loading: true` until the first result.

## Computed values

For anything else, name the tables that can affect the answer and compute it from one read-only snapshot.

```ts
const summary = live(db, ['tasks', 'archive'], async (tx) => ({
  open: await tx.tasks.where({ status: 'open' }).count(),
  archived: await tx.archive.count(),
}))
const watching = summary.subscribe({ next: console.log, error: console.error })
await summary.refresh()
watching.unsubscribe()
```

A commit on a named table runs the function again. Only await operations on `tx`. Capture parameters before entering the callback. Failures reach the error handler and the next change retries the read.

Values use `Object.is` for repeat notifications. Equal primitives and the same object reference are suppressed. A newly created object publishes even when its fields are equal. Subscribers to the same computation share a read. Separate calls can capture different parameters, so keep the returned stream to share a computation.

Queries with the same table, conditions, functions and values share one result. A function counts as the same if its source and the values passed with it are the same. `live` throws if one of them cannot be compared, such as a bound function or an instance of a class without readable fields. Pass plain data instead.

## What a commit costs

| Change                                             | Lists                                        | Totals            |
| -------------------------------------------------- | -------------------------------------------- | ----------------- |
| Up to 64 rows written on this page                 | Updated in memory                            | Updated in memory |
| Up to 64 rows received by Sync on this page        | Updated in memory                            | Read again        |
| More rows, or a commit of another tab              | Read again                                   | Read again        |
| A row that leaves a full page                      | The page is read again, to find the next row |                   |
| A new row in a list with related rows              | Its related rows are read, and nothing else  |                   |
| The only row with the lowest or highest value goes |                                              | Read again        |

A write on this page that the result does not include costs nothing. Totals inside related rows follow the column for totals. A summary of a query with a `limit` is always read again. With live totals on the page, a small write also reads the rows that it replaces, because the total needs their old values.

A commit does not restart a read that is already running. The query publishes that result and then reads once more. Before the next read it waits for as long as the last one took, up to one second, because a read blocks writes to the same table. Frequent commits from another tab are combined this way, and the last one is always shown. Call `refresh()` to read immediately. An external writer should call `db.refresh('tasks')` after its transaction completes.

## Errors and subscribers

An error goes to the `error` handler of each subscriber, or to the console when there is none. The query keeps its last data and reads again after the next commit, or once the page returns to view or comes back online. A subscriber that throws does not affect the others. The last subscriber releases the timers, channel and event handlers. Stale results of a canceled read never arrive.

## Building a binding

Use `getSnapshot()`, `getServerSnapshot()` and `listen(notify)`. Snapshots contain data, loading and error. The same `Live` interface serves lists, totals and computed values.

`mutation(work)` returns a function to run and its state. For optimistic UI, `await optimistic(() => { showDraft(); return undoDraft }, saveDraft)` rolls back the UI if saving rejects. Optimism never writes an unconfirmed row into the shared query.
