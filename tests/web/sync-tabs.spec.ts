import { test, expect, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { build } from 'esbuild'
import { createSyncServer } from '../../packages/sync/src/server'
import type { Operation } from '../../packages/sync/src/index'

async function fixture() {
  const bundle = await build({
    stdin: {
      contents: 'export * from "@quarkstore/db"; export {createSync} from "@quarkstore/sync"',
      resolveDir: process.cwd(),
    },
    format: 'iife',
    globalName: 'SyncTest',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  const service = createSyncServer({
    file: ':memory:',
    authorize: () => ({ id: 'alice', role: 'owner' }),
  })
  const streams = new Map<object, number>()
  // Use one HTTP/1.1 origin for the page, event stream and replication requests.
  const http = createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html')
      res.end('<!doctype html><title>Sync test</title>')
      return
    }
    if (req.url?.includes('action=events')) {
      streams.set(res, Number(req.headers['x-tab']))
      res.on('close', () => streams.delete(res))
    }
    void service.handle(req, res)
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('Expected loopback address')
  const origin = 'http://127.0.0.1:' + address.port
  const name = crypto.randomUUID()
  return {
    streams,
    url: (action: string) => origin + '/v1?workspace=demo&action=' + action,
    async install(page: Page, tab: number, drop = false) {
      if (page.url() !== origin + '/') await page.goto(origin)
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.evaluate(
        ({ tab, name, drop }) => {
          const { table, database, createSync } = (window as any).SyncTest
          const db = database(name, { version: 1, tables: { tasks: table().primaryKey('id') } })
          const pushes: Operation[] = []
          const sync = createSync(db, {
            endpoint: location.origin,
            workspace: 'demo',
            token: () => 'alice',
            tables: ['tasks'],
            automatic: tab >= 0,
            interval: 120000,
            fetch: async (url: string, init: RequestInit) => {
              const response = await fetch(url, {
                ...init,
                headers: { ...init.headers, 'x-tab': String(tab) },
              })
              if (url.includes('action=push')) {
                pushes.push(...JSON.parse(String(init.body)).operations)
                if (drop) throw Error('Lost reply')
              }
              if (!url.includes('action=events')) return response
              const heard = new TransformStream({
                transform(chunk, to) {
                  Object.assign(window, { listening: true })
                  to.enqueue(chunk)
                },
              })
              return new Response(response.body!.pipeThrough(heard), response)
            },
          })
          Object.assign(window, { db, sync, pushes })
        },
        { tab, name, drop },
      )
    },
    async close() {
      http.closeAllConnections()
      await new Promise<void>((resolve) => http.close(() => resolve()))
      await service.close()
    },
  }
}

test('six pages start on HTTP/1.1, share one stream and take over after the owner closes', async ({
  context,
  request,
}) => {
  const app = await fixture()
  const pages: Page[] = []
  try {
    for (let i = 0; i < 6; i++) {
      const page = await context.newPage()
      pages.push(page)
      await app.install(page, i)
      await page.evaluate(() => (window as any).sync.start())
    }
    await expect.poll(() => app.streams.size).toBe(1)
    const [owner] = app.streams.values()
    await pages[owner].close()
    const others = pages.filter((p) => !p.isClosed())
    await others[0].bringToFront()
    await expect.poll(() => [...app.streams.values()], { timeout: 5000 }).toEqual([expect.any(Number)])
    await expect
      .poll(() => app.streams.size === 1 && ![...app.streams.values()].includes(owner))
      .toBe(true)
    // WebKit for Windows can keep a message until the next one if it arrives right behind the
    // headers of the response, also in a page without Sync. Wait for the first message.
    const [next] = app.streams.values()
    await expect.poll(() => pages[next].evaluate(() => (window as any).listening)).toBe(true)
    const response = await request.post(app.url('push'), {
      headers: { authorization: 'Bearer alice' },
      data: {
        operations: [
          { id: 'peer', table: 'tasks', key: 'a', revision: 0, value: { id: 'a', title: 'shared' } },
        ],
      },
    })
    expect(response.ok()).toBe(true)
    await Promise.all(
      others.map((page) =>
        expect
          .poll(() => page.evaluate(() => (window as any).db.tasks.get('a')))
          .toEqual({ id: 'a', title: 'shared' }),
      ),
    )
  } finally {
    await Promise.all(pages.map((p) => p.close()))
    await app.close()
  }
})

test('a reload after a lost reply claims the identical receipt before sending the next edit', async ({
  page,
  request,
}) => {
  const app = await fixture()
  try {
    await app.install(page, -1, true)
    const original = await page.evaluate(async () => {
      const { db, sync, pushes } = window as any
      await db.tasks.put({ id: 'a', title: 'He' })
      const error = await sync.start().catch((e: Error) => e.message)
      return { error, op: pushes[0] }
    })
    expect(original.error).toBe('Lost reply')
    await page.reload()
    await app.install(page, -1)
    const state = await page.evaluate(async () => {
      const { db, sync, pushes } = window as any
      await db.tasks.put({ id: 'a', title: 'Hello' })
      await sync.start()
      return { pushes, conflicts: await sync.conflicts() }
    })
    expect(state.conflicts).toEqual([])
    expect(state.pushes).toEqual([
      original.op,
      expect.objectContaining({ revision: 1, value: { id: 'a', title: 'Hello' } }),
    ])
    const response = await request.post(app.url('pull'), {
      headers: { authorization: 'Bearer alice' },
      data: { cursor: 0 },
    })
    expect((await response.json()).changes.at(-1)).toMatchObject({
      revision: 2,
      value: { id: 'a', title: 'Hello' },
    })
  } finally {
    await page.close()
    await app.close()
  }
})
