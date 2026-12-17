import { test, expect } from '@playwright/test'
import { build } from 'esbuild'

test('atomic writes, aborts and duplicate page keys on native IndexedDB', async ({ page }) => {
  const bundle = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'QuarkTest',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { database, table } = (window as any).QuarkTest
    const db = database('atomic', {
      version: 1,
      tables: { items: table().primaryKey('id').index('slug', { unique: true }).index('n') },
    })
    const items = db.items,
      rows = Array.from({ length: 10 }, (_, id) => ({ id, n: 0, slug: String(id) }))
    await items.bulkPut(rows)
    const errors = []
    for (const op of [
      () =>
        items.bulkPut([
          { ...rows[0], id: 11, slug: '11' },
          { ...rows[0], id: 12 },
        ]),
      () => items.update(1, (v: any) => ({ ...v, slug: '2' })),
      () =>
        db.transaction(['items'], (t: any) => {
          t.items.delete(3)
          t.items.update(2, (v: any) => ({ ...v, slug: '1' }))
        }),
    ]) {
      try {
        await op()
      } catch (error) {
        errors.push((error as DOMException).name)
      }
    }
    const revision = await db.metadata('revision')
    const saved = await items.toArray()
    const q = items.where({ n: 0 }).limit(5)
    const first = await q.page()
    await items.delete(4)
    const next = await q.page(first.cursor)
    await Promise.all(
      Array.from({ length: 15 }, () => items.update(0, (v: any) => ({ ...v, n: v.n + 1 }))),
    )
    const n = (await items.get(0)).n
    const finalRevision = await db.metadata('revision')
    db.close()
    return {
      errors,
      revision,
      same: JSON.stringify(saved) === JSON.stringify(rows),
      page: next.rows.map((r: any) => r.id),
      n,
      finalRevision,
    }
  })
  expect(result).toEqual({
    errors: ['ConstraintError', 'ConstraintError', 'ConstraintError'],
    revision: 1,
    same: true,
    page: [5, 6, 7, 8, 9],
    n: 15,
    finalRevision: 17,
  })
})

test('independent connections cannot publish a stale revision after pipelined puts', async ({
  page,
}) => {
  const bundle = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'QuarkTest',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { database, table } = (window as any).QuarkTest
    const make = () =>
      database('writers', {
        version: 1,
        tables: { items: table().primaryKey('id').index('slug', { unique: true }) },
      })
    const a = make(),
      b = make()
    try {
      await a.items.add({ id: 0, slug: 'taken' })
      await Promise.all([a.open(), b.open()])
      const outcomes = await Promise.allSettled(
        Array.from({ length: 18 }, (_, i) =>
          (i % 2 ? a : b).items.put({ id: i + 1, slug: i % 6 === 2 ? 'taken' : String(i) }),
        ),
      )
      const first = await b.metadata('revision')
      a.close()
      await b.items.delete(1)
      await a.items.put({ id: 19, slug: 'last' })
      return [
        outcomes.filter((x) => x.status === 'rejected').length,
        first,
        await b.metadata('revision'),
        await b.items.count(),
      ]
    } finally {
      a.close()
      b.close()
    }
  })
  expect(result).toEqual([3, 16, 18, 16])
})

test('queued puts and dependent updates share one commit with or without local observers', async ({
  page,
}) => {
  const bundle = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'QuarkTest',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { database, table } = (window as any).QuarkTest
    const runs = []
    for (const observe of [false, true]) {
      const db = database('queue-' + observe, {
        version: 1,
        tables: {
          items: table().primaryKey('id', { autoIncrement: true }).index('slug', { unique: true }),
        },
      })
      const events: any[] = []
      const off = observe ? db.observe((c: any) => events.push(c)) : undefined
      try {
        await db.transaction(['items'], (t: any) => {
          t.items.add({ slug: 'a', n: 0 })
          t.items.put({ slug: 'b', n: 3 })
          t.items.update(1, (r: any) => ({ ...r, n: r.n + 1 }))
          t.items.update(1, (r: any) => ({ ...r, n: r.n + 1 }))
          t.items.delete(2)
        })
        let error
        try {
          await db.transaction(['items'], (t: any) => {
            t.items.add({ slug: 'c', n: 5 })
            t.items.add({ slug: 'a', n: 6 })
            t.items.clear()
          })
        } catch (e) {
          error = (e as DOMException).name
        }
        runs.push([
          error,
          await db.items.count(),
          (await db.items.get(1)).n,
          await db.metadata('revision'),
          events.map((e) => e.changes.map((c: any) => c.key)),
        ])
      } finally {
        off?.()
        db.close()
      }
    }
    return runs
  })
  expect(result).toEqual([
    ['ConstraintError', 1, 2, 1, []],
    ['ConstraintError', 1, 2, 1, [[1, 2, 1, 1, 2]]],
  ])
})

test('a rejected intermediate index change stops a chain across two writing connections', async ({
  page,
}) => {
  const module = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'QuarkTest',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: module.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { database, table } = (window as any).QuarkTest
    const open = () =>
      database('chain-rollback', {
        version: 1,
        tables: { items: table().primaryKey('id').index('name', { unique: true }) },
      })
    const a = open(),
      b = open()
    const seen: number[] = []
    let rejected,
      unexpected = false
    try {
      await a.items.put({ id: 1, name: 'first', n: 0 })
      await b.items.put({ id: 2, name: 'other', n: 0 })
      try {
        await a.transaction(['items'], (tx: any) => {
          tx.items.update(1, (v: any) => ({ ...v, n: 1 }))
          tx.items.update(1, (v: any) => ({ ...v, name: 'other' }))
          tx.items.update(1, (v: any) => {
            unexpected = true
            return { ...v, name: 'recovered' }
          })
        })
      } catch (e) {
        rejected = (e as DOMException).name
      }
      const afterAbort = await b.metadata('revision')
      await b.transaction(['items'], (tx: any) => {
        for (let i = 0; i < 4; i++)
          tx.items.update(1, (row: any) => {
            seen.push(row.n)
            const next = { ...row, n: row.n + 1 }
            queueMicrotask(() => {
              next.n = 100
            })
            return next
          })
      })
      await a.items.put({ id: 2, name: 'other', n: 1 })
      return {
        rejected,
        unexpected,
        afterAbort,
        seen,
        n: (await a.items.get(1)).n,
        revision: await b.metadata('revision'),
      }
    } finally {
      a.close()
      b.close()
    }
  })
  expect(result).toEqual({
    rejected: 'ConstraintError',
    unexpected: false,
    afterAbort: 2,
    seen: [0, 1, 2, 3],
    n: 4,
    revision: 4,
  })
})
