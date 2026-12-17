# Releasing QuarkStore

QuarkStore uses npm workspaces and public, versioned packages. The workspace root is private. A push or tag does not publish to npm.

## Prepare

1. Update versions, internal dependencies, package documentation and the changelog. Use stable semver with the latest tag. Refresh the lockfile and review its diff.
2. Use a clean checkout and the [contributor setup](CONTRIBUTING.md). Build the codec with `npm run wasm:build`. Run `npm run release:check` and check CI for each OS. The local command performs dry runs only.
3. Review the package licenses, generated README, exports and tarballs. Verify the DB contract, consumer checks and benchmark claims. Record device or browser coverage gaps explicitly.
4. Keep `artifacts/release.json` and `artifacts/SHA256SUMS` with the reviewed files. The manifest checks the embedded package names. npm gives quarkstore-idb and @quarkstore/idb the same default filename, so the scoped archive has a scoped- prefix on disk.

## Publish the reviewed bytes

Use the authenticated npm account with access to the scope and the standalone package. Verify the account with `npm whoami` and the organization with `npm org ls quarkstore`. Never put credentials into issues, commits or CI logs.

Follow the dependency order in the release manifest. Check the digest before submitting each archive. For staged publishing, use a supported npm CLI with [npm staged publishing](https://docs.npmjs.com/staged-publishing/). A single package example follows.

```sh
npm stage publish ./artifacts/quarkstore-db-1.0.0.tgz --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
```

Review the staged names, versions, checksums, access and tags before approving. Wait for registry validation. A placeholder version or successful upload alone does not establish availability. If interrupted, compare the staged list with the live registry before resuming. Never attempt to overwrite a published version.

## Verify and deploy

- Run `npm run release:verify` from the checkout with the original archives. This checks latest, SHA-512 integrity and the SHA-256 of each download. Run `npm run release:consumer` to install by version in a fresh project and execute the README examples.
- Sign the release tag at the tested commit. Attach the exact archives, JSON manifest and checksums. Describe functional limits, slower cases and migration risks.
- Set `QUARKSTORE_BASE=/quarkstore/` and point `QUARKSTORE_RELEASE_DIR` at the directory containing the verified archives and `release.json` before running `npm run docs:build`. The build checks the archive digests, versions, exports and dependencies. Without this directory it uses local packs for development. Compare the public catalog and downloads with the reviewed digests. Deploy only the QuarkStore subtree of the website. Verify the production homepage, documentation and agent resources.
- For a regression, preserve the affected artifacts, communicate the impact, restore the previous working site if appropriate and ship a tested patch version. Never silently change historical benchmark data.
