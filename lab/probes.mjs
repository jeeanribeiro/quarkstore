// Isolate the cost of a range probe. No strategy can fetch unrequested values.
import { chromium, firefox } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('lab/results', { recursive: true })
for (const [engine, driver] of Object.entries({ chromium, firefox })) {
  const browser = await driver.launch()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Range probes</title>' }),
    )
    await page.goto('http://localhost/')
    const data = await page.evaluate(async () => {
      const n = 1000,
        name = crypto.randomUUID()
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(name)
        req.onupgradeneeded = () => req.result.createObjectStore('s')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const key = (i) => String(i).padStart(6, '0')
      const payload = (i) => String(i).padEnd(512, 'x')
      const tx = db.transaction('s', 'readwrite'),
        store = tx.objectStore('s')
      for (let i = 0; i < n * 2; i++) store.put(payload(i), key(i))
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      function trial(keys, mode) {
        return new Promise((resolve, reject) => {
          const txn = db.transaction('s', 'readonly'),
            s = txn.objectStore('s')
          let collect
          txn.onabort = () => reject(txn.error)
          txn.oncomplete = () => resolve(collect())
          const points = () => {
            const requests = keys.map((k) => s.get(k))
            collect = () => requests.map((r) => r.result)
          }
          if (mode === 'points') return points()
          const span = IDBKeyRange.bound(keys[0], keys.at(-1))
          const wanted = new Set(keys)
          function bounded() {
            const probe = s.getAllKeys(span, n + 1)
            probe.onsuccess = () => {
              if (probe.result.length > n || probe.result.some((k) => !wanted.has(k))) return points()
              const r = s.getAll(span, n)
              collect = () => r.result
            }
          }
          if (mode === 'count') {
            const count = s.count(span)
            count.onsuccess = () => (count.result > n ? points() : bounded())
          } else if (mode === 'sample') {
            const sample = s.getAllKeys(span, 8)
            sample.onsuccess = () => (sample.result.some((k) => !wanted.has(k)) ? points() : bounded())
          } else bounded()
        })
      }
      const rows = []
      try {
        for (const stride of [1, 2]) {
          const keys = Array.from({ length: n }, (_, i) => key(i * stride))
          const modes = ['points', 'bounded', 'sample', 'count']
          for (let i = 0; i < 11; i++)
            for (let j = 0; j < 4; j++) {
              const mode = modes[(i + j) % 4]
              const start = performance.now()
              const values = await trial(keys, mode)
              const ms = performance.now() - start
              if (values.length !== n || !values.every((v, i) => v === payload(i * stride)))
                throw Error('Invalid read')
              if (i >= 2) rows.push({ stride, mode, ms })
            }
        }
        return rows
      } finally {
        db.close()
        await new Promise((resolve) => {
          const req = indexedDB.deleteDatabase(name)
          req.onsuccess = resolve
        })
      }
    })
    const medians = {}
    for (const row of data) {
      const id = row.stride + '-' + row.mode
      if (!medians[id])
        medians[id] = data
          .filter((v) => v.stride === row.stride && v.mode === row.mode)
          .map((v) => v.ms)
          .sort((a, b) => a - b)[4]
    }
    writeFileSync(
      'lab/results/probes-' + engine + '.json',
      JSON.stringify(
        { date: new Date().toISOString(), version: browser.version(), medians, data },
        null,
        2,
      ) + '\n',
    )
    console.log(engine, medians)
  } finally {
    await browser.close()
  }
}
