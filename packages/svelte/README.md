# QuarkStore Svelte

`@quarkstore/svelte` · 0.1.0-alpha.1 · MIT · [Installation and local archives](https://jeanribeiro.dev/quarkstore/db)

Use Svelte 5 stores with direct queries or a readable store of queries.

```svelte
<script>
  import { createQuery, createMutation, createSyncStatus } from '@quarkstore/svelte'
  const rows = createQuery(db.tasks.where({ status: 'open' }).limit(50))
  const save = createMutation(task => db.tasks.put(task))
  const connection = createSyncStatus(sync)
</script>

<p>{$connection.pending} pending</p>
{#each $rows.data as task (task.id)}
  <button onclick={() => save.mutate({ ...task, status: 'done' })}>{task.title}</button>
{/each}
```

The last unsubscribe releases the query. Read loading and error from the query or mutation store. The optional connection store reflects the sync client's status. Server rendering uses the loading snapshot.
