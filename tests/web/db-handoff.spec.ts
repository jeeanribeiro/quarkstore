import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import type { Commit } from '../../packages/db/src/index'

test('handoff, abort and reopen retain one cross-context invalidation per commit', async ({
  page,
  context,
}) => {
  const bundle = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'MobileDB',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  const peer = await context.newPage()
  const name = 'handoff-' + crypto.randomUUID()
  await Promise.all([page.goto('./studio/vanilla.html'), peer.goto('./studio/vanilla.html')])
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await peer.evaluate((name) => {
    const observer = new BroadcastChannel('quark:' + name)
    const events: any[] = []
    Object.assign(window, { observer, events })
    observer.onmessage = ({ data }) => events.push(data)
  }, name)
  const state = await page.evaluate(async (name) => {
    const { database, table } = (window as any).MobileDB
    const connect = () =>
      database(name, {
        version: 1,
        tables: { rows: table().primaryKey('id').index('n', { unique: true }) },
      })
    const a = connect(),
      b = connect(),
      watcher = connect(),
      seen: number[] = []
    const stop = watcher.observe((e: any) => seen.push(e.revision))
    try {
      await a.rows.bulkPut([
        { id: 1, n: 0 },
        { id: 2, n: 100 },
      ])
      for (let i = 1; i <= 6; i++) {
        await b.rows.update(1, (r: any) => ({ ...r, n: r.n + 1 }))
        await a.rows.put({ id: 2, n: 100 + i })
      }
      a.close()
      let error = ''
      try {
        await b.transaction(['rows'], (t: any) => {
          t.rows.update(1, (r: any) => ({ ...r, n: 7 }))
          t.rows.update(1, (r: any) => ({ ...r, n: 106 }))
        })
      } catch (e) {
        error = (e as DOMException).name
      }
      await b.transaction(['rows'], (t: any) => {
        for (let i = 0; i < 4; i++) t.rows.update(1, (r: any) => ({ ...r, n: r.n + 1 }))
      })
      await a.rows.put({ id: 2, n: 110 })
      return { seen, error, row: await a.rows.get(1), revision: await b.metadata('revision') }
    } finally {
      stop()
      watcher.close()
      a.close()
      b.close()
      indexedDB.deleteDatabase(name)
    }
  }, name)
  const revisions = Array.from({ length: 15 }, (_, i) => i + 1)
  expect(state).toEqual({
    seen: revisions,
    error: 'ConstraintError',
    row: { id: 1, n: 10 },
    revision: 15,
  })
  await peer.waitForFunction(() => (window as any).events.length >= 15)
  const messages: Commit[] = await peer.evaluate(() => {
    ;(window as any).observer.close()
    return (window as any).events
  })
  expect(messages.map((e) => e.revision).sort((a, b) => a - b)).toEqual(revisions)
  for (const e of messages) {
    expect(e.external).toBe(true)
    expect(e.changes).toEqual([{ table: 'rows' }])
  }
  await peer.close()
})
