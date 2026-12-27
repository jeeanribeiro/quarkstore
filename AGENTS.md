# QuarkStore contributor instructions

This is an npm workspace. Use English for repository content, examples, documentation and public reports. Read the package README and tests for the affected entry point before changing behavior.

## Find the right surface

- `packages/db/src/index.ts` contains the native IndexedDB implementation. `relations.ts` holds `include` and `summary.ts` holds `summarize`, so an app that imports neither leaves both out of its bundle. The separate migration entry is in `packages/db/src/migrate.ts`. Keep the database independent of frameworks, Dexie, Wasm and HTTP.
- `packages/reactive` owns invalidation and subscriptions. React, Vue and Svelte bindings consume the same results.
- `packages/tanstack-db` turns the requests of TanStack DB into indexed reads. `request.ts` translates a request and `loader.ts` keeps its rows current. It takes both databases as peer dependencies.
- `packages/sync` includes a browser client and two Node-only servers, `server.ts` for SQLite and `postgres.ts` for Postgres. Both use the protocol in `service.ts`. Keep server imports off the client path. Preserve the transaction that records the outbox intent.
- `packages/core` is the string-key API. `packages/quarkstore` ships as `quarkstore-idb`. The distinct `packages/idb` ships as `@quarkstore/idb`. Read the localForage, idb-keyval and Dexie READMEs before changing compatibility behavior.
- `site/` contains VitePress source. Platform pages include the package READMEs. `scripts/platform-site.mjs` produces the catalog, archives and agent documentation at build time.
- `bench/db/` measures the typed DB. Compatibility benchmarks and upstream suites have separate runners under `bench/`.

## Preserve these contracts

1. Independent writes commit separately. Resolve write promises and notify observers only after commit. Preserve key order, duplicates, missing values and structured clone semantics.
2. Preserve database layouts, public entry points, SSR imports and declarations. Treat destructive migrations as explicit operations. Test upgrades and rollback against a copy.
3. Never mix historical samples with current results. Include slower workloads, engine, sample count and workload identity in performance reports. Use synthetic records and exclude private device URLs and credentials.
4. Keep public docs in English and support deployment both at the root and under `/quarkstore/`. Use `withBase` for site assets.
5. Keep generated bundles, caches, test credentials and local reports out of commits. Preserve third-party license files and notices.

## Validate a change

Use Node 22.15+ with npm, Rust and the wasm32-unknown-unknown target. Start with `npm ci`. Install Playwright browsers as described in [CONTRIBUTING.md](CONTRIBUTING.md).

| Change | Useful command |
| --- | --- |
| TypeScript or runtime | `npm run check`, `npm run build`, `npm test` |
| DB contract | `node scripts/check-db-api.mjs` after building. Review any diff before updating the baseline |
| Browser or site | `npm run docs:build` then `npm run test:web` |
| Package entry points | `npm run test:pack` after building |
| Complete release review | `npm run release:check` including dry runs |
| Recheck the public registry | `npm run release:verify` using the exact reviewed archives |

Use the smallest relevant test while iterating. Run the full verification for cross-package changes. Report any untested environments explicitly. Publishing is a separate maintainer operation described in [RELEASING.md](RELEASING.md).
