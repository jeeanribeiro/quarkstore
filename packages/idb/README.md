# @quarkstore/idb

[Documentation](https://jeanribeiro.dev/quarkstore/) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/idb) · (MIT AND ISC)

```sh
npm install @quarkstore/idb
```

An implementation of the [idb 8.0.4](https://github.com/jakearchibald/idb/tree/v8.0.4) main entry point for modern IndexedDB. The JavaScript runtime implements `openDB`, `deleteDB`, `wrap` and `unwrap`, including database shortcuts, indexes, transactions, cursors and async iteration. The published TypeScript declarations from idb are retained under the ISC notice in UPSTREAM-LICENSE.

```ts
import { openDB, type DBSchema } from '@quarkstore/idb'

interface Notes extends DBSchema {
  notes: { key: string; value: { title: string } }
}

const db = await openDB<Notes>('notes-demo', 1, {
  upgrade(db) { db.createObjectStore('notes') },
})
try {
  await db.put('notes', { title: 'First entry' }, 'a')
  console.log(await db.get('notes', 'a'))
} finally {
  db.close()
}
```

When migrating, preserve the existing schema, version, origin and upgrade callback. Back up first. Replace the package import in a test checkout and keep the same library instance for wrapping and unwrapping handles. Explicit transactions retain their lifetime and `tx.done`. Only one-shot database write shortcuts request an early commit when the engine supports it.

The tarball contains ESM, CommonJS, TypeScript and a browser global at `build/umd.js`. The supported target is the public main API. Run your own integration checks before switching. See DATABASE-VERIFICATION.md in the QuarkStore workspace for original test results and application measurements.
