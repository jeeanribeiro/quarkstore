# QuarkStore Vue

[Documentation](https://jeanribeiro.dev/quarkstore/platform/vue) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/vue) · MIT

```sh
npm install @quarkstore/vue @quarkstore/db vue
```

Use Vue 3.3 or newer. Call composables inside setup. Pass a getter when query parameters can change. Avoid deep proxies around database handles.

```ts
import { ref } from 'vue'
import { useQuery, useMutation, useSyncStatus } from '@quarkstore/vue'

const status = ref<'open' | 'done'>('open')
const { data, loading, error } = useQuery(() =>
  db.tasks.where({ status: status.value }).limit(50))
const save = useMutation((task: Task) => db.tasks.put(task))
const connection = useSyncStatus(sync)
```

Read query and mutation state through refs. Call `save.mutate(task)`. Sync status is an optional ref. The component scope releases active subscriptions. Server rendering leaves data empty and loading true.
