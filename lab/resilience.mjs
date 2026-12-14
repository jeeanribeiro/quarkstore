import { chromium, firefox, webkit } from 'playwright'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { deviceCheck } from './device-check.js'
const version = JSON.parse(readFileSync('packages/quarkstore/package.json')).version
const source = (name) =>
  readFileSync('packages/quarkstore/dist/quarkstore' + name + '.global.js', 'utf8')
const core = source(''),
  sync = source('.sync')
const digest = createHash('sha256').update(core).update(sync).digest('hex')
const origin = 'http://localhost:42189'
const quick = process.argv.includes('--quick')
const out = quick ? 'lab/dist' : 'lab/results'
mkdirSync(out, { recursive: true })
async function interrupt(page) {
  return page.evaluate(async (core) => {
    const db = QuarkStore.createStore({ name: 'interrupt' })
    await db.set('before', 1)
    // Throw after the first request was enqueued. IndexedDB must abort the batch.
    const aborted = await db
      .setMany([
        ['before', -1],
        [
          'aborted',
          {
            get x() {
              throw new DOMException('Interrupted', 'AbortError')
            },
          },
        ],
      ])
      .then(
        () => false,
        () => true,
      )
    if (!aborted || (await db.get('before')) !== 1 || (await db.has('aborted')))
      throw Error('Incomplete rollback')
    // Request termination from the parent while cloning the second value.
    // Engines may finish the task first. Only a complete old or new state is legal.
    const src =
      core +
      '\n' +
      `const writers=QuarkStore.createStore({name:'interrupt'})
      writers.setMany([['before',2],['middle',{get x(){
        self.postMessage('during-clone')
        const end=performance.now()+250
        while(performance.now()<end){}
        return 3
      }}],['after',4]]).then(()=>self.postMessage('unexpected-commit'),e=>self.postMessage(e.name))`
    const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }))
    const worker = new Worker(url)
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Worker timeout')), 15000)
        worker.onmessage = (e) => {
          worker.terminate()
          clearTimeout(timer)
          if (e.data === 'during-clone') resolve()
          else reject(Error('Worker result ' + e.data))
        }
        worker.onerror = (e) => {
          clearTimeout(timer)
          reject(Error(e.message))
        }
      })
      const before = await db.entries()
      await db.set('recovery', true)
      return { before, after: await db.entries() }
    } finally {
      worker.terminate()
      URL.revokeObjectURL(url)
      db.close()
    }
  }, core)
}
async function quota(page) {
  const session = await page.context().newCDPSession(page)
  const cap = 1024 * 1024
  const limit = (quotaSize) => session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize })
  try {
    await limit(cap)
    const info = await session.send('Storage.getUsageAndQuota', { origin })
    assert.equal(info.quota, cap)
    await page.evaluate(async () => {
      const db = QuarkStore.createStore({ name: 'quota' })
      await db.set('old', 'safe')
      db.close()
    })
    const result = await page.evaluate(async () => {
      const db = QuarkStore.createStore({ name: 'quota' })
      const large = new Uint8Array(5 * 1024 * 1024)
      for (let i = 0; i < large.byteLength; i += 65536)
        crypto.getRandomValues(large.subarray(i, i + 65536))
      const error = await db
        .setMany([
          ['old', 'overwritten'],
          ['oversized', large],
        ])
        .then(
          () => null,
          (e) => e.name,
        )
      const rows = (await db.entries()).map(([k, v]) => [k, typeof v === 'string' ? v : v.byteLength])
      db.close()
      return { error, rows }
    })
    console.log('Quota test', result)
    assert.equal(result.error, 'QuotaExceededError')
    assert.deepEqual(result.rows, [['old', 'safe']])
    await limit()
    await page.reload()
    const after = await page.evaluate(async () => {
      const db = QuarkStore.createStore({ name: 'quota' })
      await db.set('new', 'works')
      const rows = await db.entries()
      db.close()
      return rows
    })
    assert.deepEqual(after, [
      ['new', 'works'],
      ['old', 'safe'],
    ])
    return {
      limitBytes: cap,
      attemptedBytes: 5 * cap,
      error: result.error,
      rollback: true,
      recovered: true,
    }
  } finally {
    await limit()
    await session.detach()
  }
}
async function race(tabs, perTab) {
  const attempts = perTab * tabs.length
  const results = await Promise.all(
    tabs.map(async (page, idx) =>
      page.evaluate(
        async ({ idx, perTab }) => {
          const db = QuarkStore.createStore({ name: 'shared' })
          const numbers = await Promise.all(
            Array.from({ length: perTab }, () => db.update('n', (v) => (v ?? 0) + 1)),
          )
          const pairs = Array.from({ length: perTab }, (_, i) => ['tab' + idx + '/' + i, i])
          await db.setMany(pairs)
          const bad = await db
            .setMany([
              ['n', -1],
              ['bad', () => {}],
            ])
            .then(
              () => null,
              (e) => e.name,
            )
          db.close()
          return { numbers, bad }
        },
        { idx, perTab },
      ),
    ),
  )
  assert(results.every((r) => r.bad === 'DataCloneError'))
  const numbers = results.flatMap((r) => r.numbers).sort((a, b) => a - b)
  assert.deepEqual(
    numbers,
    Array.from({ length: attempts }, (_, i) => i + 1),
  )
  const state = await tabs[0].evaluate(async () => {
    const db = QuarkStore.createStore({ name: 'shared' })
    const entries = await db.entries()
    db.close()
    return entries
  })
  const actual = new Map(state)
  assert.equal(actual.size, attempts + 1)
  assert.equal(actual.get('n'), attempts)
  for (let t = 0; t < tabs.length; t++)
    for (let i = 0; i < perTab; i++) assert.equal(actual.get('tab' + t + '/' + i), i)
  return { tabs: tabs.length, updates: attempts, otherKeys: attempts, aborted: tabs.length, missing: 0 }
}
const targets = { chromium, firefox, webkit, chrome: chromium, msedge: chromium }
const selected = process.argv.slice(2).filter((s) => s in targets)
for (const engine of selected.length ? selected : ['chromium', 'firefox', 'webkit']) {
  const driver = targets[engine]
  const browser = await driver.launch(['chrome', 'msedge'].includes(engine) ? { channel: engine } : {})
  try {
    const ctx = await browser.newContext()
    await ctx.route(origin + '/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>QuarkStore QA</title>' }),
    )
    await ctx.addInitScript({
      content:
        core +
        '\n' +
        sync +
        '\nObject.assign(window,{QuarkStore,QuarkStoreSync});window.deviceCheck=' +
        deviceCheck.toString(),
    })
    const open = async () => {
      const p = await ctx.newPage()
      await p.goto(origin + '/')
      return p
    }
    const page = await open()
    const data = {
      version,
      digest,
      engine,
      browser: browser.version(),
      os: process.platform,
      date: new Date().toISOString(),
    }
    console.log('Testing', engine, data.browser)
    if (driver === chromium) data.quota = await quota(page)
    data.device = await page.evaluate(() => deviceCheck(QuarkStore, QuarkStoreSync))
    console.log('device', data.device.checks.join(' '))
    data.interruption = await interrupt(page)
    const complete =
      data.interruption.before.length === 1
        ? [['before', 1]]
        : [
            ['after', 4],
            ['before', 2],
            ['middle', { x: 3 }],
          ]
    assert.deepEqual(data.interruption.before, complete)
    assert.deepEqual(data.interruption.after, [...complete, ['recovery', true]])
    data.interruption.rollback = true
    data.interruption.worker = complete.length === 1 ? 'old' : 'new'
    console.log('Interrupted transaction was atomic:', data.interruption.worker)
    const total = quick ? 2 : engine === 'webkit' ? 4 : 8
    const pages = [page]
    for (let i = 1; i < total; i++) pages.push(await open())
    data.concurrency = await race(pages, quick ? 15 : engine === 'webkit' ? 60 : 256)
    console.log('Concurrent updates verified:', data.concurrency)
    writeFileSync(out + '/resilience-' + engine + '.json', JSON.stringify(data, null, 2) + '\n')
    await ctx.close()
  } finally {
    await browser.close()
  }
}
