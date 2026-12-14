# Working on QuarkStore

Please write issues and pull requests in English. Start with a small reproduction using synthetic values. Include the package and browser versions, operating system, the order of operations and whether batching was enabled. For suspected vulnerabilities, follow [SECURITY.md](SECURITY.md).

Fork the repository, branch from `main` and keep each pull request focused. Add a regression test for the behavior you changed. Explain any changes to transaction boundaries, disk format, compatibility or bundle size. Update the documentation when user-facing behavior changes. Please keep generated benchmark archives out of unrelated changes.

## Local checks

Use Node 22.12+ and npm. Run `npm ci` and `npx playwright install --with-deps chromium firefox webkit`. On Windows omit `--with-deps`. Run `npm run verify` before submitting changes. The pack test builds a real tarball, installs it offline into a separate temporary consumer and checks ESM, CommonJS and TypeScript. Use `npm run docs:dev` after the first build and pack check.

CI runs the browser suite on Linux, Windows and macOS. Linux also checks the GitHub Pages path using `QUARKSTORE_BASE=/quarkstore/`. To reproduce that layout, set this environment variable before running `npm run verify`. WebKit under Playwright and Safari on real Apple devices are tracked separately. See the [lab guide](lab/README.md) for the optional Rust toolchain, phone checks and larger suites.

## Scoped packages

See the [roadmap](ROADMAP.md) and [preview guide](site/packages.md). The core shares RC4 source. Each migration package has its own driver and build entry point. Keep native idb-keyval keys and each original storage layout intact. Run `npm run test:pack` for each package in isolation and follow the [upstream test instructions](RELEASING.md#compatibility-checks) before proposing a migration.

For idb and Dexie, see the [compatibility and benchmark harness](bench/advanced/README.md). The build retains upstream type declarations and notices. Dexie is an attributed modified build. Keep its source map digest pinned and review changes to the source transformation whenever upgrading.

## Invariants

- Keep entry points independently importable and free of runtime dependencies. No browser globals during import. No network access in the library.
- Settle writes on transaction completion. Reject on abort. Keep automatic atomic grouping opt-in. Keep normal and compatibility data raw and separate from all eviction policies.
- Include regressions for interactions across stores and connections. Protect existing localForage records and version upgrades. Test both read directions against the real pinned package.
- Instrument only local aggregate metrics. Keep pasted migration samples local. Browser tests must use isolated databases.

## Benchmarks and gates

On manual dispatch, select `scoped` for an additional Linux job that runs the full optional Wasm round trips and the JupyterLite, Excalidraw, tldraw, Workbox, LobeChat and Vue module comparisons in sequence. It does not change the scheduled run.

The [benchmark workflow](https://github.com/jeeanribeiro/quarkstore/actions/workflows/benchmarks.yml) runs on Mondays and on manual dispatch. After building, use `npm run bench:primary` to reproduce its nine-method comparison. Save the three `primary-*.json` files alongside `primary-results.csv`. Check the distributions before interpreting a ratio. On slower Windows WebKit machines, use `npm run bench -- --primary webkit --compact-webkit` for 100 records. That profile only provides exploratory data.

Use `npm run bench:archive` only to intentionally refresh the reviewed RC4 charts from the three local primary files. It verifies release, bundle hash, methods, sample counts and durations. A release gate can be invoked separately with `node scripts/report.mjs --primary --gate`. CI uploads raw samples separately so that noisy shared runners cannot automatically rewrite the website's reference results.

After `npm run build`, run `npm run bench` on an idle machine. Select engines with positional arguments, e.g. `npm run bench -- firefox`. Use `--quick` for a smoke run, `--standard` for the matrix through 1,000 items, `--append-large` to append the 10,000-record run to existing measurements from the same build and environment. `--stress` tests 10,000 simultaneous requests including independent writes and may be very slow. The shorter Windows WebKit profile is available with `npm run bench -- webkit --compact-webkit`. It remains exploratory. Never substitute synthetic samples. Review raw data in `artifacts/matrix` and run `node scripts/report.mjs --gate`.

The main workload is 1,000 concurrent writes with 512 ASCII characters per value. For stable release check the median across 15 runs following two warm-ups. Targets for each engine are at least 3× lower time in auto mode than stock localForage, and explicit setMany time at most 1.25× idb-keyval setMany. Document outliers, failures and differences in rollback behavior. A smoke run is not a performance gate.

## Release process

Follow [RELEASING.md](RELEASING.md) for a candidate. For stable releases, also complete the following checks.

1. Verify the package name, owner permissions, source and distribution licenses, and release notes. Align the version in package metadata, docs, tests and downloads. Check `npm pack --dry-run` from the package directory.
2. Require successful clean CI, at least 95% line and 90% branch coverage, core under 3,000 gzip bytes and combined core plus compat under 6,000. Review benchmark gates and all measured regressions.
3. Verify the RC tarball on physical iOS Safari and Android Chrome plus desktop Safari, including backgrounding, storage denial, real quota pressure, version changes, offline restarts and private sessions. Rehearse backup and rollback with a copy of production data. Record OS, device and browser versions. A WebKit run on Windows does not cover this gate.
4. After approval, publish the reviewed tarball with the appropriate npm tag and release the same static docs. This repository has no automatic publishing workflow. Keep the last working version available for rollback.
