<script setup>
import DatabaseLab from './.vitepress/theme/DatabaseLab.vue'
</script>

# DB performance lab

**Preview evidence** · The data below covers the new database. The [compatibility benchmarks](./benchmarks) have their own versions and workloads.

Our targets are 8 KB gzip for the database, 12 KB including live queries, at least 20% lower geometric mean latency than Dexie and at most 5% regression per browser. The size targets passed with both bundlers. **The performance targets have yet to be demonstrated.** Writes include revision tracking for live queries. Some small transactions took longer than Dexie. Inspect the individual rows before deciding what to use.

<DatabaseLab />

## Reading the numbers

Times are in milliseconds. Change is the geometric mean of paired candidate / baseline latency ratios minus one. Wins count strictly faster pairs. Confidence intervals resample the pairs 1,000 times with a fixed seed. Two warm-up rounds precede the timed rounds. Order alternates forward and backward. Short durations below timer resolution are clamped to 0.001 ms. Treat small differences cautiously.

- Database comparisons use the same primary key, status index and compound index. The page operation fetches the next 50 IDs after a known key. The adapter column compares against the separate QuarkStore Dexie build.
- The TanStack DB comparison waits for 50 inserts to settle in an IndexedDB-backed collection. Cached reads do not have equivalent persistence costs.
- Key-value rows compare the respective compatibility adapter with its original library. Binary cases use a single value at a time with fewer repeats for large files.
- Cold open, reopen, seed time, available heap counters and ten-subscriber timings are in the raw JSON where measured. Heap counters can be rounded or unavailable. The operating system, background jobs and browser caching affect these exploratory desktop runs.

## Reproduce

Run `npm run build`, then `npm run bench:db -- chromium`. The other browser arguments are firefox, webkit, chrome and msedge. Set SIZES to a comma-separated list of row counts and PAIRS to the number of repetitions. For a short repeat use 1000 rows and 100 pairs. Run `npm run bench:db-report` to recalculate the summary and `npm run size:db` to measure bundles. The full matrix can require substantial time and disk space. Each raw file records a workload hash and browser version.

## Qualification limits

Only the rows with completed runs appear above. Missing cells are pending. Physical phone evidence for the [compatibility builds](./databases) does not qualify the new DB. The mobile runner exercises ten checks with two contexts, including worker updates, page refill, a staged import, a compressed backup, a simulated failed request and real HTTP replication. Physical Safari and Android remain pending until both phone reports match the tested hash. Network throughput, full offline navigation, background operation and long-running conflict recovery need separate qualification.
