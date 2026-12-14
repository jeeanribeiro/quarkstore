# Changelog

## 1.0.0-rc.3 · 2026-12-14

- Prefer direct gets for widely spaced sequence IDs and recurring sparse ranges. Keep one short-lived key hint per handle and always verify a range before fetching its values.
- Skip redundant small primitive puts within a single atomic batch on plain stores. Keep clone checks, indexed constraints, independent transactions and notifications. Remove duplicate deletes within `deleteMany`.
- Start committing `update` after its final put, and compatible Blob writes after preparation. Keep promises tied to transaction completion.
- Compare three releases on dense, sparse, unique and repeated keys. The public interface, dependency count and storage format are unchanged.

## 1.0.0-rc.2 · 2026-12-13

- Reduce the number of IndexedDB calls for large, dense reads. Preserve input order, missing keys and independent copies for duplicates. Sparse lists can incur one additional key probe.
- Reduce overhead for single requests. Start commit early for synchronous writes when supported, while waiting for transaction completion before resolving. Default isolation remains independent.
- Include a reproducible comparison with RC1 and benchmark separate LZ4, Zstandard and MessagePack WebAssembly modules in the source repository. No changes to the storage format or public API. No Wasm dependency in the package.

## 1.0.0-rc.1 · 2026-12-13

- Typed IndexedDB stores with independent writes, explicit bulk methods and optional atomic microtask batching.
- IndexedDB compatibility entry point for localForage, including existing-only preflight.
- Isolated TTL and LRU caches, commit notifications via BroadcastChannel and local diagnostics.
- ESM, CommonJS, browser globals, declarations, bilingual guides and a browser benchmark suite.

Release candidate. Stable release remains subject to the device checks in CONTRIBUTING.md.
