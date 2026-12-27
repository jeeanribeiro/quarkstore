# Integrate with an agent

Start with the package that matches the application's storage model. Give your assistant the [documentation index](./llms.txt), the [complete Markdown reference](./llms-full.txt) or the [machine-readable catalog](./platform/packages.json). The catalog lists every package, export path, version, peer dependency, archive and digest.

## Upgrading

Use the [2.0 upgrade guide](./release-2-0.md). Move DB, Reactive, React, Vue, Svelte, Sync and DevTools to 2.0.1 together. Core, `quarkstore-idb` and the localForage and idb-keyval adapters move to 1.0.1. Wasm moves to 1.1.0. The idb and Dexie adapters remain at 1.0.0.

From 2.0.0 and 1.0.0 no code has to change. Handle a rejected write wherever the app stores a `File` or a `Blob`, because WebKit refuses both in private windows. If an app opened many localForage stores at once with 1.0.0, [copy back the values](https://github.com/jeeanribeiro/quarkstore/blob/main/packages/localforage/README.md#values-that-100-left-in-localstorage) that went to localStorage.

From 1.1.0, check these points. From 1.0, read the [1.1.0 guide](./release-1-1.md) first.

- Audit `update()` callbacks. Return `null` to delete a row. Returning `undefined` now skips the write.
- Review the Sync table list before startup. Writers upload existing untracked rows. Check conflicts even after a successful `flush()`.
- Prefer `include` and `summarize` to loops that read one row at a time. They run in one transaction and can be live.
- In `filter`, pass every outside value as an extra argument. A live query cannot see captured variables and would share a stale result.
- Save a row from `include` with `update(id, patch)`. A `put` would store its related rows inside it.
- Inspect `explain().requires` for fields that can be missing. Test a row without each optional field. Check ordering and restart pagination if the index changes.
- Keep seed migrations enabled on fresh databases unless the application explicitly opts out. Test upgrades that skip a schema version.
- Treat `flush()` errors as possible partial success. Preserve the complete conflict object, including `history`, and reread stale conflicts before asking the user to choose again.

## Choose the API first

Use `@quarkstore/db` for indexed queries and `@quarkstore/core` for string keys. The `quarkstore-idb/sync` entry signals local changes across tabs. The separate `@quarkstore/sync` package replicates DB records over HTTP. The similarly named `@quarkstore/idb` is the idb adapter.

For existing applications, [choose between keeping the original API and copying data to a new schema](./migration). Inspect existing code and stored data before changing imports.

## A prompt for a new app

```text
Use @quarkstore/db 2.0.1 for local storage. Define a typed table with
a primary key and an index for each filter. Check the query plan with
explain(). Keep the database handle stable and perform I/O on the client.
Show the schema, one write, a bounded read and tests for missing keys
and a failed transaction. Explain when to close the handle.
```

## Choose the right import

| Goal | Start with |
| --- | --- |
| Indexed rows, related rows, totals, migrations, backups | [@quarkstore/db](./platform/db) and its `/migrate` entry |
| Live lists, totals and computed values | [@quarkstore/reactive](./platform/reactive) |
| Framework bindings | [React](./platform/react), [Vue](./platform/vue), [Svelte](./platform/svelte) |
| Collections for TanStack DB | [@quarkstore/tanstack-db](./platform/tanstack-db) |
| HTTP replication, access rules and conflict handling | [@quarkstore/sync](./platform/sync) for clients, `/server` for SQLite and `/postgres` for Postgres on Node |
| Local diagnostics | [@quarkstore/devtools](./platform/devtools), loaded during development |
| Optional export compression | [@quarkstore/wasm](./platform/wasm) and `/frames` |
| String keys | [@quarkstore/core](./packages) or [quarkstore-idb](./guide) for cache and notifications |
| Existing storage API | [localForage or idb-keyval](./packages), [idb or Dexie](./databases) |

## Preserve data and behavior

1. Capture the existing origin, storage partition, driver, database version, object store, indexes and key type. Test a backup and restore with synthetic records before touching real data.
2. Keep independent writes independent. Use explicit transactions for all-or-nothing changes. Queue writes or await reads and writes on the supplied `tx`. Keep timers, network I/O and outer database calls outside the callback. Use `mode: 'readonly'` for a multi-table snapshot.
3. Prefer indexed, bounded queries. Use a cursor from the same query to continue paging. Request a scan only when the workload can tolerate one.
4. Verify a migration in a separate database. Compare keys, counts and representative values, including binary data and missing keys. Rehearse rollback before switching providers.
5. Test quota errors, aborted writes and reconnection in the target browser. Keep the original provider available until the switch is verified.

## Source changes

Follow [AGENTS.md](https://github.com/jeeanribeiro/quarkstore/blob/main/AGENTS.md) when contributing. The [public DB contract](https://github.com/jeeanribeiro/quarkstore/blob/main/tests/contracts/db.api.md) documents the type surface. See [performance evidence](./db-benchmarks) for the workloads behind published numbers.
