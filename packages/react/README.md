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
  const save = useMutation(task => db.tasks.put(task))
  const connection = useSyncStatus(sync)
  if (error) return <p>{String(error)}</p>
  if (loading) return <p>Loading…</p>
  return <section>{connection.pending} pending
    {data.map(task => <button key={task.id} disabled={save.loading}
      onClick={() => save.mutate({ ...task, status: 'done' })}>{task.title}</button>)}
  </section>
}
```

The sync hook is optional. A mutation exposes mutate, loading, data and error. Handle rejected mutation promises in your application.
