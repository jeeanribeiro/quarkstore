# QuarkStore 1.0.0-rc.1

Verified locally on December 13, 2026. RC1 was available for local testing and was never published to npm.

## Local setup

- From the extracted project, run `node scripts/serve.mjs` and open the [local site](http://127.0.0.1:4173/).
- Copy the RC1 archive into your app directory and run `npm install ./quarkstore-idb-1.0.0-rc.1.tgz`.
- See the [README](README.md) and [contributor guide](CONTRIBUTING.md) to rebuild and test.

## Verification

| Check | Result |
| --- | --- |
| Strict TypeScript, build and website | Passed |
| Vitest and fake-indexeddb | 17 of 17 |
| Line and branch coverage | 99.27% and 96.15% |
| Playwright on Chromium, Firefox and WebKit | 24 of 24, eight per browser |
| Installation in an isolated consumer | ESM, CommonJS and TypeScript |
| Runtime dependencies | Zero |
| Minified core with gzip | 1,867 bytes |
| Core plus compatibility with gzip | 3,134 bytes |
| Full localForage 1.10.0 with gzip | 9,794 bytes |
| Full idb-keyval with gzip | 813 bytes |

Tests covered bidirectional access with localForage 1.10.0, blobs, two-tab concurrency, batch rollback, simulated quota, notifications and application-inspired access patterns. We did not run entire downstream projects.

## Median time for 1,000 concurrent writes

Times in milliseconds for 512-character ASCII strings. LF uses default localForage settings. Auto uses optional atomic grouping. Many uses an explicit batch. Each default write has its own transaction. LF/auto compares different failure guarantees. Lower Many/idb-keyval ratios are better.

| Engine | Rounds | LF | Default | Auto | Many | idb-keyval | LF/auto | Many/idb-keyval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 151.0.7922.34 | 15 | 452.50 | 461.20 | 122.70 | 128.70 | 189.40 | 3.69× | 0.68× |
| Firefox 153.0 | 15 | 677.00 | 897.00 | 138.00 | 133.00 | 109.00 | 4.91× | 1.22× |
| WebKit 26.5 | 3 | 17784.00 | 20106.00 | 15468.00 | 15359.00 | 15349.00 | 1.15× | 1.00× |

Default writes took longer than localForage on all three engines in this workload. They preserve failure isolation. Enable grouping only when one invalid item may cancel the entire group. Automatic batching exceeded the target on Chromium and Firefox and missed it on WebKit for Windows.

The targets were LF/auto of at least 3× and Many/idb-keyval of at most 1.25× per engine, with at least 15 measured rounds after two warmups. The smaller exploratory Windows WebKit sample did not meet the sampling requirement. Results depend on hardware and data.

The 10,000-record profile compared ten batches of 1,000 on Chromium and Firefox. We stopped the 10,000 independent Chromium transactions due to excessive runtime. Measurements came from different stages of development on a shared machine. Repeat on idle hardware before promoting the release.

[p50 and p95 CSV](site/public/results.csv) · [Chromium](site/public/chromium.json) · [Firefox](site/public/firefox.json) · [WebKit](site/public/webkit.json)

## Pending at RC1

Validate macOS Safari, physical iPhone and Android devices, storage quota, resume after suspension and backup restoration. Repeat the full performance profile and review the contributor criteria. The migration module supports IndexedDB. WebSQL, localStorage and plugins require a separate export and import.

Package SHA-256

`c76182b90ad6373ccac1452b7d9f802f614a13b7bfc55190b09f98b067ed7483`
