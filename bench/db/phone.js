import { database, table } from '@quarkstore/db'
import { backup, restore, importStore } from '@quarkstore/db/migrate'
import { live } from '@quarkstore/reactive'
import { createSync } from '@quarkstore/sync'
import { createWorkerCodec } from '@quarkstore/wasm'
import { createFramedCodec } from '@quarkstore/wasm/frames'
import { profile } from './phone-timings.js'
import { traceWrites } from './trace-writes.js'
import { compareLifecycle } from './lifecycle.js'
import { compareWriters } from './shared-writes.js'
import { compareCommits } from './commit-cost.js'
import { compareOpens } from './cold-client.js'
import { measureOpen } from './measure-open.js'
import { checkFeatures } from './phone-features.js'
import { bench } from './related.js'
const id = Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
const make = (suffix) =>
  database('qs-phone-' + id + suffix, {
    version: 1,
    tables: { items: table().primaryKey('id').index('status').index(['status', 'n']) },
  })
const db = make('main'),
  copy = make('copy'),
  other = make('import'),
  remote = make('remote')
// The quick page runs the checks and leaves the timings out.
const quick = document.body.dataset.mode === 'checks'
const log = document.querySelector('pre'),
  results = [],
  failures = [],
  notes = {},
  times = {}
let hidden = document.hidden
document.addEventListener('visibilitychange', () => {
  hidden ||= document.hidden
})
// Overlap startup with initialization that does not require storage.
const cold = performance.now()
const opened = measureOpen(() => db.open()).then(
  ({ metrics }) => {
    times.firstOpen = metrics
    times.open = metrics.open
  },
  (error) => error,
)
const info = await (await fetch('info')).json()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function check(name, ok) {
  if (!ok) throw Error(name)
  results.push(name)
  log.textContent += '\n✓ ' + name
}
// A phone that locks its screen stops this clock together with the work.
async function limit(seconds) {
  for (let i = 0; i < seconds; i++) await sleep(1000)
  throw Error('No answer in ' + seconds + ' seconds')
}
// A failure here does not stop the checks that follow. The server hears of each one, so a page that
// closes early still shows how far it got.
async function attempt(name, work) {
  const start = performance.now()
  try {
    const note = await Promise.race([work(), limit(60)])
    if (note) notes[name] = note
    check(name, true)
  } catch (error) {
    failures.push(name + ': ' + error)
    log.textContent += '\n✗ ' + name + ': ' + error
  }
  times.checks = { ...times.checks, [name]: Math.round(performance.now() - start) }
  await report()
}
async function report(error) {
  const result = {
    id,
    suite: 2,
    mode: quick ? 'checks' : 'full',
    startup: location.hash.slice(1),
    hash: info.hash,
    session: info.session,
    results,
    notes,
    times,
    hidden,
    error: error ?? (failures.join('\n') || undefined),
    ua: navigator.userAgent,
  }
  const response = await fetch('report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(result),
  })
  if (!response.ok) throw Error('Report was not received')
}
let codec, sync
let offline = true
const config = {
  endpoint: new URL('./sync', location.href).href,
  workspace: 'demo',
  token: () => info.token,
  tables: ['items'],
  automatic: false,
  fetch: (...a) => (offline ? Promise.reject(Error('Offline')) : fetch(...a)),
}
async function measure(rows) {
  log.textContent += '\nComparing first opens on separate origins...'
  try {
    times.cold = await compareOpens(info.cold)
  } catch (error) {
    times.coldError = String(error)
    log.textContent += '\n' + times.coldError
  }
  log.textContent += '\nComparing QuarkStore with raw IndexedDB...'
  times.paired = await profile(id, rows, info.baseline)
  if (info.baseline) {
    log.textContent += '\nMeasuring independent commits and groups of four...'
    const previous = await import(new URL('./before.js', location.href).href)
    const pairs = info.trace ? 100 : info.sharedFile ? 40 : 24
    times.paired.commits = await compareCommits(id, previous, pairs)
    if (info.sharedFile) {
      log.textContent += '\nComparing writes to one shared file...'
      times.paired.writers = await compareWriters(id, previous, pairs)
    }
    times.paired.protocol = info.trace ? 8 : info.sharedFile ? 5 : 4
    if (info.trace) {
      log.textContent += '\nTracing commit phases in a separate database...'
      times.paired.trace = await traceWrites(id, previous)
      log.textContent += '\nChecking fresh files and schema validation on this origin...'
      times.paired.lifecycle = await compareLifecycle(previous)
    }
  }
  const median = (list) => {
    const a = [...list].sort((a, b) => a - b)
    return +((a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2).toFixed(3)
  }
  log.textContent +=
    '\nFirst open ' + times.open.toFixed(1) + ' ms / insert ' + times.insert150.toFixed(1) + ' ms'
  for (const [label, values] of Object.entries(times.paired.series)) {
    log.textContent +=
      '\n' +
      { current: 'QuarkStore', native: 'IndexedDB', previous: 'Previous build' }[label] +
      ' median (ms) — insert ' +
      median(values.insert150) +
      ', replace ' +
      median(values.replace150) +
      ', put ' +
      median(values.singlePut) +
      ', get ' +
      median(values.singleGet) +
      ', update ' +
      median(values.update) +
      ', page ' +
      median(values.page50)
  }
  if (times.cold)
    for (const name of ['native', 'quark']) {
      const series = times.cold.filter((s) => s.engine === name)
      log.textContent += '\n' + name + ' frame open ' + median(series.map((s) => s.open)) + ' ms'
    }
}
// Related rows, totals and live results next to Dexie, with the workload of the desktop report. This
// comes after every check, so that a page that closes too early loses timings only.
async function measureRelated() {
  document.querySelector('h1').textContent = 'Measuring related rows'
  log.textContent += '\nThis takes about a minute. Keep the screen on...'
  const start = performance.now()
  let away = document.hidden
  const watch = () => (away ||= document.hidden)
  document.addEventListener('visibilitychange', watch)
  try {
    const { size, samples } = await bench(1000, info.pairs)
    times.related = {
      size,
      samples,
      hidden: away,
      seconds: Math.round((performance.now() - start) / 1000),
    }
    log.textContent += ' done'
  } catch (error) {
    times.relatedError = String(error)
    log.textContent += '\n' + times.relatedError
  } finally {
    document.removeEventListener('visibilitychange', watch)
    for (const { name } of (await indexedDB.databases?.()) ?? [])
      if (name.startsWith('related-')) indexedDB.deleteDatabase(name)
  }
  await report()
}
async function test() {
  const rows = Array.from({ length: 150 }, (_, n) => ({ id: String(n), status: 'open', n }))
  const wait = performance.now()
  const error = await opened
  if (error) throw error
  let t = performance.now()
  times.waitForOpen = t - wait
  await db.items.bulkPut(rows)
  const saved = performance.now()
  times.insert150 = saved - t
  times.write150 = times.open + times.insert150
  times.elapsed150 = saved - cold
  t = performance.now()
  const query = db.items.where({ status: 'open' }).orderBy('n', 'desc').limit(50)
  const page = await query.page()
  times.page50 = performance.now() - t
  check('Indexed page', page.rows[0].n === 149 && (await query.page(page.cursor)).rows[0].n === 99)
  db.close()
  check('Reopen', (await db.items.count()) === 150)
  const seen = [],
    sub = live(query).subscribe((data) => seen.push([data.length, data[0]?.n]))
  for (let i = 0; i < 100 && !seen.length; i++) await sleep(25)
  const worker = new Worker('./write.js')
  await new Promise((resolve, reject) => {
    worker.onerror = reject
    worker.onmessage = (e) => (e.data === 'ok' ? resolve() : reject(Error(e.data)))
    worker.postMessage(db.name)
  })
  worker.terminate()
  check('Worker commit', (await db.items.get('149')).status === 'done')
  for (let i = 0; i < 150 && seen.length < 2; i++) await sleep(25)
  sub.unsubscribe()
  check('Reactive top 50', seen.length >= 2 && seen.every(([n]) => n === 50) && seen.at(-1)[1] === 148)
  if (!quick) await measure(rows)
  await report()
  await checkFeatures(id, info.token, attempt)
  const result = await importStore({ database: db.name, store: 'items' }, other.items, {
    map: (v) => v,
    chunkSize: 50,
  })
  check('Migration', result.verified && result.count === 150)
  codec = createWorkerCodec()
  const frames = createFramedCodec(codec, { blockSize: 32768 })
  await restore(copy, backup(db, { codec: frames, chunkSize: 50 }), frames)
  check('Worker compression and restore', (await copy.items.count()) === 150)
  sync = createSync(remote, config)
  const row = { id, n: 1, status: 'open', group: info.group }
  await remote.items.put(row)
  try {
    await sync.start()
  } catch {}
  check('Network loss and durable outbox', (await sync.stats()).pending === 1)
  offline = false
  await sync.flush()
  check('Reconnect', (await sync.stats()).pending === 0)
  const bytes = new Uint8Array(150000).fill(37)
  const file = await sync.upload(bytes, frames)
  await remote.items.put({ ...row, file })
  await sync.flush()
  check(
    'Verified attachment',
    (await sync.download(file, frames)).every((v) => v === 37),
  )
  await report()
  document.querySelector('h1').textContent = 'Waiting for another device'
  for (let i = 0; i < 480; i++) {
    await sync.flush()
    const peer = (await remote.items.toArray()).find(
      (r) => r.id !== id && r.group === info.group && r.file,
    )
    if (peer) {
      check(
        'Shared workspace and peer file',
        (await sync.download(peer.file, frames)).length === bytes.length,
      )
      times.peer = peer.id
      await report()
      if (info.pairs) await measureRelated()
      document.querySelector('h1').textContent = failures.length
        ? 'Some checks failed'
        : 'All checks passed'
      log.textContent += '\nThe results are on the computer. You can close this page.'
      return
    }
    await sleep(2500)
  }
  throw Error('Timed out waiting for a second device')
}
try {
  await test()
} catch (error) {
  document.querySelector('h1').textContent = 'Test interrupted'
  log.textContent += '\n' + String(error)
  await report([...failures, String(error)].join('\n'))
} finally {
  sync?.dispose()
  codec?.close()
  for (const store of [db, copy, other, remote]) {
    store.close()
    indexedDB.deleteDatabase(store.name)
  }
}
