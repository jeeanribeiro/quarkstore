# @quarkstore/dexie

Local preview · 1.0.0-alpha.4 · Apache-2.0 · Zero runtime dependencies

A modified modern build of [Dexie 4.4.7](https://github.com/dexie/Dexie.js/tree/v4.4.7). The upstream implementation and declarations remain the basis of this package. See LICENSE and NOTICE for attribution. QuarkStore builds against a pinned source map and adds a guarded path for primary-key `anyOf(...).toArray()` queries. It retains native schema handling, transaction context, hooks and live queries.

```ts
import Dexie, { type Table } from '@quarkstore/dexie'

const db = new Dexie('notes-demo')
db.version(1).stores({ notes: 'id,title' })
const notes: Table<{ id: number; title: string }, number> = db.table('notes')
try {
  await notes.bulkPut([{ id: 1, title: 'First entry' }])
  console.log(await notes.where('id').anyOf(1, 2).toArray())
} finally {
  db.close()
}
```

Keep the original origin, database name, schema declarations and migration functions. Test against a restorable copy and reopen it with the previous provider before making any deployment decision. Avoid mixing providers for application plugins or transactions. The preview uses its own singleton shared by its ESM and CommonJS builds. It targets modern browsers and the public Dexie 4.4.7 main API. The Dexie Cloud service, its protocol and third-party extensions have separate compatibility requirements.

The optimized read path verifies the stored keys before fetching a range of values. A sparse lookup can use point requests or the existing cursor implementation. A single-key update on an inline numeric or string primary key can reuse one immutable read to determine existence and obtain the current value. Dexie's mutation logic, update hooks, error aggregation and commit handling still run. Queries with custom middleware, table extensions, filters or secondary indexes and explicit write transactions retain the original path. A canceled live query cannot replace a more recent cached value. The connection tracker removes dead references before evicting older entries, including when a new handle sets a lower limit. Eviction from the tracker leaves caller-owned handles usable. See DATABASE-VERIFICATION.md in the QuarkStore workspace for results and limitations.
