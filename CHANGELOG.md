# Changelog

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
