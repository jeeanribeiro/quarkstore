# @quarkstore/core

Local preview · 1.0.0-alpha.3 · MIT · No runtime dependencies

Typed storage for string keys. The defaults are `quarkstore` for the database and `kv` for the object store. Use the original names if you already store data in the QuarkStore RC4 core.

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

Each write gets its own transaction by default. Explicit `setMany` and `deleteMany` are atomic. Use `batching: 'atomic'` only when one invalid value may roll back adjacent writes. See the [core API](https://jeanribeiro.dev/quarkstore/api) for the shared RC4 methods. The cache, sync and devtools imports remain in the separate RC4 archive.

## Install from a local archive

From the [QuarkStore repository](https://github.com/jeeanribeiro/quarkstore), run `npm ci`, `npm run build` and `npm run test:pack`. Copy `artifacts/quarkstore-core-1.0.0-alpha.3.tgz` and its SHA-256 file to your app. Check the digest before installing.

```sh
npm install ./quarkstore-core-1.0.0-alpha.3.tgz
```

Use a modern browser or worker with IndexedDB. Imports are safe during server rendering. Only access the database on the client.
