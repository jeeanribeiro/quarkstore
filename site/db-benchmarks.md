<script setup>
import {withBase} from 'vitepress'
import DatabaseLab from './.vitepress/theme/DatabaseLab.vue'
</script>

# DB performance lab

## Version 2.0

**How fast is 2.0?** Across 99 desktop comparisons with Dexie 4.4.7, the geometric mean latency was 25.2% lower. In 58 cases QuarkStore took over 5% less time and in 35 the two were within 5% of each other. It took over 5% longer in six cases. Five were reads of 50 rows in Firefox, by 5.3% to 7.5%. The other was writing a batch in a Chrome worker, by 5.5%.

| What we counted | Cases | Change in latency vs Dexie |
| --- | ---: | ---: |
| All tested operations | 99 | −25.2% |
| Excluding timings near the clock’s resolution | 92 | −19.6% |
| Also excluding reads of consecutive keys | 84 | −12.6% |
| Also excluding updates that repeat a stored value | 76 | −7.4% |

The gain depends on the operation. Each figure is the change in latency vs Dexie. The last column leaves out WebKit, whose clock moves in steps of 1 ms.

| Operation | All browsers | Without WebKit |
| --- | ---: | ---: |
| Read one row by key | −22.8% | −14.2% |
| Read 50 scattered keys | −5.6% | −2.7% |
| Read 50 consecutive keys | −76.3% | −66.6% |
| Read a key range of 50 rows | −3.3% | −2.9% |
| Read the next page of 50 rows | −9.7% | −5.3% |
| Read 50 rows by an index | −7.6% | −1.0% |
| Read 50 rows by a compound index | −0.3% | +0.7% |
| Write one row | −5.8% | −5.9% |
| Write a batch of 50 rows | −1.0% | −0.5% |
| Update a field with the value it already has | −56.6% | −49.2% |
| Update a field with a new value | −26.6% | −28.1% |
| All operations | −25.2% | −19.9% |

Both libraries stored the same 1,000 small records with the same indexes in Chromium 151, Firefox 153, Chrome 159, Edge 159 and WebKit 26.5 on Windows. Each case compared 100 pairs of runs, on a page and in a worker. We ran the matrix three times and show the quietest round, going by the total time of both libraries. The other two gave 24.8% and 24.3% less time overall, and each had three cases that took over 5% longer. Reading 50 scattered keys on a Firefox page was among them every time, by 7.5% to 8.9%.

WebKit is the Windows build that ships with Playwright, not Safari. It ran only in a worker, because on a page it delays each IndexedDB callback by about 15 ms and the result mostly counts callbacks. The 1.0 run did include that page, where QuarkStore took 49.6% less time.

These pages were cross-origin isolated, which gives the browser a finer clock, and both libraries now receive an update as a patch. The 1.0 run did neither. Compare QuarkStore with Dexie within one run only.

We measured 2.0.0-rc.1. Version 2.0.0 has the same code and builds the same benchmark bundle, byte for byte. 2.0.1 sends the requests of callbacks and files in another order. In a [direct comparison](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/evidence/2026-12-27#db-201-compared-with-200) of 128 cases it took as long as 2.0.0, with a mean difference of 0.2%.

## Related rows and live results

**How fast are related rows and live results?** IndexedDB has no joins. We compared [related rows](./platform/db#related-rows) with the fastest join that we wrote by hand for Dexie 4.4.7, and [live results](./platform/reactive) with two ways to use its live queries. The list has 500 open tasks. Each one comes with its owner, its labels, its two newest comments and the number of comments.

| Median time in ms | Chromium | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| **Read the list once** | | | |
| QuarkStore | 27.0 | 25.3 | 51 |
| Dexie, joined by hand | 27.3 | 41.5 | 57 |
| **First live result** | | | |
| QuarkStore | 28.6 | 26.3 | 53 |
| Dexie, one live query for the list | 28.1 | 48.5 | 66 |
| Dexie, one live query per task | 56.8 | 118.2 | 180 |
| **From a new task title to the updated result** | | | |
| QuarkStore | 0.5 | 0.9 | 2 |
| Dexie, one live query for the list | 28.6 | 51.3 | 68 |
| Dexie, one live query per task | 1.2 | 1.7 | 3 |
| **From a new owner name to the updated result** | | | |
| QuarkStore | 0.6 | 0.7 | 2 |
| Dexie, one live query for the list | 28.5 | 49.9 | 68 |
| Dexie, one live query per task | 2.1 | 2.9 | 5 |
| **From a new comment to the updated result** | | | |
| QuarkStore | 0.5 | 0.8 | 2 |
| Dexie, one live query for the list | 28.9 | 48.5 | 68 |
| Dexie, one live query per task | 3.0 | 8.2 | 6 |

QuarkStore changes the affected rows of a result in memory, so an edit took at most 0.3 ms longer with 500 tasks than with 50. A Dexie live query for the whole list reads all of it again. One live query per task repeats less work after an edit, but the first result took at least twice as long.

**Totals take longer to read.** Counting all 1,000 tasks and adding up their minutes by status took 3.4 ms in Chromium, 2.9 ms in Firefox and 3 ms in WebKit. That is 8%, 45% and 14% longer than loading the whole table with Dexie and adding in JavaScript. QuarkStore reads a table in batches, so that a large one never has to fit in memory. With `each()`, which also keeps no rows, Dexie took 6.2, 8.2 and 68 ms. After an edit, live totals took 55%, 23% and 32% less time than a Dexie live query.

The board had 1,000 tasks, 200 users, 20 labels and 5,000 comments. Each case compared 40 pairs of runs, or 20 for the lists of 500 tasks. The time after an edit includes its commit. Chromium and Firefox ran on a page and WebKit in a worker. We ran everything three times and again show the quietest round. QuarkStore took less time after every kind of edit in all of them. The computer was busy during one round, which took 65% longer in total. Reading the whole list in Firefox then took 7% longer than the join by hand, against 38% and 39% less in the other two. [Read how each library was used](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/db#related-rows-totals-and-live-results) or select the dataset below to see every case, also for lists of 50 tasks.

### On phones

On December 26, 2026, an iPhone with Safari 16.6 and an Android phone with Chrome 159 ran the same comparison with the same board and code.

| Median time in ms | iPhone | Android phone |
| --- | ---: | ---: |
| **Read the list once** | | |
| QuarkStore | 122 | 258 |
| Dexie, joined by hand | 127 | 281 |
| **First live result** | | |
| QuarkStore | 143 | 269 |
| Dexie, one live query for the list | 149 | 304 |
| Dexie, one live query per task | 464 | 841 |
| **From a new task title to the updated result** | | |
| QuarkStore | 2 | 6.3 |
| Dexie, one live query for the list | 145 | 293 |
| Dexie, one live query per task | 4 | 14.4 |
| **From a new owner name to the updated result** | | |
| QuarkStore | 2 | 10.1 |
| Dexie, one live query for the list | 149 | 336 |
| Dexie, one live query per task | 9 | 30.6 |
| **From a new comment to the updated result** | | |
| QuarkStore | 2 | 6.6 |
| Dexie, one live query for the list | 150 | 301 |
| Dexie, one live query per task | 9 | 28.6 |

A phone needs 0.15 to 0.3 seconds to read this list again, so a result that changes in memory saves the most time there.

**Where QuarkStore took longer.** Its median was higher in three of the 96 comparisons on both phones. Totals of the whole table took 66 ms on the Android phone, against 56 ms with Dexie. On the iPhone, the labels of 500 tasks took 7 ms to read, against 6, and their two newest comments 94 ms, against 93. After an edit, live totals took 1.5 ms on the iPhone and 8 ms on the Android phone. A Dexie live query took 4 and 13 ms.

Lists of 500 tasks have five pairs of runs and the other cases have ten, so a difference of a few percent can be chance. Safari’s clock moves in steps of 1 ms. Both pages stayed visible. An earlier run on the Android phone went to the background, so it is not in the table. <a :href="withBase('/platform/v2-rc1-related-phones.json')" download>Download every sample, also of that run</a>.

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

The size table shows the bundles built for this site. The sizes given above for 1.1.0 and 1.0 describe earlier builds. The latency selector covers the 2.0, 1.0 and preview datasets, each measured separately.

<DatabaseLab />

## Device checks

On December 26, 2026, an iPhone with Safari 16.6 and an Android phone with Chrome 159 each passed 21 functional checks with the code of 2.0.0. They cover queries, update callbacks, transactions, reopening after a lost connection, exact values in a backup, related rows, totals, live results, 500 live queries, large results, a worker, migration and compression. Sync kept its edits while the network was down, followed the rules for each row and exchanged a document and a file between the phones. The same checks passed in two tabs of Chromium, Firefox, WebKit, Chrome and Edge on Windows. [Run them on your devices](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/db#physical-devices).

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

Run `npm run build`, then `npm run bench:db -- chromium`. The other browser arguments are firefox, webkit, chrome and msedge. Set SIZES to a comma-separated list of row counts and PAIRS to the number of repetitions. For a short repeat use 1000 rows and 100 pairs. Set WORKER=1 and SKIP_EXTRAS=1 for the worker matrix. The 2.0 runs also set ISOLATED=1. Run `npm run bench:sync` for the SQLite loopback test. Run `npm run bench:db-report` to recalculate the summary and `npm run size:db` to measure bundles. The full matrix can require substantial time and disk space. Each raw file records a workload hash and browser version.

## Qualification limits

The mobile run does not cover every operating system, long-running conflict recovery, background behavior or full offline navigation. Preview samples cover additional workloads and are kept separate from the release runs.
