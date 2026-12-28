# Desktop checks after the first fixes to 1.0

[Desktop checks](desktop.json) cover 32 behaviors on each of Chromium, Firefox and WebKit. These are browser runs on Windows with the builds that fix lost values, stuck writes and extra requests in core, localForage and idb-keyval. The idb and Dexie builds are the ones of 1.0. An iPhone later ran [other checks](../2026-12-28/README.md) with these builds of core, localForage and idb-keyval.

Timings and phone reports from earlier dates stay bound to the digests of the builds that they measured. The verifier compares the current bytes with this run only.

```sh
npm run build
npm run test:phones
node bench/advanced/verify.mjs
```

## DB 2.0.1 compared with 2.0.0

[db-versions.json](db-versions.json) compares the DB of 2.0.1 with the one of 2.0.0 in Chromium 151, Firefox 153, Chrome 159, Edge 159 and WebKit 26.5 on Windows. Each case has 200 pairs of runs with 1,000 synthetic records, or 12 on the WebKit page, where every callback waits for a display frame. A ratio below 1 favors 2.0.1. The benchmark bundle has the SHA-256 digest `1fb54b870e0fe19d85d513fb90f33e0a1440ee77553a6fe3bd958ea24180903d`.

- In the first four browsers, the mean of 128 cases differed by 0.2%. Single cases ranged from 5% faster to 6% slower. Two runs of the same code differ by as much.
- On the WebKit page, a transaction that reads two rows and writes both took 77 ms instead of 111 ms. The other 15 cases took about as long as before.
- The clock of the WebKit worker moves in steps of 1 ms, so its 16 cases say little.

[Repeat the comparison](../../db/README.md#comparison-with-an-earlier-release) with the tag `v2.0.0`.
