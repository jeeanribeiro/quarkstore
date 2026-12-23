# QuarkStore React

[Documentation](https://jeanribeiro.dev/quarkstore/platform/react) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/react) · MIT

```sh
npm install @quarkstore/react @quarkstore/db react
```

Hooks that show query results and keep them up to date. They work with React 18 and 19.

```tsx
import { useMutation, useQuery } from '@quarkstore/react'
import { db } from './workspace.js'

function Tasks({ status }: { status: 'open' | 'done' }) {
  const { data, loading, error } = useQuery(db.tasks.where({ projectId: 'work', status }).limit(50))
  const finish = useMutation((id: string) => db.tasks.update(id, { status: 'done' }))
  if (error) return <p>{String(error)}</p>
  if (loading) return <p>Loading…</p>
  return data.map((task) => (
    <button key={task.id} disabled={finish.loading} onClick={() => finish.mutate(task.id)}>
      {task.title}
    </button>
  ))
}
```

`workspace.js` is the [database of the DB guide](https://jeanribeiro.dev/quarkstore/platform/db#lists-with-several-conditions). Create the database outside the component. The query can change on each render, and needs neither `useMemo` nor a dependency list. Server rendering starts with an empty loading snapshot.

A mutation exposes `mutate`, `loading`, `data` and `error`. Handle rejected mutation promises in your application. With [Sync](https://jeanribeiro.dev/quarkstore/platform/sync), `useSyncStatus(sync)` returns its status, such as the number of `pending` edits.

## Related rows and totals

Pass [`include`](https://jeanribeiro.dev/quarkstore/platform/db#related-rows) to `useQuery` and a [summary](https://jeanribeiro.dev/quarkstore/platform/db#counts-sums-and-groups) to `useLive`. Neither needs a dependency list.

```tsx
import { include, one, summarize } from '@quarkstore/db'
import { useLive, useQuery } from '@quarkstore/react'

function Board() {
  const tasks = useQuery(
    include(team.tasks.where({ status: 'open' }).limit(50), { user: one(team.users, 'owner') }),
  )
  const totals = useLive(summarize(team.tasks, { tasks: 'count' }, { by: 'status' }))
  return (
    <section>
      <p>{totals.data?.map((group) => `${group.tasks} ${group.status}`).join(', ')}</p>
      {tasks.data.map((task) => (
        <p key={task.id}>
          {task.title} {task.user?.name}
        </p>
      ))}
    </section>
  )
}
```

A change replaces only the objects that it affects. A row component inside `memo` then renders again for its own changes only.

## Optional filters and live values

Keep the last completed list visible while the filter changes. Omit `keepPrevious` to start each query with an empty list. Passing `false`, `null` or `undefined` returns an empty, idle list without subscribing. Always call the hook, including when there is no selection.

```tsx
import { useQuery, useLive } from '@quarkstore/react'
import { live } from '@quarkstore/reactive'
import { db } from './workspace.js'

function Project({ id }: { id: string | null }) {
  const rows = useQuery(id === null ? null : db.tasks.where({ projectId: id }), {
    keepPrevious: true,
  })
  const count = useLive(
    () => live(db, ['tasks'], (tx) => (id === null ? 0 : tx.tasks.where({ projectId: id }).count())),
    [id],
    { keepPrevious: true },
  )
  return (
    <section aria-busy={rows.loading}>
      <p>{count.data ?? 'Loading'}</p>
      {rows.data.map((task) => (
        <p key={task.id}>{task.title}</p>
      ))}
    </section>
  )
}
```

This computes a value from a read-only snapshot. Include each captured parameter in the dependency list. `useLive` starts with `data: undefined`. With `keepPrevious`, a change to `id` keeps the previous count visible with `loading: true` until the new result arrives. By default the count resets to `undefined`.
