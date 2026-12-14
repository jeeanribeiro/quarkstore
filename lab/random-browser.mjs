import { chromium, firefox } from 'playwright'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
const source = readFileSync('packages/quarkstore/dist/quarkstore.global.js', 'utf8')
const version = JSON.parse(readFileSync('packages/quarkstore/package.json')).version
const quick = process.argv.includes('--quick')
const out = quick ? 'lab/dist' : 'lab/results'
mkdirSync(out, { recursive: true })
for (const engine of ['chrome', 'firefox']) {
  const browser =
    engine === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await firefox.launch()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>QuarkStore</title>' }),
    )
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: source })
    page.on('console', (m) => console.log(engine, m.text()))
    const result = await page.evaluate(
      async ({ seed, bursts, size }) => {
        let state = seed
        function next(n) {
          state ^= state << 13
          state ^= state >>> 17
          state ^= state << 5
          return (state >>> 0) % n
        }
        const name = crypto.randomUUID()
        const a = QuarkStore.createStore({ name, batching: 'atomic' })
        const b = QuarkStore.createStore({ name, batching: 'atomic' })
        const model = new Map()
        const operations = { get: 0, set: 0, delete: 0 }
        let rollback = 0
        try {
          for (let i = 0; i < bursts; i++) {
            const db = next(2) ? a : b
            const read = next(5) === 0,
              mixed = !read && next(20) === 0
            const fail = !read && next(18) === 0 ? next(size) : -1
            const requests = [],
              expected = []
            for (let j = 0; j < size; j++) {
              const key = 'record-' + next(64)
              if (read) {
                operations.get++
                requests.push(db.get(key))
                expected.push(model.get(key))
              } else if (mixed && j !== fail && next(3) === 0) {
                operations.delete++
                requests.push(db.delete(key))
                if (fail < 0) model.delete(key)
              } else {
                const value = j === fail ? () => {} : next(0x7fffffff)
                operations.set++
                requests.push(db.set(key, value))
                if (fail < 0) model.set(key, value)
              }
            }
            if (fail >= 0) {
              const errors = await Promise.allSettled(requests)
              if (!errors.every((r) => r.status === 'rejected' && r.reason.name === 'DataCloneError'))
                throw Error('Rollback ' + i)
              rollback++
            } else {
              const results = await Promise.all(requests)
              if (results.some((v, k) => v !== expected[k])) throw Error('Return value ' + i)
            }
            const snapshot = await (db === a ? b : a).entries()
            if (
              snapshot.length !== model.size ||
              snapshot.some(([k, v]) => !model.has(k) || v !== model.get(k))
            )
              throw Error('State mismatch ' + i)
            if (i % 50 === 49) console.log((i + 1) * size, 'checked')
          }
          return {
            seed,
            bursts,
            size,
            operations,
            rollback,
            total: operations.get + operations.set + operations.delete,
          }
        } finally {
          a.close()
          b.close()
          await new Promise((resolve, reject) => {
            const req = indexedDB.deleteDatabase(name)
            req.onsuccess = () => resolve()
            req.onerror = () => reject(req.error)
          })
        }
      },
      {
        seed: engine === 'chrome' ? 738127 : 455601,
        bursts: quick ? 15 : 250,
        size: quick ? 100 : 4000,
      },
    )
    console.log(engine, result)
    const data = {
      version,
      engine,
      browser: browser.version(),
      date: new Date().toISOString(),
      sha256: createHash('sha256').update(source).digest('hex'),
      ...result,
    }
    writeFileSync(out + '/random-' + engine + '.json', JSON.stringify(data, null, 2) + '\n')
  } finally {
    await browser.close()
  }
}
