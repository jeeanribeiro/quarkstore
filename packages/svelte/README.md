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

## Saving state

Browsers cannot store the proxies that `$state` creates. Pass a snapshot instead.

```svelte
<script>
  let draft = $state({ id: crypto.randomUUID(), title: '', tags: [] })
  const save = () => db.tasks.put($state.snapshot(draft))
</script>
```

`{ ...draft }` is not enough, because its nested objects and arrays are still proxies. The write then rejects with a `DataCloneError` that names the table and the field. Rows from `createQuery` and `useLive` are plain objects and need no conversion.

## Optional filters and live values

Use a derived store to capture each selected value before the read callback runs. This example uses the database from the DB quick start.

```svelte
<script>
  import { derived, writable } from 'svelte/store'
  import { useQuery, useLive } from '@quarkstore/svelte'
  import { live } from '@quarkstore/reactive'
  import { db } from './workspace.js'

  const selected = writable('work')
  const queries = derived(selected, projectId => projectId ? db.tasks.where({ projectId }) : null)
  const rows = useQuery(queries, { keepPrevious: true })
  const count = useLive(derived(selected, projectId =>
    live(db, ['tasks'], tx => projectId ? tx.tasks.where({ projectId }).count() : 0)
  ), { keepPrevious: true })
</script>

<input bind:value={$selected} />
<p aria-busy={$rows.loading}>{$rows.data.length} shown of {$count.data ?? '…'}</p>
```

`useQuery` is an alias for `createQuery`. By default changing the query clears the list. With `keepPrevious`, the previous rows remain visible while loading. A query of `false`, `null` or `undefined` is idle with an empty list and no query subscription. `useLive` also accepts a single live computation. Its initial data is `undefined`. When the selection changes, `keepPrevious` retains the last count with `loading: true` until the new count arrives. By default the count resets to `undefined`.
