import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium, firefox, webkit } from 'playwright'
import { createSyncServer, demoCredentials, restoreBackup } from '@quarkstore/sync/server'
import { bundle } from './sync-baseline.mjs'

export const flush = (page) => page.evaluate(() => sync.flush())
// Catch the expected failure in the page. Firefox reports uncaught evaluation rejections as page errors.
export async function refused(page, pattern) {
  const error = await page.evaluate(() => sync.flush().catch((error) => error.message))
  assert.match(error, pattern)
}
export const put = (page, rows) => page.evaluate((data) => db.tasks.bulkPut(data), rows)
export const remove = (page, keys) => page.evaluate((ids) => db.tasks.bulkDelete(ids), keys)

export async function fixture(engine, run) {
  const code = await bundle()
  const server = readFileSync(new URL(import.meta.resolve('@quarkstore/sync/server')))
  const sha256 = createHash('sha256').update(code).update(server).digest('hex')
  const browser = await { chromium, firefox, webkit }[engine].launch()
  const dir = mkdtempSync(join(tmpdir(), 'quark-sync-'))
  const { authorize, token } = demoCredentials('demo', 26 * 3600000)
  const path = () => join(dir, crypto.randomUUID() + '.sqlite')
  let file = path(),
    service,
    sql
  const errors = []
  const http = createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html')
      res.end('<!doctype html><title>Sync</title>')
    } else if (!service) {
      res.writeHead(503).end()
    } else {
      service.handle(req, res).catch((e) => {
        errors.push(e.message)
        res.destroy()
      })
    }
  })

  async function stop() {
    const old = service
    service = undefined
    sql?.close()
    sql = undefined
    await old?.close()
  }
  function start(maxStorage) {
    assert(!service)
    service = createSyncServer({
      file,
      authorize,
      maxStorage,
      requestsPerMinute: 1000000,
      receiptRetentionMs: 0,
    })
    sql = new DatabaseSync(file, { readOnly: true })
  }
  const revision = () => sql.prepare("SELECT seq FROM sqlite_sequence WHERE name='log'").get()?.seq ?? 0
  function integrity() {
    assert.equal(sql.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  }
  const name = crypto.randomUUID()
  async function tab(context, automatic = false) {
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('crash', () => errors.push('Page crashed'))
    await page.goto('http://127.0.0.1:' + http.address().port)
    await page.addScriptTag({ content: code })
    await page.evaluate(
      async ({ name, token, automatic }) => {
        const { database, table, createSync } = window.candidate
        const db = database(name, { version: 1, tables: { tasks: table().primaryKey('id') } })
        const sync = createSync(db, {
          endpoint: location.origin,
          workspace: 'demo',
          token: () => token,
          tables: ['tasks'],
          automatic,
          fetch: async (url, init) => {
            const response = await fetch(url, init)
            if (window.fault && url.includes('action=push') && response.ok) {
              await response.text()
              const fault = window.fault
              window.fault = undefined
              if (fault === 'hang') {
                window.committed = true
                return new Promise(() => {})
              }
              throw Error('Lost push response')
            }
            return response
          },
        })
        Object.assign(window, { db, sync })
        await sync.start()
      },
      { name, token, automatic },
    )
    return page
  }

  // The expected state comes from the workload, never from a successful replica.
  async function verify(pages, expected, head) {
    assert.deepEqual(errors, [])
    assert.equal(revision(), head, 'Unexpected number of committed revisions')
    const rows = sql.prepare('SELECT w,t,k,v FROM docs').all()
    const live = new Map()
    for (const { w, t, k, v } of rows) {
      assert.equal(w, 'demo')
      assert.equal(t, 'tasks')
      if (v !== 'null') live.set(JSON.parse(k), JSON.parse(v))
    }
    assert.deepEqual(live, expected, 'SQLite contents')
    await Promise.all(
      pages.map(async (page, i) => {
        const { pending, conflicts, rows, cursor } = await page.evaluate(async () => {
          const { pending, conflicts } = await sync.stats()
          return {
            pending,
            conflicts,
            rows: await db.tasks.toArray(),
            cursor: await db.metadata('cursor'),
          }
        })
        assert.equal(pending, 0, 'Pending edits on page ' + i)
        assert.equal(conflicts, 0, 'Open conflicts on page ' + i)
        assert.equal(cursor ?? 0, head, 'Cursor on page ' + i)
        assert.equal(rows.length, expected.size)
        assert.deepEqual(new Map(rows.map((row) => [row.id, row])), expected, 'IndexedDB on page ' + i)
      }),
    )
  }
  try {
    start()
    // This origin survives service restarts. Check its port before opening any browser tabs.
    for (let attempt = 1; ; attempt++) {
      http.listen(0, '127.0.0.1')
      await once(http, 'listening')
      try {
        await fetch('http://127.0.0.1:' + http.address().port, { method: 'HEAD' })
        break
      } catch (error) {
        if (error.cause?.message !== 'bad port' || attempt === 16) throw error
        await new Promise((resolve) => http.close(resolve))
      }
    }
    await run({
      browser,
      sha256,
      tab,
      verify,
      revision,
      integrity,
      start,
      stop,
      compact: () => service.compact('demo'),
      liveBytes: () =>
        sql
          .prepare(
            'SELECT coalesce(sum(length(cast(v AS blob))+length(t)+length(k)+32),0) AS bytes FROM docs',
          )
          .get().bytes,
      backup() {
        const snapshot = path()
        service.backup(snapshot)
        return async () => {
          await stop()
          file = path()
          restoreBackup(snapshot, file)
          start()
        }
      },
    })
    integrity()
    assert.deepEqual(errors, [])
  } finally {
    http.closeAllConnections()
    http.close()
    await stop()
    await browser.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
