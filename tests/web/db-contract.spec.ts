import { test, expect } from '@playwright/test'
import { build } from 'esbuild'

test('preview databases retain table names, committed revisions and per-batch markers', async ({
  page,
}) => {
  const { outputFiles } = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    globalName: 'DatabasePreview',
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const name = 'preview-' + crypto.randomUUID()
    const fields = ['publisher', 'slowPairs', 'releasePublisher']
    // Reproduce the physical schema and commit counter of 0425ba6 without
    // requiring Git history in the published tarball or a shallow CI clone.
    const open = (create = false) =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name, 1)
        req.onerror = () => reject(req.error)
        if (create)
          req.onupgradeneeded = () => {
            req.result.createObjectStore('$quark').put(3, 'revision')
            for (const field of fields)
              req.result.createObjectStore(field, { keyPath: 'id' }).put({ id: 1, title: field })
          }
        req.onsuccess = () => resolve(req.result)
      })
    ;(await open(true)).close()
    const { database, table } = (window as any).DatabasePreview
    const db = database(name, {
      version: 1,
      tables: Object.fromEntries(fields.map((f) => [f, table().primaryKey('id')])),
    })
    const events: number[][] = []
    let stop: undefined | (() => void)
    try {
      const values = await Promise.all(fields.map(async (f) => (await db[f].get(1)).title))
      await db.publisher.update(1, (x: unknown) => x)
      const revision = await db.metadata('revision')
      stop = db.observe((e: any) => events.push([e.revision, e.changes.length]))
      await db.slowPairs.bulkPut([
        { id: 2, title: 'second' },
        { id: 3, title: 'third' },
      ])
      await db.slowPairs.bulkDelete([1, 2])
      db.close()
      const raw = await open()
      try {
        const tx = raw.transaction(['$quark', 'slowPairs'])
        const counter = tx.objectStore('$quark').get('revision')
        const records = tx.objectStore('slowPairs').getAll()
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
        return { values, revision, events, final: counter.result, records: records.result }
      } finally {
        raw.close()
      }
    } finally {
      stop?.()
      db.close()
      indexedDB.deleteDatabase(name)
    }
  })
  expect(result).toEqual({
    values: ['publisher', 'slowPairs', 'releasePublisher'],
    revision: 4,
    events: [
      [5, 1],
      [6, 1],
    ],
    final: 6,
    records: [{ id: 3, title: 'third' }],
  })
})
