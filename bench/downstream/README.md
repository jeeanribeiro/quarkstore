# Application benchmarks

These are local tests against the scoped migration packages. No upstream checkout is edited. Each browser gets a fresh profile on a loopback origin. Use an idle machine and compare providers within one run. Exercise the real app on a restorable copy before considering a production change.

## Run

Use Node 22.12 or newer, npm, Python 3.10 or newer and the Playwright browsers. The application tests fetch pinned inputs over HTTPS. The package itself makes no network requests.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
npm run test:upstream -- --full
npm run bench:apps
npm run bench:apps -- chromium
npm run bench:jupyter -- chromium firefox
npm run bench:jupyter -- chromium --repeat
```

`bench:apps` defaults to all engines. `bench:jupyter` defaults to Chromium. Either takes positional engine names. Add `--quick` for a smoke test with two pairs. Full runs write `artifacts/downstream.json`, `artifacts/downstream-chromium.json` and `artifacts/jupyterlite.json` for the commands above. The reviewed [module](../../site/public/scoped/applications.json), [repeat](../../site/public/scoped/repeat.json) and [workspace](../../site/public/scoped/jupyterlite.json) samples are stored separately. Keep both sides of each pair, including slow results. Check the package hashes before comparing results to another build.

## Full JupyterLite workspace

Use `--repeat` for a separate 60-pair run of the same packaged application, saved as `artifacts/jupyterlite-repeat.json`. This keeps the initial 12 pairs available for comparison. Both paths verify the persisted preference after reload and after switching back to the original application.

The Python helper verifies the [0.8.8 wheel](https://pypi.org/project/jupyterlite-core/0.8.8/) and unpacks the bundled application in `.cache`. The server checks the source map and digest of the standalone localForage chunk. It returns either the stock chunk or a build containing the scoped default export in that same module. Both use the same local configuration, blank contents, translations and federated extensions, the original 90 schemas, and the exposed application handle. Each visit checks the IndexedDB driver and which provider was actually loaded.

Each browser runs two warm-up pairs followed by 12 measured pairs in alternating order on one origin. Each visit reopens the workspace. The first metric is elapsed navigation time through the visible Settings menu check and application restoration. Caches are warm. This includes browser and UI work and has coarse polling resolution. The second metric covers executing the app's scrollbar theme command and fetching the saved setting through its manager. The third covers three calls to list all settings. The driver must return the new value after reload. A final QuarkStore write and stock restart verify rollback. This test exercises the real application command through the running shell. It does not measure pointer latency, kernel startup or notebook execution.

## Application modules

The harness installs a locked, separate npm tree with lifecycle scripts disabled. It checks the compiled [JupyterLite Settings service](https://github.com/jupyterlite/jupyterlite/blob/795cca294d00c5ed0f87fd4de913e181a7831c6a/packages/services/src/settings/settings.ts) by digest. It verifies and extracts the [Excalidraw file callbacks and library adapter](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/excalidraw-app/data/LocalData.ts), storage constants and tab synchronization helper in memory. The same esbuild settings apply to both providers. Only storage imports change. The bundle sizes measure the selected integration code minified and compressed with gzip level 9. The complete Excalidraw UI, image decoding and network synchronization are outside the timed region.

- Save 96 JupyterLite settings concurrently through `Settings.save` with 512 padding characters each. List them three times using the actual JSON5 parsing and cached local schema responses. The memory driver registration and round trip are a separate correctness check.
- Save 48 Excalidraw files with 4,096 base64 payload characters per data URL. Load all files three times, including timestamp writes. A following read waits for the app's unawaited metadata write and checks the stored timestamp.
- Save and load a library of 64 small drawing items ten times. Verify all ten copies. Each measured write workload changes a revision. Initial checks read both ways. Setting and file saves are also verified with the other provider after each timed sample.

The [consumer fixture](consumer.ts) uses TypeScript paths for both aliases and supplies the old global type names required by JupyterLite. It checks the call sites in strict mode with `skipLibCheck` because the external JupyterLab declarations include unrelated React and JSON Schema type gaps. The package isolation tests compile the actual declarations separately without that option. An app still using original ambient declarations needs its own type migration.

The two providers share the same database and store. Each workload includes a separate untimed pass counting transactions, three warm-up pairs and 20 measured pairs. First place in each pair alternates. Both providers use independent writes. The read path uses range values only when a bounded key check in the same transaction proves that every stored key in the range was requested. Missing settings are allowed. Duplicate and sparse reads use separate point requests.

## Interpretation

All durations are wall-clock milliseconds for the complete operation group. Arrays use original then QuarkStore. Each percentile selects the nearest rank, so p50 for 20 pairs is the tenth sorted value. The paired delta is the median of candidate minus original within each pair. A win requires a strictly smaller duration. A lower median alone can hide a worse p95. Do not generalize WebKit on Windows to iPhones. The recorded runs used a shared laptop with variable background load. Both the first Chromium comparison and its fresh repeat are included in the [report](../../SCOPED-VERIFICATION.md).
