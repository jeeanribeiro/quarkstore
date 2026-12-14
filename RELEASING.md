# Preparing a QuarkStore release

The root workspace is private. Only the reviewed `quarkstore-idb` tarball is intended for npm. Documentation deployment and package publication are independent.

## Build and inspect a candidate

1. Use a clean checkout of the reviewed commit. Check that the package version, release notes, download links and the expected archive in `release:check` agree. Keep `publishConfig.tag` set to `next` for candidates.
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

The final npm operation in `release:check` is a dry run. No account token is needed for this check. A successful dry run cannot reserve the name or verify permission to publish.

## Registry publication

Check the [registry entry](https://www.npmjs.com/package/quarkstore-idb), intended publisher account and two-factor authentication immediately before release. For a first publication verify availability. For later releases verify maintainers and current tags. If a different publisher controls the name, choose a new name and repeat package verification.

After explicit approval, publish the reviewed archive with public access and the `next` tag. Use the npm registry at `https://registry.npmjs.org/`. Do not store npm credentials in the repository. Verify the published version, registry integrity value, distribution tags and a fresh install by version. Stop if the installed files differ. Preserve previous versions for rollback.

Before promoting a candidate to stable, complete the [stable checklist](CONTRIBUTING.md#release-process), review performance misses, update release metadata and repeat validation. If a release is faulty, move the affected tag back to a known good version when available and publish a corrected version.

## Website

The canonical site is [jeanribeiro.dev/quarkstore](https://jeanribeiro.dev/quarkstore/). Run the release checks on a clean checkout with `QUARKSTORE_BASE=/quarkstore/`. Mount the verified contents of `site/.vitepress/dist/` at `static/quarkstore/` in the host site. Replace the previous build as a unit to remove stale pages and assets. Keep the benchmark JSON, CSV, release archive and matching SHA-256 file together. Verify page links, the migration demo and the archive digest on the public domain. Roll back by restoring the last verified directory.

GitHub Pages forwards old bookmarks to the canonical domain. Its deployment uses the Linux build from the upstream `main` branch after all three operating systems and the Wasm lab pass. Pull requests have read-only repository access.
