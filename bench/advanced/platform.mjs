// Capability probes only. A successful scan does not change a library default.
import { build } from 'esbuild'
import { run, engines, save, sha } from './tools.mjs'
const code = (
  await build({
    stdin: {
      contents: `
  export {createCache} from 'quarkstore-idb/cache'
  export {getMany,createStore,setMany} from '@quarkstore/idb-keyval'
  export {getManyDense} from '@quarkstore/idb-keyval/batch'
  export {Dexie,liveQuery} from '@quarkstore/dexie'
`,
      resolveDir: process.cwd(),
    },
    format: 'iife',
    globalName: 'Probe',
    bundle: true,
    minify: true,
    write: false,
  })
).outputFiles[0].text

async function exercise() {
  const { createCache, createStore, setMany, getMany, getManyDense, Dexie, liveQuery } = Probe
  const assert = (x, message) => {
    if (!x) throw Error(message)
  }
  const request = (r) =>
    new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
  const time = () => performance.now()
  const output = { buckets: 'unavailable', scans: [], reads: [], live: [] }
  async function pairs(fn, rounds = 20) {
    const data = []
    for (let i = -2; i < rounds; i++) {
      const row = []
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const start = time()
        const result = await fn(index)
        row[index] = time() - start
        if (index === 0) row.left = result
        else row.right = result
      }
      assert(JSON.stringify(row.left) === JSON.stringify(row.right), 'different results')
      if (i >= 0) data.push([row[0], row[1]])
    }
    return data
  }
  if (navigator.storageBuckets) {
    const name = 'qs-' + crypto.randomUUID()
    const bucket = await navigator.storageBuckets.open(name)
    const a = createCache({ name, maxEntries: 1 }),
      b = createCache({ name, factory: bucket.indexedDB, maxEntries: 1 })
    try {
      await Promise.all([a.set('key', 'default'), b.set('key', 'dedicated')])
      assert(
        (await a.get('key')) === 'default' && (await b.get('key')) === 'dedicated',
        'mixed factories',
      )
      await b.set('another', 1)
      assert((await b.get('key')) === undefined, 'eviction')
      await b.set('expires', 1, { ttl: 0 })
      assert((await b.get('expires')) === undefined, 'expiry')
      assert((await a.get('key')) === 'default', 'isolation')
      output.buckets = 'isolated'
    } finally {
      a.close()
      b.close()
      await navigator.storageBuckets.delete(name)
    }
  }
  const use = createStore('ranges', 'rows')
  const keys = Array.from({ length: 256 }, (_, i) => 'k' + String(i).padStart(4, '0'))
  await setMany(
    keys.map((key) => [key, { key }]),
    use,
  )
  for (const n of [8, 16, 32, 48, 128]) {
    for (const stride of [1, 2]) {
      const ids = Array.from({ length: n }, (_, i) => keys[stride * i]).reverse()
      const samples = await pairs((j) => (j ? getManyDense : getMany)(ids, use), 12)
      output.reads.push({ n, stride, samples })
    }
  }
  // Only a controlled schema with a known upper bound on row bytes is timed.
  const open = indexedDB.open('scans')
  open.onupgradeneeded = () =>
    open.result.createObjectStore('rows').createIndex('byTag', 'tags', { multiEntry: true })
  const db = await request(open)
  try {
    for (const bytes of [128, 131072]) {
      const tx = db.transaction('rows', 'readwrite'),
        s = tx.objectStore('rows')
      for (let i = 0; i < 48; i++)
        s.put({ tags: ['A' + (i % 3), 'A9', 'B'], payload: 'x'.repeat(bytes) }, i)
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      if (!IDBIndex.prototype.getAllRecords) break
      for (const direction of ['next', 'prev']) {
        const query = IDBKeyRange.bound('A', 'B', false, true)
        const samples = await pairs(async (bulk) => {
          const ix = db.transaction('rows').objectStore('rows').index('byTag')
          if (bulk)
            return (await request(ix.getAllRecords({ query, count: 96, direction }))).map((r) => [
              r.key,
              r.primaryKey,
            ])
          return new Promise((resolve, reject) => {
            const r = ix.openKeyCursor(query, direction),
              keys = []
            r.onerror = () => reject(r.error)
            r.onsuccess = () => {
              const c = r.result
              if (!c) return resolve(keys)
              keys.push([c.key, c.primaryKey])
              c.continue()
            }
          })
        }, 8)
        output.scans.push({ bytes, direction, samples })
      }
    }
  } finally {
    db.close()
  }
  const events = output.live
  const liveDb = new Dexie('live')
  liveDb.version(1).stores({ rows: 'id,name' })
  const rows = liveDb.table('rows')
  await rows.put({ id: 1, name: 'A0' })
  let subscriber,
    waiting,
    gen = 0
  const next = () =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('missing notification')), 5000)
      waiting = (v) => {
        clearTimeout(timeout)
        resolve(v)
      }
    })
  const record = (step) => events.push({ gen, step, ms: time() })
  try {
    const first = next()
    subscriber = liveQuery(async () => {
      record('query')
      const result = await rows.where('name').startsWith('A').keys()
      record('read')
      return result
    }).subscribe({
      next: (value) => {
        record('observer')
        waiting(value)
      },
      error: (error) => {
        throw error
      },
    })
    assert(String(await first) === 'A0', 'initial keys')
    for (gen = 1; gen <= 30; gen++) {
      const delivered = next()
      record('enqueue')
      await liveDb.transaction('rw', rows, async () => {
        record('transaction')
        await rows.put({ id: 1, name: 'A' + gen })
        record('request')
      })
      record('committed')
      assert(String(await delivered) === 'A' + gen, 'stale prefix keys')
    }
    assert(events.filter((e) => e.step === 'observer').length === 31, 'duplicate notification')
  } finally {
    subscriber?.unsubscribe()
    await liveDb.delete()
  }
  return output
}
const report = { sha256: sha(code), engines: {} }
for (const name of engines) {
  const result = (report.engines[name] = await run(name, {}, async (page, version) => {
    await page.addScriptTag({ content: code })
    return { version, ...(await page.evaluate(exercise)) }
  }))
  console.log(
    name,
    result.buckets,
    result.reads.length,
    'read pairs',
    result.scans.length,
    'index scenarios',
    result.live.length,
    'events',
  )
  save('platform', report)
}
