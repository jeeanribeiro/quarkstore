# Preparing a QuarkStore release

The root workspace is private. The current RC4 archive and five scoped previews build independently. The previews remain local until the owner approves a release. Documentation deployment and package publication are independent. See the [package roadmap](ROADMAP.md).

## Build and inspect a candidate

1. Use a clean checkout of the reviewed commit. Check that the package version, release notes, download links and the archive names from their manifests agree. Keep `publishConfig.tag` set to `next` for candidates.
2. Install Node 22.12+ and run the commands below. On Linux include `--with-deps` in the Playwright install.
3. Inspect the files in the tarball. Only the manifest, license, README, changelog, compiled JavaScript and declarations belong in the package. The test installs that archive in an isolated offline consumer and checks ESM, CommonJS and TypeScript.
4. Check the SHA-256 against the archive downloaded from the published site. Record the digest alongside the commit and test evidence. Use the exact reviewed file for any subsequent publication.

```sh
npm ci
npx playwright install chromium firefox webkit
npm audit
npm run release:check
tar -tf artifacts/quarkstore-idb-1.0.0-rc.4.tgz
```

The final step of `release:check` runs an npm dry run for each exact archive, including the five scoped previews. Their tarballs, SHA-256 files and `scoped-sizes.json` stay in `artifacts/`. Only the original RC4 archive goes into the site build. No account token is needed for this check. A successful dry run cannot reserve the name or verify permission to publish.

### Current candidate checks

See the [follow-up report](SCOPED-FOLLOWUP.md) for the new Dexie and idb-keyval builds, phone results and the optional Wasm package. Run `npm run wasm:verify` separately with Rust and the `wasm32-unknown-unknown` target installed. It checks a seventh archive without changing the storage packages.

### Reviewed preview archives

These digests refer to the earlier alpha.2 key-value and alpha.3 database previews. The December 14, 2026 Windows build used Node 22.15.0 and npm 10.9.2. A clean checkout and the working tree produced identical archives after normalizing the manifests and READMEs to the repository's LF line endings. These SHA-256 values cover the complete installable files. The device reports identify the compiled JavaScript separately.

| File | SHA-256 |
| --- | --- |
| `quarkstore-core-1.0.0-alpha.2.tgz` | `fe2fb6082dd614487d6c43f7f2897be9d089b7fe7ade05669ce3f3ff92ef9a0f` |
| `quarkstore-dexie-1.0.0-alpha.3.tgz` | `f57a52167ce9c0f44adf23f2d3b1a93cefb92aca6f65a49731b7bb7ef97e58e5` |
| `quarkstore-idb-1.0.0-alpha.3.tgz` | `efeeb564f0e0d39bd10093daeae8a1ac3050f06f44a8ffc6d98f7b130c57009f` |
| `quarkstore-idb-keyval-1.0.0-alpha.2.tgz` | `c4912d1fbea34ec6e577a616bb532abdf39753cfe2b1598e1e18746ce48979c6` |
| `quarkstore-localforage-1.0.0-alpha.2.tgz` | `593ea5887300032985dd4c5e8bd094c0916090ed58a8d818298c9dfacdb85d08` |

## Compatibility checks

After building, run `npm run test:upstream` to exercise the pinned idb-keyval tests, its type assertions and the localForage data-type tests. Run `npm run test:upstream -- --full` to include the localForage API, driver, configuration, custom driver and failed initialization fixtures. The command fails on any failure, pending case or shortfall in the expected pass counts. Review `artifacts/upstream-full.json` before making compatibility claims. The networked runner installs test tooling in `.cache/upstream/`, verifies SHA-256 for tagged fixtures and uses fresh Playwright contexts. Its dependencies remain outside the distributed packages.

Use `npm run bench:apps` on an idle machine for paired downstream measurements. Compare both directions of data access before interpreting the timing distributions. See the [application protocol](bench/downstream/README.md) and [verification report](SCOPED-VERIFICATION.md). Keep the reviewed site results separate from local measurements.

Run the [database checks](bench/advanced/README.md) for the idb and Dexie previews. Verify both original suites on the pinned commits plus the production package builds, inspect any failures from earlier attempts and preserve repeat results. The names, versions and checksums for both database archives are separate from the RC4 archive.

## Registry publication

For the five scoped previews, verify the registry session with `npm whoami --registry=https://registry.npmjs.org/` and confirm the account can create public packages under [the organization scope](https://docs.npmjs.com/creating-and-publishing-an-organization-scoped-package/). Use [two-factor authentication](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/) for an interactive release. Check each exact name and version again immediately before publishing. A public registry 404 gives no information about your write permissions.

The five storage previews use the following versions. Core is at `1.0.0-alpha.3`, localForage and idb are at `1.0.0-alpha.4`, and idb-keyval and Dexie are at `1.0.0-alpha.6`. Run `node bench/advanced/verify.mjs --current` after building. It compares the [32-check phone reports](QUALIFICATION.md#physical-device-checks) with their matching desktop and module hashes. For a new build, record separate results and retain the previous reports as historical evidence.

Confirm each intended package has public access and the correct candidate tag. Review the individual tarball and checksum before any publication. Avoid publishing the workspace as a group.

For the separate, unscoped RC4 only, check the [registry entry](https://www.npmjs.com/package/quarkstore-idb), intended publisher account and two-factor authentication immediately before release. For a first publication verify availability. For later releases verify maintainers and current tags. If a different publisher controls the name, choose a new name and repeat package verification.

After explicit approval, publish the reviewed archive with public access and the `next` tag. Use the npm registry at `https://registry.npmjs.org/`. Do not store npm credentials in the repository. Verify the published version, registry integrity value, distribution tags and a fresh install by version. Stop if the installed files differ. Preserve previous versions for rollback.

Before promoting a candidate to stable, complete the [stable checklist](CONTRIBUTING.md#release-process), review performance misses, update release metadata and repeat validation. If a release is faulty, move the affected tag back to a known good version when available and publish a corrected version.

## Website

The canonical site is [jeanribeiro.dev/quarkstore](https://jeanribeiro.dev/quarkstore/). Run the release checks on a clean checkout with `QUARKSTORE_BASE=/quarkstore/`. Mount the verified contents of `site/.vitepress/dist/` at `static/quarkstore/` in the host site. Replace the previous build as a unit to remove stale pages and assets. Keep the benchmark JSON, CSV, release archive and matching SHA-256 file together. Verify page links, the migration demo and the archive digest on the public domain. Roll back by restoring the last verified directory.

GitHub Pages forwards old bookmarks to the canonical domain. Its deployment uses the Linux build from the upstream `main` branch after all three operating systems and the Wasm lab pass. Pull requests have read-only repository access.
