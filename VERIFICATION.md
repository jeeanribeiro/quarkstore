# QuarkStore release verification

## Platform 2.0.0

December 26, 2026 · [Signed release and archives](https://github.com/jeeanribeiro/quarkstore/releases/tag/v2.0.0) · [Upgrade guide](https://jeanribeiro.dev/quarkstore/release-2-0) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/67aa0441c711fc7f684f6e718772a89936351a7d)

| Check | Result |
| --- | --- |
| Public npm registry | DB, Reactive, React, Vue, Svelte, Sync and DevTools resolved to 2.0.0 and Wasm to 1.1.0. The other six packages stayed at 1.0.0. All 14 downloads matched the release SHA-256 and SHA-512 digests. |
| Clean consumers | All 14 packages installed by version. The TypeScript and JavaScript examples ran against fake-indexeddb. A second install with an empty cache resolved the eight updated packages by name. The dependency check passed with Node 24.13 and npm 11.8, and so did every import except the Wasm worker, which needs a browser. |
| [CI on the release commit](https://github.com/jeeanribeiro/quarkstore/actions/runs/52003815042) | Linux, Windows and macOS on ARM64 passed with Node 22.24. Each ran 681 unit tests and 241 browser checks. The 609 platform tests are a subset. The Linux job also built and started the Sync Docker image. |
| Archives | The seven JavaScript archives are identical to the ones that the Linux job packed. The Wasm archive depends on the build system. Its codec passed the browser checks on Windows. |
| Same code as the candidate | In each of the eight new archives, `package.json` is the only file that differs from 2.0.0-rc.1 and Wasm 1.1.0-rc.1 on npm. |
| Physical devices | An iPhone with Safari 16.6 and an Android phone with Chrome 159 ran the candidate. Each passed 21 checks and read the rows and the file of the other. Both stayed in the foreground while [related rows](https://jeanribeiro.dev/quarkstore/db-benchmarks#on-phones) were timed. |
| Upgrade and rollback | Devices with 1.1.0 and 2.0 shared both servers. One SQLite file went through the servers of 1.1.0, 2.0, 1.1.0 and 2.0. In three browsers, a tab of each version shared one database. |

Platform coverage in CI reached 99.58% of lines and 98.03% of branches. The tests have not run in Safari on a Mac. The [upgrade guide](https://jeanribeiro.dev/quarkstore/release-2-0#test-coverage) lists the browsers, the reliability tests and the other limits.

In 99 desktop comparisons with Dexie, 2.0 took over 5% longer in six. See the [paired summary](bench/db/candidate-summary.json), [current bundle sizes](bench/db/sizes.json) and [1.1.0 sizes](bench/db/sizes-1.1.0.json).

## Platform 1.1.0

December 17, 2026 · [Signed release and archives](https://github.com/jeeanribeiro/quarkstore/releases/tag/v1.1.0) · [Upgrade guide](https://jeanribeiro.dev/quarkstore/release-1-1) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/f3d37b1fadd6e8c599cb15864250b21a218688c3)

| Check | Result |
| --- | --- |
| Public npm registry | DB, Reactive, React, Vue, Svelte, Sync and DevTools resolved to 1.1.0. The other seven packages stayed at 1.0.0. All 14 downloads matched the release SHA-256 and SHA-512 digests. |
| Clean consumers | All 14 packages installed by version. The TypeScript and JavaScript examples ran against fake-indexeddb. A second install with an empty cache resolved all seven updated packages by name. All imports and dependency checks passed with Node 22.15 and npm 10.9.2. |
| [CI on the release commit](https://github.com/jeeanribeiro/quarkstore/actions/runs/50116664916) | Linux, Windows and macOS Intel passed. The suites included 182 unit tests and 180 browser checks. The 113 platform tests are a subset. |
| macOS | A 4,096-write transaction exceeded the five-second test timeout on Intel. The unchanged [retry](https://github.com/jeeanribeiro/quarkstore/actions/runs/50116664916/job/154545881970) passed in 1.99 s and 1.45 s across two suites. GitHub could not allocate a runner for the separate [ARM64 job](https://github.com/jeeanribeiro/quarkstore/actions/runs/50116481045/job/154526949772). |
| Physical devices | Android Chrome and iPhone Safari each passed ten functional checks in two runs, including a shared file. Safari lost foreground visibility in both runs. Its timings are inconclusive. |

The [tested runtime](https://github.com/jeeanribeiro/quarkstore/commit/98d3d507304c606a39ccdfe2cf139cee2b14b802) passed the [extended benchmarks](https://github.com/jeeanribeiro/quarkstore/actions/runs/50095934942). Platform coverage reached 99.39% of lines and 96.31% of branches. The subsequent version and documentation commits left the runtime source unchanged.

Compared with 1.0.0, 14 of 120 individual comparisons of writes, commits and live queries had a ratio of means above 1.05. None had a paired 95% interval entirely above that threshold. See [current bundle sizes](bench/db/sizes.json) and [1.0.0 sizes](bench/db/sizes-1.0.0.json).

## Version 1.0.0

December 17, 2026 · [Public registry](https://www.npmjs.com/package/@quarkstore/db) · [Release files](https://github.com/jeeanribeiro/quarkstore/releases/tag/v1.0.0) · [Documentation](https://jeanribeiro.dev/quarkstore/)

### Release checks

| Check | Result |
| --- | --- |
| Registry | All 14 latest tags resolved to 1.0.0. Downloaded package bytes matched the submitted SHA-256 and npm SHA-512 digests. |
| Clean consumer | All 14 packages installed together from the public registry. The README examples compiled in strict TypeScript and executed against fake-indexeddb. |
| Local suite | 144 Vitest tests passed. The platform coverage run repeats 75 of those tests. |
| Platform coverage | 99.33% lines, 95.85% branches. Browser and Rust coverage are separate. |
| Browser integration | 177 Playwright checks passed across Chromium, Firefox and WebKit on Windows. |
| Site follow-up | 57 site and application checks passed after canonical links and search metadata changed. |
| Local synchronization | The Svelte conflict test passed against the SQLite server. |
| Public site | 21 canonical pages with distinct descriptions, JSON-LD and both agent references. All 14 hosted archives matched the registry. |

Use [the workflow history](https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml) for the status of Linux, Windows and macOS. See [the release guide](RELEASING.md) for the commands. To retest the registry, run `npm run release:verify` and `npm run release:consumer` with the reviewed archives.

### Performance boundaries

The [1.0 data](bench/db/stable-summary.json) covers 1,000 small records and 100 paired observations per scenario on Windows. The [raw runs](bench/db/results) whose filenames start with `v1-` are the ten page and worker runs for Chromium, Firefox, WebKit, Chrome and Edge. Each contains a workload hash. The broad runs shared host resources. The benchmarked [DB source](https://github.com/jeeanribeiro/quarkstore/blob/92d27df/packages/db/src/index.ts) was unchanged by the package version and documentation updates.

| Compared with Dexie | Scenarios | Geometric mean latency change |
| --- | ---: | ---: |
| All | 110 | −24.7% |
| Excluding timer-floor cases | 96 | −22.0% |
| Also excluding consecutive reads | 88 | −12.1% |

Nineteen cases had point estimates more than 5% slower. Four individual 95% intervals were entirely above that threshold on same-value updates. The measurements do not establish a universal speed ranking. See the [interactive comparison](https://jeanribeiro.dev/quarkstore/db-benchmarks) and [bundle measurements](bench/db/sizes.json).

### Physical devices

On December 17, both Android Chrome and iPhone Safari passed ten functional checks, including peer synchronization, worker access, migration, live results and attachment recovery. Both referenced the tested database source. The iPhone main page lost visibility at an unknown time, so its write measurements do not qualify as foreground timings. The test used synthetic data. Private device-session URLs and credentials are excluded.

## Historical evidence

See [RC4](VERIFICATION-RC4.md), [adapter qualification](QUALIFICATION.md) and [upstream compatibility](DATABASE-VERIFICATION.md) for earlier builds. Their timings and test environments belong to the versions named in each report.
