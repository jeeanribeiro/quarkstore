# Working on QuarkStore

Use Node 22.12+ and npm. Run `npm ci` and `npx playwright install --with-deps chromium firefox webkit`. On Windows omit `--with-deps`. Run `npm run verify` before submitting changes. The pack test builds a real tarball, installs it offline into a separate temporary consumer and checks ESM, CommonJS and TypeScript. Use `npm run docs:dev` after the first build and pack check.

## Invariants

- Keep entry points independently importable and free of runtime dependencies. No browser globals during import. No network access in the library.
- Settle writes on transaction completion. Reject on abort. Keep automatic atomic grouping opt-in. Keep normal and compatibility data raw and separate from all eviction policies.
- Include regressions for interactions across stores and connections. Protect existing localForage records and version upgrades. Test both read directions against the real pinned package.
- Instrument only local aggregate metrics. Keep pasted migration samples local. Browser tests must use isolated databases.

## Benchmarks and gates

After `npm run build`, run `npm run bench` on an idle machine. Select engines with positional arguments, e.g. `npm run bench -- firefox`. Use `--quick` for a smoke run, `--standard` for the matrix through 1,000 items, `--append-large` to append the 10,000-record run to existing measurements from the same build and environment. `--stress` tests 10,000 simultaneous requests including independent writes and may be very slow. The shorter Windows WebKit profile is available with `npm run bench -- webkit --compact-webkit`. It remains exploratory. Never substitute synthetic samples. Review raw data in `site/public` and run `node scripts/report.mjs --gate`.

The main workload is 1,000 concurrent writes with 512 ASCII characters per value. For stable release check the median across 15 runs following two warm-ups. Targets for each engine are at least 3× lower time in auto mode than stock localForage, and explicit setMany time at most 1.25× idb-keyval setMany. Document outliers, failures and differences in rollback behavior. A smoke run is not a performance gate.

## Stable release checklist

1. Verify the package name, owner permissions, source and distribution licenses, and release notes. Align the version in package metadata, docs, tests and downloads. Check `npm pack --dry-run` from the package directory.
2. Require successful clean CI, at least 95% line and 90% branch coverage, core under 3,000 gzip bytes and combined core plus compat under 6,000. Review benchmark gates and all measured regressions.
3. Verify the RC tarball on physical iOS Safari and Android Chrome plus desktop Safari, including backgrounding, storage denial, real quota pressure, version changes, offline restarts and private sessions. Rehearse backup and rollback with a copy of production data. Record OS, device and browser versions. A WebKit run on Windows does not cover this gate.
4. After approval, publish the reviewed tarball with the appropriate npm tag and release the same static docs. This repository has no automatic publishing workflow. Keep the last working version available for rollback.
