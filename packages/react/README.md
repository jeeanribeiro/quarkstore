# QuarkStore React

[Documentation](https://jeanribeiro.dev/quarkstore/platform/react) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/react) · MIT

```sh
npm install @quarkstore/react @quarkstore/db react
```

React 18 and 19 use the external store contract. Construct a stable database handle outside the component. Query parameters can change on each render. Server rendering starts with an empty loading snapshot.

```tsx
import { useQuery, useMutation, useSyncStatus } from '@quarkstore/react'

function Tasks({ status }) {
  const { data, loading, error } = useQuery(db.tasks.where({ status }).limit(50))
  const save = useMutation((task) => db.tasks.put(task))
  const connection = useSyncStatus(sync)
  if (error) return <p>{String(error)}</p>
  if (loading) return <p>Loading…</p>
  return (
    <section>
      {connection.pending} pending
      {data.map((task) => (
        <button
          key={task.id}
          disabled={save.loading}
          onClick={() => save.mutate({ ...task, status: 'done' })}
        >
          {task.title}
        </button>
      ))}
    </section>
  )
}
```

The sync hook is optional. A mutation exposes mutate, loading, data and error. Handle rejected mutation promises in your application.

## Optional filters and live values

With the database from the DB quick start, keep the last completed list visible while the filter changes. Omit `keepPrevious` to start each query with an empty list. Passing `false`, `null` or `undefined` returns an empty, idle list without subscribing. Always call the hook, including when there is no selection.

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

Include each captured parameter in the dependency list. `useLive` starts with `data: undefined`. With `keepPrevious`, a change to `id` keeps the previous count visible with `loading: true` until the new result arrives. By default the count resets to `undefined`.
