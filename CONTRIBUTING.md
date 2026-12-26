# Contributing to QuarkStore

Start with a reproducible example using synthetic values. Include the package version, browser, operating system, order of operations and whether batching was enabled. Report sensitive issues through [private disclosure](SECURITY.md). Use English in code, issues, documentation and pull requests.

## Local setup

Use Node 22.15 or later, npm, Rust with rustup and a recent Chromium, Firefox and WebKit installation managed by Playwright. Node's SQLite implementation is used by the reference server. From the repository root, run

```sh
npm ci
rustup target add wasm32-unknown-unknown
npx playwright install chromium firefox webkit
npm run build
npm run wasm:build
npm run docs:dev
```

On a fresh Linux machine, use `npx playwright install --with-deps chromium firefox webkit`. If the browser tests stop with `EACCES` on port 4188, set `WEB_PORT` to a free one. Run `npm run examples` for the demo applications and local HTTP server. The [agent guide](AGENTS.md) maps source folders to tests.

## Make a change

Branch from main. Keep a pull request focused on one observable change. Add a regression test and document effects on transaction boundaries, disk format, compatibility, size and browser behavior. Preserve independently committed writes and explicit batching.

- Run `npm test` while iterating. Use `npm run verify` for TypeScript, builds, coverage, clean consumers, documentation, browser tests and local sync.
- For DB API changes, review the diff against [the contract](tests/contracts/db.api.md). Only update it after documenting the change and its migration impact.
- Test UI changes at phone and desktop widths in both themes. Check keyboard focus and a non-root deployment. Avoid hard-coded root links.
- For timing changes, include samples, engine, workload, baseline, transaction guarantees and regressions. See [the DB runner](bench/db/README.md). Preserve historical reports.

Describe what you tested and list any unavailable environments in your pull request. Keep credentials, device sessions, benchmark caches and private data out of the patch.
