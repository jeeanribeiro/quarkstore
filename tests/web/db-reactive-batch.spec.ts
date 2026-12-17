import { test, expect } from '@playwright/test'
import { build } from 'esbuild'

test('native multi-get and live batches agree with the committed top 50', async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export * from "@quarkstore/db";export {live} from "@quarkstore/reactive"',
      resolveDir: process.cwd(),
    },
    format: 'iife',
    globalName: 'StorageTest',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { table, database, live } = (window as any).StorageTest
    const db = database('batch-' + crypto.randomUUID(), {
      version: 1,
      tables: {
        items: table().primaryKey('id').index(['group', 'score']).index('slug', { unique: true }),
      },
    })
    const row = (id: number, score = id) => ({ id, score, group: 'a', slug: String(id) })
    const s = db.items
    const q = s.where({ group: 'a' }).orderBy('score', 'desc').limit(50)
    const sizes: number[] = []
    const patches: string[] = []
    db.diagnostics.add(({ type }: { type: string }) => {
      if (type === 'invalidate' || type === 'patch') patches.push(type)
    })
    let sub
    try {
      await s.bulkPut([...Array.from({ length: 100 }, (_, i) => row(i)), row(1.4), row(1.5)])
      const dense = await s.getMany([1, 2, 3, 4])
      const sparse = await s.getMany([2, 1.4, 2, 101])
      const view = live(q)
      let done: () => void
      const ready = () =>
        new Promise<void>((resolve) => {
          done = resolve
        })
      const first = ready()
      sub = view.subscribe((rows: unknown[]) => {
        sizes.push(rows.length)
        done()
      })
      await first
      await s.bulkPut([row(1, 201), row(2, 201), row(1, 202)])
      const equal = async () =>
        JSON.stringify(view.getSnapshot().data) === JSON.stringify(await q.toArray())
      const merged = await equal()
      let reason = ''
      try {
        await s.bulkPut([row(3, 300), { ...row(4), slug: '5' }])
      } catch (e) {
        reason = (e as DOMException).name
      }
      const afterFailure = await equal()
      const refill = ready()
      await s.bulkDelete([1, 2])
      await refill
      return {
        dense: dense.map((r: any) => r.id),
        sparse: sparse.map((r: any) => r?.id ?? null),
        independent: sparse[0] !== sparse[2],
        sizes,
        patches,
        merged,
        reason,
        afterFailure,
        afterRemoval: await equal(),
      }
    } finally {
      sub?.unsubscribe()
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(result).toEqual({
    dense: [1, 2, 3, 4],
    sparse: [2, 1.4, 2, null],
    independent: true,
    sizes: [50, 50, 50],
    patches: ['patch', 'invalidate'],
    merged: true,
    reason: 'ConstraintError',
    afterFailure: true,
    afterRemoval: true,
  })
})
