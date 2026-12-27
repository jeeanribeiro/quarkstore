# Releasing QuarkStore

QuarkStore uses npm workspaces and public, versioned packages. The workspace root is private. A push or tag does not publish to npm.

## Prepare

Publish candidates from a release branch so `main` and the public site it deploys stay on the stable release. Merge the branch into `main` only with the stable versions. In the branch README, say that it describes a candidate and show how to install it with `npm install @quarkstore/db@next` or `npm install --save-exact @quarkstore/db@2.0.0-rc.1`.

1. Set each package's version and `publishConfig.tag` together. Use `x.y.z` with `latest` for stable releases and `x.y.z-rc.n` with `next` for candidates. Pin internal dependencies to their exact workspace versions. Update the package documentation and changelog, refresh the lockfile and review its diff.
2. Use a clean checkout and the [contributor setup](CONTRIBUTING.md). Build the codec with `npm run wasm:build`. Run `npm run release:check` and check CI for each OS. Only unpublished versions get a dry run. CI's `npm run release:artifacts` reports changed bytes under published versions. Both `release:check` and `release:pack` reject them. All three require the public registry.
3. Review the package licenses, generated README, exports and tarballs. Verify the DB contract, consumer checks and benchmark claims. When the DB changed, [compare it with the last release](bench/db/README.md#comparison-with-an-earlier-release). Record device or browser coverage gaps explicitly.
4. Keep `artifacts/release.json` and `artifacts/SHA256SUMS` with all 15 reviewed files. The manifest records each package's tag and checks the embedded name. npm gives quarkstore-idb and @quarkstore/idb the same default filename, so the scoped archive has a scoped- prefix on disk.

## Publish the reviewed bytes

Use the authenticated npm account with access to the scope and the standalone package. Verify the account with `npm whoami` and the organization with `npm org ls quarkstore`. Never put credentials into issues, commits or CI logs.

Submit only the archives under **To publish**, in the order shown. Check each digest and tag. With a supported CLI, use [npm staged publishing](https://docs.npmjs.com/staged-publishing/). For example, use the first command for a candidate and the second for the later stable release.

```sh
npm stage publish ./artifacts/quarkstore-db-2.0.0-rc.1.tgz --tag next --access public --ignore-scripts --registry=https://registry.npmjs.org/
npm stage publish ./artifacts/quarkstore-db-2.0.0.tgz --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
```

Review the staged names, versions, checksums, access and tags before approving. Wait for registry validation. A placeholder version or successful upload alone does not establish availability. If interrupted, compare the staged list with the live registry before resuming. Never attempt to overwrite a published version.

## Verify and deploy

- After publishing the stable versions, run `npm dist-tag rm <name> next` for each package that had a candidate. Keep `next` if it already points to a candidate for a later release.
- Run `npm run release:verify` with the original archives. Stable versions must be `latest`. Candidates must be `next` while `latest` remains stable. The check compares SHA-512 integrity and the SHA-256 of each download. Run `npm run release:consumer` to install exact versions in a fresh project and execute the README examples.
- To promote a candidate, assign new stable versions, update the exact internal pins, set `publishConfig.tag` back to `latest` and refresh the lockfile. Repeat preparation, review, publication and verification with the new archives before merging to `main`.
- Sign the release tag at the tested commit. Attach the exact archives, JSON manifest and checksums. Describe functional limits, slower cases and migration risks.
- Set `QUARKSTORE_BASE=/quarkstore/` and point `QUARKSTORE_RELEASE_DIR` at the directory containing the verified archives and `release.json` before running `npm run docs:build`. The build checks the archive digests, versions, exports and dependencies. Without this directory it uses local packs for development. Compare the public catalog and downloads with the reviewed digests. Deploy only the QuarkStore subtree of the website. Verify the production homepage, documentation and agent resources.
- For a regression, preserve the affected artifacts, communicate the impact, restore the previous working site if appropriate and ship a tested patch version. Never silently change historical benchmark data.
