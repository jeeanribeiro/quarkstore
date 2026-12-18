import { test, expect } from '@playwright/test'
import { build } from 'esbuild'

test('React keeps the last result while loading and releases conditional subscriptions', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `
    export {createElement, StrictMode} from 'react'
    export {hydrateRoot} from 'react-dom/client'
    export {useQuery,useLive} from '@quarkstore/react'
    export {database,table} from '@quarkstore/db'
    export {live} from '@quarkstore/reactive'
   `,
      resolveDir: process.cwd(),
    },
    format: 'iife',
    globalName: 'Api',
    bundle: true,
    write: false,
    tsconfigRaw: {},
    define: { 'process.env.NODE_ENV': '"development"' },
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    type Api = typeof import('react') &
      typeof import('react-dom/client') &
      typeof import('@quarkstore/db') &
      typeof import('@quarkstore/react') &
      typeof import('@quarkstore/reactive')
    const { database, table, createElement, hydrateRoot, StrictMode, useQuery, useLive, live } = (
      window as Window & typeof globalThis & { Api: Api }
    ).Api
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: { rows: table<{ id: number; group: string }>().primaryKey('id').index('group') },
    })
    const host = document.body.appendChild(document.createElement('main'))
    host.innerHTML = '<p>/false//0/</p>'
    const seen: string[] = [],
      errors: string[] = []
    let active = 0
    db.diagnostics.add((e) => {
      if (e.type === 'subscribe') active++
      if (e.type === 'unsubscribe') active--
    })
    await db.rows.bulkPut([
      { id: 1, group: 'a' },
      { id: 2, group: 'b' },
    ])
    function View({ group }: { group: string | null }) {
      const q = group === null ? null : db.rows.where({ group })
      const kept = useQuery(q, { keepPrevious: true }),
        normal = useQuery(q)
      const count = useLive(() => live(db, ['rows'], (tx) => tx.rows.count()), [])
      const text = [
        group,
        kept.loading,
        kept.data.map((r) => r.group),
        normal.data.length,
        count.data,
      ].join('/')
      seen.push(text)
      return createElement('p', null, text)
    }
    const tree = (group: string | null) => createElement(StrictMode, {}, createElement(View, { group }))
    const root = hydrateRoot(host, tree(null), { onRecoverableError: (e) => errors.push(String(e)) })
    const wait = async (text: string) => {
      for (let i = 0; i < 200; i++) {
        if (host.textContent === text) return
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      throw Error('Unexpected state ' + host.textContent)
    }
    try {
      await wait('/false//0/2')
      root.render(tree('a'))
      await wait('a/false/a/1/2')
      root.render(tree('b'))
      await wait('b/false/b/1/2')
      root.render(tree(null))
      await wait('/false//0/2')
    } finally {
      root.unmount()
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
    return { seen, errors, active }
  })
  expect(result.seen).toContain('b/true/a/0/2')
  expect(result.seen).not.toContain('b/true//0/2')
  expect(result.errors).toEqual([])
  expect(result.active).toBe(0)
})
