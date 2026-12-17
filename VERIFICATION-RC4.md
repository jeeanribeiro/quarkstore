# QuarkStore 1.0.0-rc.4

Verified on December 14, 2026. [Local lab](http://127.0.0.1:4173/lab.html) · [Reproduction steps](lab/README.md) · [RC3](VERIFICATION-RC3.md) · [RC2](VERIFICATION-RC2.md)

## Closing and synchronization

RC3 closed BroadcastChannel before a pending write finished. A value could commit without notifying another tab. RC4 disables local listeners and rejects new requests immediately. It keeps the outgoing channel open until previously accepted writes finish and only sends notifications for committed writes. Rejected operations also release the channel. The two-tab test passed in Chromium, Firefox and WebKit.

The fix covers `store.close()` while the page is active. Closing a tab, killing the process or powering down the device can interrupt execution. Await writes before navigating and reread the database when the application resumes. BroadcastChannel delivery is best effort.

## Integrity checks

After receiving the complete iPhone result, the local server failed on a late request during shutdown. The server now discards duplicate submissions and returns HTTP 410 during shutdown. The separate `node --test lab/device.test.mjs` regression test reproduced the issue before the fix and passed afterward. This only changed the test tool. The library package stayed identical.

| Environment | Checks | Result |
| --- | --- | --- |
| [Deterministic model](lab/results/random.json) | Four seeds with 500,000 calls each using fake-indexeddb | 2 million calls, 468 full state checks, 273 expected batch aborts |
| [Installed Chrome](lab/results/random-chrome.json) | 250 groups of 4,000 calls, another instance checked each group | 1 million calls, 15 expected batch aborts |
| [Playwright Firefox](lab/results/random-firefox.json) | Same workload, independent seed | 1 million calls, 15 expected batch aborts |
| Original local suite | 29 logic tests and 36 browser tests | 65 passed, 99.06% line coverage and 96.61% branch coverage in the logic suite |
| [Physical Android](lab/results/device-android.json) | Chrome 158, temporary local network page | 7 checks passed |
| [Physical iPhone](lab/results/device-iphone.json) | Safari 16.6.2, temporary local network page | 7 checks passed in 282 ms |

The four million calls include intentional failures. Each transaction may contain multiple calls. We compared reads, writes, deletes, batches, overwrites, return values and clone failures against an independent Map. The simulated suite also covered updates, clearing and presence checks. We observed no discrepancies. Mobile checks covered sparse reads, binary values, atomic rollback, isolation, increments, synchronization during close and reopening on the same page. They excluded operating system restarts and app suspension.

## Storage pressure, interruption and concurrency

| Windows browser | Tabs | Verified increments | State after requesting worker termination | 1 MiB quota |
| --- | ---: | ---: | --- | --- |
| [Chrome 159](lab/results/resilience-chrome.json) | 8 | 2,048 | Complete new state | Rejected and recovered |
| [Edge 159](lab/results/resilience-msedge.json) | 8 | 2,048 | Complete new state | Rejected and recovered |
| [Chromium 151](lab/results/resilience-chromium.json) | 8 | 2,048 | Complete new state | Rejected and recovered |
| [Firefox 153](lab/results/resilience-firefox.json) | 8 | 2,048 | Complete previous state | No quota simulation |
| [WebKit 26.5](lab/results/resilience-webkit.json) | 4 | 240 | Complete previous state | No quota simulation |

We verified 8,432 concurrent increments and 8,432 individual keys. Every number appeared exactly once per test. Each tab also tried an invalid batch. A clone exception on the second item rolled back the first. A separate test requested worker termination during a write. The browser could commit the batch before termination or discard it entirely. We observed no partial state. The next write succeeded.

We imposed a per-origin quota using the browser development protocol in isolated profiles. A batch with 5 MiB of random bytes triggered `QuotaExceededError`. The previous value remained intact. After restoring the limit and reloading the page, the database accepted a new write. The laptop disk retained free space throughout.

## Performance

RC4 recognizes spaced numeric IDs with a common suffix and uses a known gap before building the key map when possible. Reads stay in the current transaction. `setMany` captures keys and values in two arrays and detects strictly increasing keys in the same pass. The API, default durability and individual write isolation remain unchanged.

Cells show medians for RC3 → RC4 in milliseconds and the median paired difference (RC4 minus RC3) in parentheses. A negative difference indicates lower latency in RC4. We ran two series of 15 pairs with reversed starting order, 1,000 operations per round and fresh databases. The paired difference may differ from subtracting the two medians.

| Operation | Chromium | Firefox |
| --- | ---: | ---: |
| First read with suffix | 41.2 → 35.9 (−4.8) | 80.5 → 79 (−1) |
| Repeated read with suffix | 35.7 → 35.35 (−0.75) | 77.5 → 77 (−2.5) |
| Spaced numeric IDs | 36 → 36.25 (+0.7) | 77.5 → 78.5 (+0.5) |
| setMany, unique keys | 62.6 → 57 (−0.3) | 83 → 84.5 (+1.5) |
| Grouped set, unique keys | 75.8 → 68.7 (−1.2) | 93 → 95 (+1.5) |
| setMany, repeated keys | 8.05 → 7.1 (−0.9) | 10 → 10 (0) |
| Grouped set, repeated keys | 9.4 → 9.4 (+0.25) | 18 → 18 (−0.5) |
| Independent set | 222.45 → 217.9 (+2.5) | 271 → 267 (−5.5) |

The most consistent gain came on the first read with a suffix in Chromium, where RC4 was faster in 23 of 30 pairs. Small regressions remain for numeric IDs and Firefox unique writes. Reused databases showed greater variation. The Chromium median for `setMany` with unique keys went from 402.3 to 429 ms. Other checks shared the machine during part of this suite. The results do not establish a universal speedup.

Fresh databases on [Chromium](lab/results/fresh-chromium.json), [Chromium repeat](lab/results/repeat-chromium.json), [Firefox](lab/results/fresh-firefox.json) and [Firefox repeat](lab/results/repeat-firefox.json). The lab displays the first series and the reused database comparison on [Chromium](lab/results/engine-chromium.json), [Firefox](lab/results/engine-firefox.json) and [WebKit](lab/results/engine-webkit.json). Run `node lab/audit.mjs` after building to check hashes and 30 pairs per engine.

## Public comparison with other libraries

The [Linux run](https://github.com/jeeanribeiro/quarkstore/actions/runs/49308974450) used 1,000 records of 512 characters per method, two warmups and 15 measured rounds. Each cell shows median milliseconds for writing and then reading the entire set. Data validation follows the read.

| Method | Chromium | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| localForage | 341.5 / 59.5 | 293 / 96 | 310 / 49 |
| Independent QuarkStore | 230.3 / 87.6 | 163 / 73 | 191 / 53 |
| Grouped QuarkStore | 74 / 15.9 | 69 / 12 | 44 / 9 |
| QuarkStore setMany / getMany | 75.1 / 15.5 | 63 / 7 | 43 / 7 |
| idb-keyval | 98.6 / 37.2 | 65 / 62 | 43 / 39 |
| Dexie | 82 / 32.7 | 67 / 59 | 45 / 46 |

Independent writes had lower median times for QuarkStore than localForage on all three engines. Independent reads took longer on Chromium and WebKit. Optional grouping changes failure isolation. Explicit batch write times tied idb-keyval on WebKit.

The [Linux results](site/public/rc4/linux/results.csv) passed both write timing criteria in [CONTRIBUTING.md](CONTRIBUTING.md). The [Windows series](site/public/rc4/results.csv) only includes 100 WebKit records and does not qualify for stable release approval. The JSON files beside each CSV contain every round, versions, platform and a hash of the same benchmark code.

## Delivery

The gzipped core measured 2,804 bytes, up 120 bytes from RC3. Core plus compatibility measured 4,065 bytes. Zero runtime dependencies. An isolated consumer verified ESM, CommonJS and TypeScript. To open the site from the ZIP, run `node scripts/serve.mjs` in the extracted QuarkStore directory. To install, copy the archive to your application and run `npm install ./quarkstore-idb-1.0.0-rc.4.tgz`.

The first local package had SHA-256 `3976595cce48849e918369fc7b902b917930204768c66a42aa3ff1ab27b14a6e`. The open-source release and English site updated documentation and package metadata. File comparisons confirmed identical JavaScript and TypeScript declarations. The installation guide links to each build's matching SHA-256 file. RC4 has not been published to npm. macOS Safari, actual device restarts and physical disk pressure remain unverified.
