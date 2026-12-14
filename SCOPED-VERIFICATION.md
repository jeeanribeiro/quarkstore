# Scoped preview verification

QuarkStore `1.0.0-alpha.2` · December 14, 2026 · Windows x64 · Node 22.15.0 · Local evaluation

**Recommendation** — Pilot `@quarkstore/localforage` against a copy of an IndexedDB-backed application. The strongest evidence is JupyterLite's real settings workflow. Hold broad dependency replacements and npm publication. The Excalidraw results vary by engine and the keyval bundle grew.

See the [five-package follow-up](SCOPED-FOLLOWUP.md) for the new sizes, connection-limit change and mobile checks.

The later [database report](DATABASE-VERIFICATION.md) covers the separate idb and Dexie previews.

## Full JupyterLite workspace

The [JupyterLite 0.8.8 distribution](https://pypi.org/project/jupyterlite-core/0.8.8/) ran on a loopback origin. The candidate changed only the localForage module in the application bundle. Every launch verified the active provider and the saved preference. The last step reopened the original app after a candidate write. Both browsers passed rollback.

The tables show milliseconds, original → preview. Lower times are better. Wins count strict QuarkStore wins in paired runs.

| Browser | Task | Median (ms) | p95 (ms) | Wins |
| --- | --- | ---: | ---: | ---: |
| Chromium | Restore workspace | 489.6 → 496.2 | 556.7 → 527.6 | 7/12 |
| Chromium | Change preference and fetch | 170.9 → 127.2 | 239.8 → 143.1 | 12/12 |
| Chromium | List 90 settings ×3 | 62.5 → 24.8 | 78.7 → 29.7 | 12/12 |
| Firefox | Restore workspace | 1,604.0 → 1,548.0 | 2,402.0 → 2,277.0 | 7/12 |
| Firefox | Change preference and fetch | 296.0 → 244.0 | 392.0 → 331.0 | 11/12 |
| Firefox | List 90 settings ×3 | 87.0 → 54.0 | 175.0 → 158.0 | 11/12 |

The preference command saved **25.6%** of median time in Chromium and **17.6%** in Firefox. The test executes the real theme command and fetches the new value. It lists all 90 built-in settings three times in a separate test. Workspace restoration includes navigation and checking for the Settings menu. Its Chromium median rose by 6.6 ms. There is no consistent startup win. The served storage chunk shrank from 8,705 to 4,984 gzip bytes. [Workspace samples](site/public/scoped/jupyterlite.json)

## Application modules

The [JupyterLite settings service](https://github.com/jupyterlite/jupyterlite/blob/795cca294d00c5ed0f87fd4de913e181a7831c6a/packages/services/src/settings/settings.ts) and [Excalidraw storage code](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/excalidraw-app/data/LocalData.ts) ran against synthetic records in clean browser profiles. These tests cover storage workflows. The complete Excalidraw UI remains untested.

| Browser | Task | Median (ms) | p95 (ms) | Wins |
| --- | --- | ---: | ---: | ---: |
| Chromium | Save 96 settings | 43.2 → 30.9 | 65.0 → 39.3 | 20/20 |
| Chromium | List 96 settings ×3 | 63.8 → 39.1 | 81.8 → 50.5 | 20/20 |
| Chromium | Save 48 files | 53.9 → 49.1 | 82.4 → 87.8 | 16/20 |
| Chromium | Load 48 files ×3 | 281.5 → 267.4 | 347.6 → 363.4 | 10/20 |
| Chromium | Save and read library ×10 | 11.1 → 29.2 | 53.1 → 66.0 | 7/20 |
| Firefox | Save 96 settings | 57.0 → 35.0 | 70.0 → 55.0 | 19/20 |
| Firefox | List 96 settings ×3 | 122.0 → 98.0 | 203.0 → 125.0 | 17/20 |
| Firefox | Save 48 files | 94.0 → 26.0 | 187.0 → 39.0 | 20/20 |
| Firefox | Load 48 files ×3 | 47.0 → 40.0 | 51.0 → 45.0 | 20/20 |
| Firefox | Save and read library ×10 | 19.0 → 18.0 | 25.0 → 23.0 | 12/20 |
| WebKit | Save 96 settings | 1,509.0 → 77.0 | 1,529.0 → 118.0 | 20/20 |
| WebKit | List 96 settings ×3 | 235.0 → 142.0 | 260.0 → 152.0 | 20/20 |
| WebKit | Save 48 files | 744.0 → 49.0 | 763.0 → 80.0 | 20/20 |
| WebKit | Load 48 files ×3 | 4,382.0 → 2,260.0 | 4,451.0 → 2,434.0 | 20/20 |
| WebKit | Save and read library ×10 | 311.0 → 302.0 | 313.0 → 306.0 | 20/20 |

The 96 setting saves and 48 file saves retained 96 and 48 independent write transactions respectively. Three settings lists used **288 → 3** transactions. The load test includes last-retrieved timestamp writes and a subsequent read to check completion. A first implementation with many individual lookups in a single transaction regressed severely in Windows WebKit. The final implementation probes the bounded key set before fetching a matching range. Sparse reads and duplicates use point requests. Regression tests cover write ordering, missing keys, duplicate object identity, unrelated large values and range failures. [All paired samples](site/public/scoped/applications.json)

### Fresh Chromium repeat

| Browser | Task | Median (ms) | p95 (ms) | Wins |
| --- | --- | ---: | ---: | ---: |
| Chromium | Save 96 settings | 41.1 → 29.6 | 48.6 → 36.8 | 19/20 |
| Chromium | List 96 settings ×3 | 60.9 → 37.1 | 81.8 → 57.1 | 20/20 |
| Chromium | Save 48 files | 50.8 → 49.9 | 97.3 → 73.0 | 12/20 |
| Chromium | Load 48 files ×3 | 236.8 → 249.6 | 316.5 → 329.3 | 9/20 |
| Chromium | Save and read library ×10 | 11.1 → 9.0 | 85.5 → 50.5 | 11/20 |

The JupyterLite advantage repeated. Excalidraw library timing reversed direction and file loading became slower. In the first comparison all three Excalidraw workloads had a worse Chromium p95. The repeated file load also lost at p95. The Excalidraw adapter bundle grew from 1,357 to 1,550 gzip bytes. The JupyterLite service bundle shrank from 64,359 to 59,280 gzip bytes. Do not recommend an Excalidraw dependency change based on this evidence. [Repeat samples](site/public/scoped/repeat.json)

## Compatibility

The pinned upstream run passed **878 checks** with zero failures or pending cases. This is the total over three engines. The 22 failures previously observed on each engine in the localForage API fixture were resolved. The data-type suite now covers both IndexedDB and localStorage. The complete set included in the runner is listed below.

| Pinned fixture | Chromium | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| [idb-keyval 6.3.0](https://github.com/jakearchibald/idb-keyval/blob/v6.3.0/test/index.ts) | 34 | 34 | 34 |
| [localForage 1.10.0 API](https://github.com/localForage/localForage/blob/1.10.0/test/test.api.js) | 165 | 165 | 165 |
| Data types | 60 | 60 | 60 |
| Drivers | 6 | 6 | 6 |
| Configuration | 10 | 10 | 10 |
| Custom drivers | 15 | 15 | 15 |
| Failed initialization | 4 | 2 | 2 |
| **Total** | **294** | **292** | **292** |

The [faulty driver fixture](https://github.com/localForage/localForage/blob/1.10.0/test/test.faultydriver.js) selects extra cases when it can override localStorage writes. The runner verifies fixture digests, runs each suite in a fresh context and fails on missing coverage, failures or pending tests. It checks idb-keyval's TypeScript assertions and redirects imports to the built candidate without changing upstream assertions. The Linux CI job now runs these checks. The recorded results are local. Run `npm run test:upstream -- --full` to regenerate `artifacts/upstream-full.json`.

## Build and distribution

| Public ESM API | Minified bytes | Gzip bytes | Original gzip bytes |
| --- | ---: | ---: | ---: |
| `@quarkstore/core` | 6,212 | 2,805 | 2,804 for RC4 |
| `@quarkstore/localforage` | 12,440 | 4,763 | 9,794 for localForage |
| `@quarkstore/idb-keyval` | 2,069 | 917 | 813 for idb-keyval |

The build measures the full exported namespace with esbuild targeting ES2020 and gzip level 9. The migration packages have no runtime dependencies. The idb-keyval adapter keeps the original key types and custom providers, protects multi-write rollback, and only requests early commit on transactions owned by its provider. It costs 104 additional gzip bytes. The core uses the RC4 source. The RC4 tarball retains SHA-256 `e534893bca266fc05f33b9c1bb56c73e143b89235bf3496d814a8906d4aaf50a`.

The initial Windows build of the three key-value previews and RC4 passed 48 unit tests and 72 Playwright tests. See the [later database run](DATABASE-VERIFICATION.md#upstream-tests) for the expanded suite and the [release guide](RELEASING.md#reviewed-preview-archives) for the reviewed archive digests. All four npm publication dry runs passed without publishing. Unit tests measured 98.13% line coverage and 93.26% branch coverage. The three scoped archives and their ESM, CommonJS and TypeScript entry points were byte-identical across the two builds. Each tarball was installed offline in a separate consumer with install scripts disabled. The browser checks use the compiled packages and the site mounted at `/quarkstore/`.

## Boundaries and reproduction

- The scoped localForage package includes IndexedDB, localStorage, callbacks, serializers and custom driver registration. It has no native WebSQL driver. Export legacy WebSQL data with the original library. Audit plugins and private API uses separately. Pin the original active driver before writing. `existingOnly` refuses to create or upgrade a store and never falls back. It still permits writes after a successful open.
- The TypeScript preview uses explicit imported types and nullable results. The [consumer example](bench/downstream/consumer.ts) shows global aliases for JupyterLite in a migrated application. The keyval adapter targets the 6.3.0 main entry point. Legacy paths, idb and Dexie are outside these results.
- Measurements use the same Windows laptop with variable background load, headless Chromium 151.0.7922.34, Firefox 153.0 and WebKit 26.5. The module runs include three warm-ups and 20 pairs, the workspace runs two warm-ups and 12 pairs. p95 is sensitive to one or two observations. The original and candidate share the same origin, switch order between pairs and check stored data. No production profiles were used.
- Physical Android, iOS Safari, desktop Safari, real quota pressure and production backup and recovery remain open for these previews. Prior RC4 hardware results apply only to that release. A Windows WebKit result cannot predict a Safari speedup.
- See [build and release checks](RELEASING.md), [benchmark methodology and commands](bench/downstream/README.md), [package guide](site/packages.md) and [roadmap](ROADMAP.md). No publication, external pull request or public site deployment is included.
