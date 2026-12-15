# QuarkStore DB qualification

Use Node 22.15 or newer. Install workspace dependencies with `npm ci`. Install the Playwright browsers and the Chrome and Edge channels you plan to run. Build storage packages with `npm run build`. Install the Rust wasm32-unknown-unknown target before `npm run wasm:build`.

## Desktop

- `npm run bench:db -- chromium` runs the page workload. Set SIZES and PAIRS for smaller comparisons. Default sizes are 100, 1000, 10000, 100000 and 1000000. A large run can take hours on some engines. The harness isolates each run in a temporary persistent browser profile. It writes completed volumes as it goes.
- Set WORKER=1, SKIP_EXTRAS=1 and SIZES=1000 for the five-browser worker comparison. Run with PAIRS=40 and then PAIRS=100. On Windows WebKit, page callbacks can take much longer than worker callbacks. Preserve that distinction in reports.
- `npm run bench:sync` measures real loopback traffic and SQLite on Chromium. `npm run test:sync-app` runs the Svelte example in independent profiles.
- `npm run bench:db-report` calculates 1,000 paired bootstrap resamples, latency ratios, strict win counts and percentiles. `npm run size:db -- --wasm` measures both JS bundlers and the binary.
- `npm run coverage` runs compatibility gates and a separate preview report. Run the complete local suite with `npm run verify`. A single invocation of the CLI uses the npm environment for packing.

The initial main-page runs used the early engine before compound-prefix corrections. The shared browser workload begins with SHA-256 2c643c746073. Worker runs use the corrected build with digest prefix 3096b48d9. Read each raw JSON file for the full browser version and bundle digest. Small values, quantized timers, overlapping background tasks and repeated writes can affect the outcome. Treat these as exploratory measurements.

## Physical devices

Install the existing QR dependency with `npm ci --prefix bench/advanced --workspaces=false --ignore-scripts`. Run `npm run test:db-phones` without arguments to verify two contexts on each desktop engine. Run `npm run test:db-phones -- 192.168.1.23` with this computer's actual private Wi-Fi address for LAN testing. Use a trusted test network. The server defaults to an ephemeral port and a random session URL. It runs for one hour and stores only synthetic test documents in an in-memory SQLite database.

Open `artifacts/db-phones.png` on the computer. Scan it from Safari on iPhone and Chrome on Android. Keep both pages visible until both have received a peer document. An initial report has nine checks and a full report has ten. Inspect both user agents, session provenance, results, errors and the SHA-256 manifest in `artifacts/devices-<hash>`. A second browser context can satisfy the peer check. Confirm the devices manually before classifying a run as physical. Avoid sharing the LAN link or recording the temporary token. No phone performance data is inferred from desktop results.

## Limits

The page and worker volume matrices are partial. The sync backlog uses small JSON documents and loopback, with no network shaping. Heap counters are coarse where available. Browser automation does not measure power consumption or prove universal compatibility. The reference server is intended for single-instance testing. Recheck quotas, cold restore, user isolation and permission revocation against the target deployment.
