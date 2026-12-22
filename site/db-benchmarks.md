<script setup>
import {withBase} from 'vitepress'
import DatabaseLab from './.vitepress/theme/DatabaseLab.vue'
</script>

# DB performance lab

## Version 2.0.0-rc.1

**How fast is the candidate?** Across 99 desktop comparisons with Dexie 4.4.7, the geometric mean latency was 20.9% lower. In 48 cases QuarkStore took over 5% less time and in 49 the two were within 5% of each other. It took over 5% longer in two cases. Both read 50 scattered keys in Firefox, which took 11.6% longer in a worker and 8.6% longer on a page.

| What we counted | Cases | Change in latency vs Dexie |
| --- | ---: | ---: |
| All tested operations | 99 | −20.9% |
| Excluding timings near the clock’s resolution | 93 | −19.0% |
| Also excluding reads of consecutive keys | 85 | −12.1% |
| Also excluding updates that repeat a stored value | 76 | −6.6% |

The gain depends on the operation. Each figure is the change in latency vs Dexie. The last column leaves out WebKit, whose clock moves in steps of 1 ms.

| Operation | All browsers | Without WebKit |
| --- | ---: | ---: |
| Read one row by key | −19.5% | −13.0% |
| Read 50 scattered keys | −1.4% | +1.3% |
| Read 50 consecutive keys | −68.3% | −66.3% |
| Read a key range of 50 rows | −7.4% | −3.4% |
| Read the next page of 50 rows | −8.4% | −4.3% |
| Read 50 rows by an index | −2.7% | −1.4% |
| Read 50 rows by a compound index | −3.3% | −1.5% |
| Write one row | −3.8% | −4.2% |
| Write a batch of 50 rows | −0.7% | −0.2% |
| Update a field with the value it already has | −47.3% | −48.3% |
| Update a field with a new value | −25.4% | −27.1% |
| All operations | −20.9% | −19.2% |

Both libraries stored the same 1,000 small records with the same indexes in Chromium 151, Firefox 153, Chrome 159, Edge 159 and WebKit 26.5 on Windows. Each case compared 100 pairs of runs, on a page and in a worker. A second round of the same matrix gave 21.3% less time overall and over 5% more in the same two cases.

WebKit is the Windows build that ships with Playwright, not Safari. It ran only in a worker, because on a page it delays each IndexedDB callback by about 15 ms and the result mostly counts callbacks. The 1.0 run did include that page, where QuarkStore took 49.6% less time.

These pages were cross-origin isolated, which gives the browser a finer clock, and both libraries now receive an update as a patch. The 1.0 run did neither. Compare QuarkStore with Dexie within one run only.

## Version 1.1.0

The [1.1.0 release](./release-1-1) adds recovery checks and changes how Sync confirms writes. The minified DB uses 6,921 bytes with esbuild and gzip. Live queries bring it to 8,428 bytes. Those entries grew by 254 and 383 bytes respectively.

We compared two Chromium clients using a local SQLite server over 100 paired runs per workload. The queue test replicates 50 pending rows. The conflict test measures a separate workload.

| Workload | 1.0.0 | 1.1.0 |
| --- | ---: | ---: |
| Linux queue, median | 135.5 ms | 113.9 ms |
| Windows queue, median | 197.3 ms | 167.6 ms |
| Windows conflict, median | 36.0 ms | 35.3 ms |
| Windows conflict, p95 | 49.5 ms | 53.7 ms |

The queues drained faster on both systems. Slow conflict resolutions on Windows took longer. Network latency and server load will affect your results. [Inspect the CI benchmarks](https://github.com/jeeanribeiro/quarkstore/actions/runs/50095934942).

## Version 1.0

**How fast was 1.0?** Across 110 desktop comparisons with Dexie, the geometric mean latency was 24.7% lower. In 19 cases QuarkStore took more than 5% longer. Reads of consecutive keys account for much of the overall gain.

| What we counted | Cases | Change in latency vs Dexie |
| --- | ---: | ---: |
| All tested operations | 110 | −24.7% |
| Excluding timings near the clock’s resolution | 96 | −22.0% |
| Also excluding reads of consecutive keys | 88 | −12.1% |

A negative percentage means less time. The last row is more relevant if your app usually reads scattered keys. Four cases had a 95% confidence interval entirely above the 5% slowdown threshold. All four wrote back an unchanged value.

**How large was 1.0?** The basic DB bundle measured 6,667 bytes after minification and gzip. Adding live queries brought the total to 8,045 bytes.

The [test code](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/db) used 1,000 small records in five Windows browsers, on a page and in a worker. Each case compared 100 pairs of runs. Other processes shared the machine. Check the operation, browser and context closest to your app below.

## Explore the data

The size table shows the bundles built for this site. The sizes given above for 1.1.0 and 1.0 describe earlier builds. The latency selector covers the candidate, 1.0 and preview datasets, each measured separately.

<DatabaseLab />

## Device checks

On December 17, 2026, Android Chrome and iPhone Safari each passed ten functional checks in two 1.1.0 runs, including peer replication and attachment recovery. Safari lost foreground visibility in both sessions, so its timings are inconclusive. The [1.1.0 verification report](https://github.com/jeeanribeiro/quarkstore/blob/main/VERIFICATION.md#platform-110) records 99.39% line coverage and 96.31% branch coverage for the platform suite. Coverage excludes browser and Rust runs.

## Earlier preview results

Select the preview dataset to inspect these archived results. The worker comparison used the same 1,000 small records on all five desktop browsers. This table reports the geometric mean of the paired QuarkStore DB / Dexie latency ratios across ten operations. A negative change means less time spent. Differences of a few percent are sensitive to background load.

| Browser | 40 pairs | 100 pairs |
| --- | ---: | ---: |
| Chromium | +1.9% | +0.1% |
| Firefox | −8.3% | −7.3% |
| WebKit | +0.3% | +0.6% |
| Chrome | +2.6% | +1.8% |
| Edge | +2.3% | +4.0% |

Across the five browsers, the geometric mean latency was 0.32% lower in the first worker run and 0.24% lower in the repeat. This is too small to recommend a migration for speed. In the 100-pair run, atomic updates took about 54% longer on WebKit and Chrome. The aggregate hides real per-operation regressions.

The page results come from an earlier build before the compound prefix correction. The Chromium and Firefox volume runs reached one million records in each of four databases. The page and worker results are separate. Each file carries its own workload SHA-256. Select Page in the filters to see volume, key-value and TanStack data.

Two independent browser contexts passed ten checks each in Chromium, Firefox, WebKit, Chrome and Edge. <a :href="withBase('/platform/desktop.json')" download>Download the context checks and implementation hashes</a>. A Chromium loopback benchmark with SQLite also measured a 50-document backlog, same-field conflict resolution and a 64 KiB attachment. Median latencies over 40 repetitions were 275.4 ms, 47.7 ms and 46.7 ms respectively. <a :href="withBase('/platform/sync.json')" download>Download the sync trials</a>.

## Reading the numbers

Times are in milliseconds. Change is the geometric mean of paired candidate / baseline latency ratios minus one. Wins count strictly faster pairs. Confidence intervals resample the pairs 1,000 times with a fixed seed. Two warm-up rounds precede the timed rounds. Order alternates forward and backward. Short durations below timer resolution are clamped to 0.001 ms. Treat small differences cautiously.

- Database comparisons use the same primary key, status index and compound index. The page operation fetches the next 50 IDs after a known key. The adapter column compares against the separate QuarkStore Dexie build.
- The TanStack DB comparison waits for 50 inserts to settle in an IndexedDB-backed collection. Cached reads do not have equivalent persistence costs.
- Key-value rows compare the respective compatibility adapter with its original library. Binary cases use a single value at a time with fewer repeats for large files.
- Cold open, reopen, seed time, available heap counters and ten-subscriber timings are in the raw JSON where measured. Heap counters can be rounded or unavailable. The operating system, background jobs and browser caching affect these exploratory desktop runs.

## Reproduce

Run `npm run build`, then `npm run bench:db -- chromium`. The other browser arguments are firefox, webkit, chrome and msedge. Set SIZES to a comma-separated list of row counts and PAIRS to the number of repetitions. For a short repeat use 1000 rows and 100 pairs. Set WORKER=1 and SKIP_EXTRAS=1 for the worker matrix. The 2.0.0-rc.1 runs also set ISOLATED=1. Run `npm run bench:sync` for the SQLite loopback test. Run `npm run bench:db-report` to recalculate the summary and `npm run size:db` to measure bundles. The full matrix can require substantial time and disk space. Each raw file records a workload hash and browser version.

## Qualification limits

The mobile run does not cover every operating system, long-running conflict recovery, background behavior or full offline navigation. Preview samples cover additional workloads and are kept separate from the release runs.
