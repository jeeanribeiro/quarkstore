# QuarkStore Svelte

[Documentation](https://jeanribeiro.dev/quarkstore/platform/svelte) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/svelte) · MIT

```sh
npm install @quarkstore/svelte @quarkstore/db svelte
```

Stores that show query results and keep them up to date. They work with Svelte 5.

```svelte
<script>
  import { createMutation, createQuery } from '@quarkstore/svelte'
  import { db } from './workspace.js'

  const rows = createQuery(db.tasks.where({ projectId: 'work', status: 'open' }).limit(50))
  const finish = createMutation(id => db.tasks.update(id, { status: 'done' }))
</script>

{#each $rows.data as task (task.id)}
  <button onclick={() => finish.mutate(task.id)}>{task.title}</button>
{/each}
```

`workspace.js` is the [database of the DB guide](https://jeanribeiro.dev/quarkstore/platform/db#lists-with-several-conditions). Read `loading` and `error` from the query or mutation store. The last unsubscribe releases the query. With [Sync](https://jeanribeiro.dev/quarkstore/platform/sync), `createSyncStatus(sync)` is a store with its status, such as the number of `pending` edits. Server rendering uses the loading snapshot.

## Related rows and totals

Pass [`include`](https://jeanribeiro.dev/quarkstore/platform/db#related-rows) to `createQuery` and a [summary](https://jeanribeiro.dev/quarkstore/platform/db#counts-sums-and-groups) to `useLive`.

```svelte
<script>
  import { include, one, summarize } from '@quarkstore/db'
  import { createQuery, useLive } from '@quarkstore/svelte'

  const board = createQuery(
    include(team.tasks.where({ status: 'open' }).limit(50), { user: one(team.users, 'owner') })
  )
  const totals = useLive(summarize(team.tasks, { tasks: 'count' }, { by: 'status' }))
</script>

{#each $totals.data ?? [] as group (group.status)}
  <p>{group.tasks} {group.status}</p>
{/each}
{#each $board.data as task (task.id)}
  <p>{task.title} {task.user?.name}</p>
{/each}
```

A change replaces only the objects that it affects.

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

Use a derived store to capture each selected value before the read callback runs.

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

`useQuery` is an alias for `createQuery`. By default changing the query clears the list. With `keepPrevious`, the previous rows remain visible while loading. A query of `false`, `null` or `undefined` is idle with an empty list and no query subscription. `useLive` also accepts a single live computation or a summary. Its initial data is `undefined`. When the selection changes, `keepPrevious` retains the last count with `loading: true` until the new count arrives. By default the count resets to `undefined`.
