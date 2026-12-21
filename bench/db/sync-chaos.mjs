import assert from 'node:assert/strict'
import { flush, put, refused, remove } from './sync-fixture.mjs'

export async function chaos(f, { rounds, random, report, percentiles, checkpoint }) {
  const context = await f.browser.newContext()
  let a = await f.tab(context)
  const sibling = await f.tab(context)
  const b = await f.tab(await f.browser.newContext())
  const expected = new Map()
  const times = {}
  const sequence = (report.sequence = [])
  report.rounds = rounds
  report.resolved = 0
  let head = 0
  async function write(page, ...rows) {
    await put(page, rows)
    for (const row of rows) expected.set(row.id, row)
    head += rows.length
  }
  async function settle() {
    await flush(a)
    await flush(b)
    await f.verify([a, sibling, b], expected, head)
  }
  const get = (page, id) => page.evaluate((id) => db.tasks.get(id), id)
  const pending = (page) => page.evaluate(async () => (await sync.stats()).pending)
  const lose = async (page) => {
    await page.evaluate(() => {
      window.fault = 'drop'
    })
    await refused(page, /Lost push response/)
  }
  const cases = {
    async offline(id) {
      await context.setOffline(true)
      try {
        await write(a, { id, n: 1 })
        const latest = { id, n: random(1000) + 2 }
        await put(sibling, [latest])
        expected.set(id, latest)
        await refused(a, /fetch|offline|network|load failed|internet/i)
        assert.equal(await pending(sibling), 1)
        await write(b, { id: id + '-peer' })
        await flush(b)
      } finally {
        await context.setOffline(false)
      }
    },
    async lostReply(id) {
      await write(a, { id, n: 1 })
      await lose(a)
      assert.equal(f.revision(), head)
      assert.equal(await pending(sibling), 1)
      f.compact()
      await write(sibling, { id, n: 2 })
    },
    async closeTab(id) {
      await write(a, { id, n: 1 })
      await a.evaluate(() => {
        window.fault = 'hang'
        void sync.flush()
      })
      await a.waitForFunction(() => window.committed)
      assert.equal(f.revision(), head)
      await a.close({ runBeforeUnload: false })
      await write(sibling, { id, n: 2 })
      await flush(sibling)
      a = await f.tab(context)
    },
    async restart(id) {
      await write(a, { id, n: 1 })
      await lose(a)
      await f.stop()
      await write(sibling, { id, n: 2 })
      await refused(a, /503/)
      assert.equal(await pending(sibling), 1)
      f.start()
    },
    async restore(id) {
      const gone = id + '-gone'
      await write(a, { id, n: 0 }, { id: gone })
      await settle()
      const restore = f.backup()
      await write(a, { id, n: 1 }, { id: id + '-new' })
      await remove(a, [gone])
      expected.delete(gone)
      head++
      await settle()
      await restore()
      assert.equal(f.revision(), head - 3)
    },
    async conflict(id) {
      const first = { id, v: 'remote' },
        second = { id, v: 'local' }
      await Promise.all([put(a, [second]), put(b, [first])])
      await flush(b)
      await flush(a)
      const conflicts = await a.evaluate(() => sync.conflicts())
      assert.equal(conflicts.length, 1)
      assert.deepEqual(conflicts[0].local, second)
      assert.deepEqual(conflicts[0].remote.value, first)
      const edited = { id, v: 'updated' }
      await put(sibling, [edited])
      const failure = await a.evaluate(
        (c) => sync.resolve(c, 'remote').catch((e) => e.message),
        conflicts[0],
      )
      assert.equal(failure, 'Stale conflict')
      const local = random(2) === 0
      await a.evaluate(
        async (choice) => sync.resolve((await sync.conflicts())[0], choice),
        local ? 'local' : 'remote',
      )
      expected.set(id, local ? edited : first)
      head += local ? 2 : 1
      report.resolved++
    },
    async merge(id) {
      const original = { id, left: 0, right: 0 }
      await write(a, original)
      await settle()
      await Promise.all([put(a, [{ ...original, left: 1 }]), put(b, [{ ...original, right: 2 }])])
      await Promise.all([flush(a), flush(b)])
      expected.set(id, { id, left: 1, right: 2 })
      head += 2
    },
    async automatic(id) {
      const owner = await f.tab(context, true)
      try {
        await owner.bringToFront()
        await context.setOffline(true)
        await write(owner, { id })
        await owner.waitForFunction(() => sync.getStatus().retries > 0)
        assert.equal(await pending(sibling), 1)
        await context.setOffline(false)
        await owner.waitForFunction(() => {
          const { state, pending, sent } = sync.getStatus()
          return state === 'ready' && !pending && sent === 1
        })
        assert.equal(f.revision(), head)
      } finally {
        await context.setOffline(false)
        await owner.close()
      }
    },
    async localQuota(id) {
      // Inject only inside this tab, after IndexedDB has staged the application write.
      const failure = await a.evaluate(async (id) => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (value, key) {
          if (key?.[0] === 'pending' && key[2] === id)
            throw new DOMException('Test quota', 'QuotaExceededError')
          return put.apply(this, arguments)
        }
        try {
          await db.tasks.bulkPut([{ id: id + '-first' }, { id }])
        } catch (error) {
          return error.name
        } finally {
          IDBObjectStore.prototype.put = put
        }
      }, id)
      assert.equal(failure, 'QuotaExceededError')
      assert.equal(await pending(sibling), 0)
      assert.equal(await get(sibling, id + '-first'), undefined)
      assert.equal(await get(sibling, id), undefined)
      await write(a, { id })
    },
    async quota(id) {
      const limit = f.liveBytes() + 512
      await f.stop()
      f.start(limit)
      const peer = { id: id + '-peer' }
      await write(b, peer)
      await flush(b)
      const small = { id: id + '-small' }
      await put(a, [{ id, v: 'x'.repeat(2048) }, small])
      await refused(a, /507/)
      assert.equal(await pending(a), 1)
      assert.deepEqual(await get(a, peer.id), peer)
      expected.set(small.id, small)
      assert.equal(f.revision(), ++head)
      await write(a, { id, v: 'fits' })
      await settle()
      await f.stop()
      f.start()
    },
  }

  for (let i = 0; i < rounds; i++) {
    const remaining = Object.keys(cases)
    while (remaining.length) {
      const name = remaining.splice(random(remaining.length), 1)[0]
      const id = i + '-' + name
      sequence.push(id)
      const t = performance.now()
      await cases[name](id)
      await settle()
      f.integrity()
      ;(times[name] ??= []).push(performance.now() - t)
      report.revisions = head
      report.checks++
      checkpoint()
    }
  }
  report.scenarioMs = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, percentiles(v)]))
}
