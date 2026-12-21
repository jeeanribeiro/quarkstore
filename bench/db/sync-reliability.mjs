import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { fixture, flush, put, refused, remove } from './sync-fixture.mjs'
import { chaos } from './sync-chaos.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(
    ['seed', 'seconds', 'engine', 'rows', 'rounds'].map((k) => [k, { type: 'string' }]),
  ),
})
const [mode] = positionals
assert(positionals.length === 1 && ['stress', 'soak', 'chaos'].includes(mode))
for (const key of Object.keys(values)) {
  assert(
    ['seed', 'engine', { stress: 'rows', soak: 'seconds', chaos: 'rounds' }[mode]].includes(key),
    'Unexpected option --' + key + ' for ' + mode,
  )
}
const { engine = 'chromium' } = values
assert(['chromium', 'firefox', 'webkit'].includes(engine))
function integer(key, fallback, max) {
  const n = Number(values[key] ?? fallback)
  assert(Number.isSafeInteger(n) && n > 0 && n <= max, 'Invalid ' + key)
  return n
}
const seed = integer('seed', 1218, 0xffffffff)
let state = seed
function random(n) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return Math.floor((state / 2 ** 32) * n)
}
const output = 'artifacts/sync-' + [mode, engine, seed].join('-') + '.json'
mkdirSync('artifacts', { recursive: true })
const start = performance.now()
const report = {
  mode,
  engine,
  seed,
  node: process.version,
  platform: process.platform,
  baseCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  started: new Date().toISOString(),
  status: 'running',
  checks: 0,
}
function percentiles(ms) {
  const sorted = ms.slice().sort((a, b) => a - b)
  const at = (p) => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(2)
  return { samples: ms.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}
function save() {
  report.elapsedSeconds = +((performance.now() - start) / 1000).toFixed(2)
  writeFileSync(output + '.tmp', JSON.stringify(report, null, 2) + '\n')
  renameSync(output + '.tmp', output)
}
let watchdog
function progress() {
  watchdog.refresh()
}

async function supervise(f) {
  // On Windows WebKit a batch can take minutes while SQLite keeps committing.
  // A retry of the same receipt does not advance the revision or reset the timer.
  let previous = f.revision()
  const timeout = new Promise((_, reject) => {
    watchdog = setTimeout(() => reject(Error('No sync progress for 120 seconds')), 120000)
  })
  const poll =
    mode === 'stress' &&
    setInterval(() => {
      const revision = f.revision()
      if (revision > previous) {
        previous = revision
        progress()
      }
    }, 10000)
  try {
    const run = { soak, stress, chaos }[mode]
    await Promise.race([
      timeout,
      run(f, {
        rounds: integer('rounds', 10, 100),
        random,
        report,
        percentiles,
        checkpoint() {
          progress()
          save()
        },
      }),
    ])
  } finally {
    clearInterval(poll)
    clearTimeout(watchdog)
  }
}

async function stress({ browser, tab, verify, compact, integrity }) {
  const rows = (report.rowsPerStage = integer('rows', 100000, 1000000))
  const shared = await browser.newContext()
  const peer = await tab(await browser.newContext())
  const pages = [],
    expected = new Map()
  const stages = (report.stages = [])
  await put(peer, [{ id: 'counter', count: 0 }])
  await flush(peer)
  let head = 1,
    total = 0,
    count = 0
  for (const tabs of [5, 10, 20]) {
    while (pages.length < tabs) pages.push(await tab(shared))
    const writes = [],
      syncs = []
    const started = performance.now()
    let increments = 0,
      submitted = 0
    while (submitted < rows) {
      const batch = Math.min(1000, rows - submitted)
      const slices = pages.map(() => [])
      for (let id = 0; id < batch; id++) {
        const row = { id, n: total++, value: random(1e6) }
        expected.set(id, row)
        slices[id % tabs].push(row)
      }
      // One atomic increment per tab on a shared key. Only its last intent is sent.
      const t = performance.now()
      await Promise.all(
        pages.map((page, i) =>
          page.evaluate(async (data) => {
            if (data.length) await db.tasks.bulkPut(data)
            await db.tasks.update('counter', (r) => ({ id: 'counter', count: (r?.count ?? 0) + 1 }))
          }, slices[i]),
        ),
      )
      increments += tabs
      count += tabs
      expected.set('counter', { id: 'counter', count })
      writes.push(performance.now() - t)
      progress()
      const s = performance.now()
      await Promise.all(pages.map(flush))
      progress()
      await flush(peer)
      syncs.push(performance.now() - s)
      submitted += batch
      head += batch + 1
      const all = submitted === rows
      await verify([peer, ...(all ? pages : [pages[report.checks % tabs]])], expected, head)
      if (++report.checks % 10 === 0 || all) {
        compact()
        integrity()
        report.revisions = head
        save()
      }
      progress()
    }
    const elapsedSeconds = (performance.now() - started) / 1000
    stages.push({
      tabs,
      rows,
      increments,
      revisions: rows + syncs.length,
      elapsedSeconds: +elapsedSeconds.toFixed(2),
      rowsPerSecond: Math.round(rows / elapsedSeconds),
      writeMs: percentiles(writes),
      replicationMs: percentiles(syncs),
    })
    save()
  }
}

async function soak({ browser, tab, verify, compact, integrity }) {
  const seconds = (report.seconds = integer('seconds', 8 * 3600, 24 * 3600))
  const pages = await Promise.all([0, 1].map(async () => tab(await browser.newContext())))
  const sessions =
    engine === 'chromium' ? await Promise.all(pages.map((p) => p.context().newCDPSession(p))) : []
  const memory = (report.memoryMiB = [])
  report.forcedNodeGC = typeof global.gc === 'function'
  report.batchSize = 24
  report.deletes = 0
  const expected = new Map(),
    times = []
  const mib = (bytes) => +(bytes / 2 ** 20).toFixed(2)
  const since = performance.now()
  let head = 0,
    round = 0,
    lastSample = -Infinity
  report.lostReplies = 0
  do {
    const writer = pages[round % 2],
      reader = pages[1 - (round % 2)]
    const t = performance.now()
    const rows = [],
      deletes = []
    const offset = random(256)
    for (let i = 0; i < 24; i++) {
      const id = (offset + i) % 256
      if (expected.has(id) && random(8) === 0) {
        deletes.push(id)
        expected.delete(id)
      } else {
        const row = { id, round, value: random(1e6) }
        expected.set(id, row)
        rows.push(row)
      }
    }
    if (rows.length) await put(writer, rows)
    if (deletes.length) await remove(writer, deletes)
    report.deletes += deletes.length
    if (random(20) === 0) {
      await writer.evaluate(() => {
        window.fault = 'drop'
      })
      await refused(writer, /Lost push response/)
      report.lostReplies++
    }
    await flush(writer)
    await flush(reader)
    times.push(performance.now() - t)
    head += 24
    await verify(pages, expected, head)
    report.checks = ++round
    report.revisions = head
    progress()
    const elapsed = (performance.now() - since) / 1000
    if (elapsed - lastSample >= Math.min(60, seconds / 20) || elapsed >= seconds) {
      compact()
      integrity()
      const heaps = []
      for (const session of sessions) {
        await session.send('HeapProfiler.collectGarbage')
        heaps.push(mib((await session.send('Runtime.getHeapUsage')).usedSize))
      }
      global.gc?.()
      const { rss, heapUsed } = process.memoryUsage()
      memory.push({ second: +elapsed.toFixed(2), rss: mib(rss), node: mib(heapUsed), pages: heaps })
      report.batchMs = percentiles(times)
      save()
      lastSample = elapsed
    }
    if (elapsed >= seconds) break
    await sleep(Math.max(0, Math.min(1000 - (performance.now() - t), (seconds - elapsed) * 1000)))
  } while (true)
  report.activeSeconds = +((performance.now() - since) / 1000).toFixed(2)
  // Compare two windows after warm-up. A short lived peak is not a retained heap.
  const window = Math.floor(memory.length / 3)
  if (window >= 3) {
    const delta = (get) =>
      +(
        percentiles(memory.slice(-window).map(get)).p50 -
        percentiles(memory.slice(window, 2 * window).map(get)).p50
      ).toFixed(2)
    report.medianGrowthMiB = {
      window,
      rss: delta((m) => m.rss),
      node: delta((m) => m.node),
      pages: sessions.map((_, i) => delta((m) => m.pages[i])),
    }
  }
}

try {
  await fixture(engine, async (f) => {
    report.version = f.browser.version()
    report.runtimeSha256 = f.sha256
    save()
    await supervise(f)
  })
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = String(error.stack).slice(0, 3000)
  throw error
} finally {
  save()
  console.log(output, report.status, report.checks, 'checks', report.elapsedSeconds, 's')
}
