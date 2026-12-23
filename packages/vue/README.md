# QuarkStore Vue

[Documentation](https://jeanribeiro.dev/quarkstore/platform/vue) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/vue) · MIT

```sh
npm install @quarkstore/vue @quarkstore/db vue
```

Composables that show query results and keep them up to date. They work with Vue 3.3 or newer.

```ts
import { ref } from 'vue'
import { useMutation, useQuery } from '@quarkstore/vue'
import { db } from './workspace.js'

const status = ref<'open' | 'done'>('open')
const { data, loading, error } = useQuery(() =>
  db.tasks.where({ projectId: 'work', status: status.value }).limit(50),
)
const finish = useMutation((id: string) => db.tasks.update(id, { status: 'done' }))
```

`workspace.js` is the [database of the DB guide](https://jeanribeiro.dev/quarkstore/platform/db#lists-with-several-conditions). Call composables inside setup. Pass a getter when query parameters can change. Avoid deep proxies around database handles.

Query and mutation states are refs. Call `finish.mutate(task.id)`. With [Sync](https://jeanribeiro.dev/quarkstore/platform/sync), `useSyncStatus(sync)` returns a ref with its status, such as the number of `pending` edits. The component scope releases active subscriptions. Server rendering leaves data empty and loading true.

## Related rows and totals

Pass [`include`](https://jeanribeiro.dev/quarkstore/platform/db#related-rows) to `useQuery` and a [summary](https://jeanribeiro.dev/quarkstore/platform/db#counts-sums-and-groups) to `useLive`.

```ts
import { include, one, summarize } from '@quarkstore/db'
import { useLive, useQuery } from '@quarkstore/vue'

const board = useQuery(
  include(team.tasks.where({ status: 'open' }).limit(50), { user: one(team.users, 'owner') }),
)
const totals = useLive(summarize(team.tasks, { tasks: 'count' }, { by: 'status' }))
```

`totals.data.value` is `undefined` until the first result. A change replaces only the objects that it affects.

## Saving reactive objects

Browsers cannot store the proxies that `reactive()` and `ref()` create. Pass the original object instead.

```ts
import { reactive, toRaw } from 'vue'

const draft = reactive({ id: crypto.randomUUID(), title: '', tags: [] as string[] })
await db.tasks.put(toRaw(draft))
await db.tasks.put({ ...toRaw(draft), title: 'Copy' })
```

`{ ...draft }` is not enough, because its nested objects and arrays are still proxies. The write then rejects with a `DataCloneError` that names the table and the field. Rows from `useQuery` and `useLive` are plain objects and need no conversion.

## Optional filters and live values

In setup, read reactive parameters in the getter so Vue can track them. The read callback runs later, after dependency tracking.

```ts
import { ref } from 'vue'
import { useQuery, useLive } from '@quarkstore/vue'
import { live } from '@quarkstore/reactive'
import { db } from './workspace.js'

const selected = ref<string | null>('work')
const rows = useQuery(
  () => {
    const projectId = selected.value
    return projectId === null ? null : db.tasks.where({ projectId })
  },
  { keepPrevious: true },
)
const count = useLive(
  () => {
    const projectId = selected.value
    return live(db, ['tasks'], (tx) => (projectId === null ? 0 : tx.tasks.where({ projectId }).count()))
  },
  { keepPrevious: true },
)
```

For both `useLive` and `useQuery`, Vue tracks only refs read synchronously in the getter, so reading `selected.value` for the first time inside the later computation will miss selection changes.

Read `rows.data.value` and `count.data.value` in script. The count starts as `undefined`. When the filter changes, `keepPrevious` retains the previous rows and count while each new result loads. By default the list clears and the count resets to `undefined`. A query of `false`, `null` or `undefined` is idle with an empty list and no subscription.
