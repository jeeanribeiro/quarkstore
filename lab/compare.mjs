import { chromium, firefox, webkit } from 'playwright'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import { resolve } from 'node:path'
const baselines = {
  rc2: '415aca3ce19b4ba31494b88c78c993f31e8bf65a',
  rc3: '267e36d10e3e8284dccca53aa110fc57668bb5d1',
}
mkdirSync('lab/results', { recursive: true })
const sources = {
  rc3: {
    engine: 'f984b778eefd12cb211c91b7c5b32a83844795434c51ce866b51c579fef25fc1',
    index: '9b94ac71a4b097fa70dbd294dae867fa2cd93911724c9b1528b6e431850e21e6',
    store: '20a6ac95ddb8031735ac38008fc59b27e31cc2b16a1e8ac6d588a4dffb6e2b03',
  },
  rc2: {
    engine: '1b0cbcfeb8bd6ea280efe4632c39f3b3b409f59c939748b68abae2eae7cfa6dc',
    index: '9b94ac71a4b097fa70dbd294dae867fa2cd93911724c9b1528b6e431850e21e6',
    store: '48bdb7c99f9e278caf20adab5c1a99a2bbc04d7781b8d83f2a3509541d8cc3f0',
  },
}
for (const [id, baseline] of Object.entries(baselines)) {
  const dir = 'lab/dist/' + id
  mkdirSync(dir, { recursive: true })
  const hashes = sources[id]
  for (const [file, hash] of Object.entries(hashes)) {
    const path = dir + '/' + file + '.ts'
    const source = existsSync(path)
      ? readFileSync(path)
      : execFileSync('git', ['show', baseline + ':packages/quarkstore/src/' + file + '.ts'])
    if (createHash('sha256').update(source).digest('hex') !== hash)
      throw Error('Unexpected ' + id + ' source ' + file)
    writeFileSync(path, source)
  }
}
const variants = []
for (const [name, src] of [
  ['Original', 'lab/dist/rc2'],
  ['Previous', 'lab/dist/rc3'],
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
    if (process.argv.includes('--fresh')) {
      const { fresh } = await import('./fresh.mjs')
      await fresh(browser, engine, variants, baselines)
      continue
    }
    const page = await browser.newPage()
    page.on('console', (m) => console.log(engine, m.text()))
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
      const stores = [Original, Previous, Current].map((api) => [
        api.createStore(options),
        api.createStore({ ...options, batching: 'atomic' }),
      ])
      const keys = Array.from({ length: n }, (_, i) => 'k' + String(i).padStart(6, '0'))
      const sparse = Array.from({ length: n }, (_, i) => 'x' + String(i * 2).padStart(6, '0'))
      const opaque = sparse.map((k) => k + '-item')
      const hotCount = Math.ceil(n / 10)
      const pairs = keys.map((k, i) => [k, String(i).padEnd(512, 'x')])
      const rows = []
      const reference = stores[0][0]
      try {
        for (const s of stores.flat()) await s.count()
        await reference.setMany(pairs)
        await reference.setMany(
          Array.from({ length: n * 2 }, (_, i) => ['x' + String(i).padStart(6, '0'), String(i)]),
        )
        await reference.setMany(
          Array.from({ length: n * 2 }, (_, i) => [
            'x' + String(i).padStart(6, '0') + '-item',
            String(i),
          ]),
        )
        for (const scenario of [
          'getMany',
          'getAuto',
          'getSparse',
          'getOpaque',
          'setMany',
          'setAuto',
          'setManyRepeated',
          'setAutoRepeated',
          'setIndependent',
        ]) {
          console.log(scenario)
          const write = scenario.startsWith('set')
          const repeated = scenario.endsWith('Repeated')
          const names = ['rc2', 'rc3', 'candidate']
          if (scenario === 'setIndependent') names.push('localForage')
          for (let r = 0; r < rounds + warmup; r++)
            for (let j = 0; j < names.length; j++) {
              const idx = (r + j) % names.length
              const [db, group] = stores[idx] ?? stores[0]
              const values = pairs.map(([k, v], i) => [
                repeated ? keys[i % hotCount] : k,
                (r + '-' + idx + '-' + v).slice(0, 512),
              ])
              // Recreate the same empty starting state for each writer.
              if (write) await reference.clear()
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
                case 'getOpaque':
                  out = await db.getMany(opaque)
                  break
                case 'setMany':
                case 'setManyRepeated':
                  await db.setMany(values)
                  break
                case 'setAuto':
                case 'setAutoRepeated':
                  await Promise.all(values.map(([k, v]) => group.set(k, v)))
                  break
                case 'setIndependent':
                  await Promise.all(
                    values.map(([k, v]) =>
                      names[idx] === 'localForage' ? lf.setItem(k, v) : db.set(k, v),
                    ),
                  )
                  break
              }
              const ms = performance.now() - start
              if (write) out = await reference.entries()
              const expected = write ? [...new Map(values)] : null
              if (
                out.length !== (write ? expected.length : n) ||
                Array.from(out).some((v, i) =>
                  write
                    ? v?.[0] !== expected[i][0] || v[1] !== expected[i][1]
                    : v !==
                      (scenario === 'getSparse' || scenario === 'getOpaque'
                        ? String(i * 2)
                        : pairs[i][1]),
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
      baselines,
      packageVersion: JSON.parse(readFileSync('packages/quarkstore/package.json')).version,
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
        ...['rc2', 'rc3', 'candidate', 'localForage'].map((v) => med(v)?.toFixed(2) ?? ''),
      )
    }
  } finally {
    await browser.close()
  }
}
