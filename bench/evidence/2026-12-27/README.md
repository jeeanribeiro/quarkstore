# Desktop checks after the first fixes to 1.0

[Desktop checks](desktop.json) cover 32 behaviors on each of Chromium, Firefox and WebKit. These are browser runs on Windows with the builds that fix lost values, stuck writes and extra requests in core, localForage and idb-keyval. The idb and Dexie builds are the ones of 1.0. No phone has run these builds.

Timings and phone reports from earlier dates stay bound to the digests of the builds that they measured. The verifier compares the current bytes with this run only.

```sh
npm run build
npm run test:phones
node bench/advanced/verify.mjs
```
