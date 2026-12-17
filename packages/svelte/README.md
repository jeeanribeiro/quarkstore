# QuarkStore Svelte

[Documentation](https://jeanribeiro.dev/quarkstore/platform/svelte) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/svelte) · MIT

```sh
npm install @quarkstore/svelte @quarkstore/db svelte
```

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
