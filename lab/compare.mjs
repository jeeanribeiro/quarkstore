import { chromium, firefox, webkit } from 'playwright'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import { resolve } from 'node:path'
const baseline = 'a7ce3f380b87a7fe72dae780362e7edb290c8259'
const dir = 'lab/dist/rc1'
mkdirSync(dir, { recursive: true })
mkdirSync('lab/results', { recursive: true })
const hashes = {
  engine: 'c4aaf0effa367793290e88cca97c2ca5ce018d8fcc61e12ad4a4547ae6dc6851',
  index: '9b94ac71a4b097fa70dbd294dae867fa2cd93911724c9b1528b6e431850e21e6',
  store: 'cc23f260c36345888ad554e94f12ee277785d50c7eee8fa4814e49ea0063bc72',
}
for (const [file, hash] of Object.entries(hashes)) {
  const path = dir + '/' + file + '.ts'
  const source = existsSync(path)
    ? readFileSync(path)
    : execFileSync('git', ['show', baseline + ':packages/quarkstore/src/' + file + '.ts'])
  if (createHash('sha256').update(source).digest('hex') !== hash)
    throw Error('Unexpected RC1 source ' + file)
  writeFileSync(path, source)
}
const variants = []
for (const [name, src] of [
  ['Previous', dir],
  ['Current', 'packages/quarkstore/src'],
]) {
  const code = await build({
    entryPoints: [src + '/index.ts'],
    globalName: name,
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2020',
    write: false,
  })
  variants.push(code.outputFiles[0].text)
}
const engines = { chromium, firefox, webkit }
for (const [engine, driver] of Object.entries(engines)) {
  if (process.argv.some((a) => a in engines) && !process.argv.includes(engine)) continue
  const browser = await driver.launch()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>QuarkStore engine comparison</title>',
      }),
    )
    await page.goto('http://localhost/')
    for (const content of variants) await page.addScriptTag({ content })
    await page.addScriptTag({ path: resolve('node_modules/localforage/dist/localforage.js') })
    const config = process.argv.includes('--quick')
      ? { n: 64, rounds: 2, warmup: 1 }
      : engine === 'webkit'
        ? { n: 100, rounds: 3, warmup: 1 }
        : { n: 1000, rounds: 9, warmup: 2 }
    const result = await page.evaluate(async ({ n, rounds, warmup }) => {
      const name = 'qs-engine-' + crypto.randomUUID(),
        options = { name, storeName: 'lab' }
      const lf = localforage.createInstance({ ...options, driver: localforage.INDEXEDDB })
      await lf.ready()
      const stores = [Previous, Current].map((api) => [
        api.createStore(options),
        api.createStore({ ...options, batching: 'atomic' }),
      ])
      const keys = Array.from({ length: n }, (_, i) => 'k' + String(i).padStart(6, '0'))
      const sparse = Array.from({ length: n }, (_, i) => 'x' + String(i * 2).padStart(6, '0'))
      const pairs = keys.map((k, i) => [k, String(i).padEnd(512, 'x')])
      const rows = []
      const reference = stores[0][0]
      try {
        for (const s of stores.flat()) await s.count()
        await reference.setMany(pairs)
        await reference.setMany(
          Array.from({ length: n * 2 }, (_, i) => ['x' + String(i).padStart(6, '0'), String(i)]),
        )
        for (const scenario of [
          'getMany',
          'getAuto',
          'getSparse',
          'setMany',
          'setAuto',
          'setIndependent',
        ]) {
          const write = scenario.startsWith('set')
          const names =
            scenario === 'setIndependent' ? ['rc1', 'candidate', 'localForage'] : ['rc1', 'candidate']
          for (let r = 0; r < rounds + warmup; r++)
            for (let j = 0; j < names.length; j++) {
              const idx = (r + j) % names.length
              const [db, group] = stores[idx] ?? stores[0]
              const values = pairs.map(([k, v]) => [k, (r + '-' + idx + v).slice(0, 512)])
              if (write) await reference.deleteMany(keys)
              const start = performance.now()
              let out
              switch (scenario) {
                case 'getMany':
                  out = await db.getMany(keys)
                  break
                case 'getAuto':
                  out = await Promise.all(keys.map((k) => group.get(k)))
                  break
                case 'getSparse':
                  out = await db.getMany(sparse)
                  break
                case 'setMany':
                  await db.setMany(values)
                  break
                case 'setAuto':
                  await Promise.all(values.map(([k, v]) => group.set(k, v)))
                  break
                case 'setIndependent':
                  await Promise.all(
                    values.map(([k, v]) => (idx === 2 ? lf.setItem(k, v) : db.set(k, v))),
                  )
                  break
              }
              const ms = performance.now() - start
              if (write) out = await stores[1][0].getMany(keys)
              if (
                out.length !== n ||
                !out.every(
                  (v, i) =>
                    v ===
                    (write ? values[i][1] : scenario === 'getSparse' ? String(i * 2) : pairs[i][1]),
                )
              )
                throw Error('Mismatch: ' + scenario)
              if (r >= warmup) rows.push({ scenario, variant: names[idx], round: r - warmup, ms })
            }
        }
        return rows
      } finally {
        for (const store of stores.flat()) store.close()
        await lf.dropInstance({ name })
      }
    }, config)
    const data = {
      engine,
      version: browser.version(),
      platform: process.platform,
      cpu: os.cpus()[0].model,
      date: new Date().toISOString(),
      baseline,
      hash: variants.map((s) => createHash('sha256').update(s).digest('hex')),
      config,
      rows: result,
    }
    writeFileSync(
      (process.argv.includes('--quick') ? 'lab/dist/' : 'lab/results/') + 'engine-' + engine + '.json',
      JSON.stringify(data, null, 2) + '\n',
    )
    for (const key of new Set(result.map((r) => r.scenario))) {
      const entries = result.filter((r) => r.scenario === key)
      const med = (v) =>
        entries
          .filter((r) => r.variant === v)
          .map((r) => r.ms)
          .sort((a, b) => a - b)[Math.floor(config.rounds / 2)]
      console.log(
        engine,
        key,
        ...['rc1', 'candidate', 'localForage'].map((v) => med(v)?.toFixed(2) ?? ''),
      )
    }
  } finally {
    await browser.close()
  }
}
