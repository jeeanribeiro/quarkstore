# @quarkstore/core

[Documentation](https://jeanribeiro.dev/quarkstore/) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/core) · MIT

```sh
npm install @quarkstore/core
```

Typed storage for string keys. The defaults are `quarkstore` for the database and `kv` for the object store. Use the original names if you already store data in the quarkstore-idb core.

```ts
import { createStore } from '@quarkstore/core'

const db = createStore<{ visits: number, draft: string }>({ name: 'notebook' })
try {
  await db.set('draft', 'Hello')
  await db.update('visits', n => (n ?? 0) + 1)
  console.log(await db.getMany(['draft', 'visits']))
} finally {
  db.close()
}
```

Each write gets its own transaction by default. Explicit `setMany` and `deleteMany` are atomic. Use `batching: 'atomic'` only when one invalid value may roll back adjacent writes. See the [core API](https://jeanribeiro.dev/quarkstore/api) for the shared key-value methods. The cache, sync and devtools imports remain in the separate `quarkstore-idb` package.

Use a modern browser or worker with IndexedDB. Imports are safe during server rendering. Only access the database on the client.
