# QuarkStore DevTools

[Documentation](https://jeanribeiro.dev/quarkstore/platform/devtools) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/devtools) · MIT

```sh
npm install @quarkstore/devtools @quarkstore/db
```

Load the inspector on demand in development. No framework is required.

```ts
if (import.meta.env.DEV) {
  const { attachDevtools } = await import('@quarkstore/devtools')
  const inspector = attachDevtools(db, { capacity: 200, slow: 16 })
  inspector.explain(query)
  console.log(inspector.report())
  // Call inspector.destroy() on teardown.
}
```

Select a table, page through its records or use the reveal control. The embedded Shadow DOM panel uses system colors. Press Escape to close. Pass a container to mount inline. The timeline shows events since attachment, transaction timings, live subscriptions, invalidation reasons, and sync counters. The local p50 and p95 include captured operation timings. Storage estimates refer to the origin. Export excludes rows, keys and query values. Revealing records or inspecting a query may expose private content on screen.
