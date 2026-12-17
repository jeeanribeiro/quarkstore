// Compare DB's ordered-request technique with the shipped idb-keyval getMany.
// This experiment never rewrites a package or its generated files.
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { chromium, webkit, firefox } from 'playwright'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const edges = process.argv.includes('--edges')
const reuse = edges || process.argv.includes('--reuse')
const dense = reuse || process.argv.includes('--dense')
const path = './packages/idb-keyval/src/' + (dense ? 'batch' : 'index') + '.ts'
const original = execFileSync('git', ['show', 'v1.0.0:' + path.slice(2)], { encoding: 'utf8' })
const start = original.indexOf("  return use('readonly', (store) => Promise.all(keys.map")
assert(dense || start > 0)
// Reuse the existing string-key probe for increasing safe integers. Keep writes unchanged.
const alternative = reuse
  ? readFileSync(path, 'utf8')
  : dense
    ? original.replace(
        '  const index = ids.length',
        `
  if (ids.length>=16 && owned.has(use) && typeof ids[0]==='number') {
    const first=ids[0]
    let i=0
    while (i<ids.length && Number.isSafeInteger(ids[i]) && ids[i]===first+i) i++
    if(i===ids.length) return use('readonly',async store=>{
      const span=IDBKeyRange.bound(first,ids[i-1])
      const keys=await promisifyRequest(store.getAllKeys(span,i+1))
      if(keys.length===i && keys.every((k,j)=>k===ids[j])) return promisifyRequest<T[]>(store.getAll(span,i))
      return Promise.all(ids.map(k=>promisifyRequest<T>(store.get(k))))
    })
  }
  const index = ids.length`,
      )
    : original.slice(0, start) +
      `
  if (keys.length >= 8 && owned.has(use)) return use('readonly',store => {
    const pending = keys.map(key => store.get(key))
    const last = pending.findLast(request => request !== undefined)
    if (!last) return Promise.resolve(Array(keys.length).fill(undefined))
    return new Promise((resolve,reject)=>{
      store.transaction.addEventListener('error',event=>reject((event.target as IDBRequest).error),{once:true})
      last.onerror = () => reject(last.error)
      last.onsuccess = () => resolve(Array.from(pending, request=>request?.result))
    })
  })
` +
      original.slice(start)
const variants = [original, alternative]
async function bundle(contents, entry) {
  const r = await build({
    stdin: { contents: entry, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    minify: true,
    target: 'es2022',
    format: 'esm',
    plugins: [
      {
        name: 'candidate',
        setup(b) {
          b.onLoad(
            {
              filter: dense ? /idb-keyval[\\/]src[\\/]batch\.ts$/ : /idb-keyval[\\/]src[\\/]index\.ts$/,
            },
            () => ({
              contents,
              loader: 'ts',
              resolveDir: resolve('packages/idb-keyval/src'),
            }),
          )
        },
      },
    ],
  })
  return r.outputFiles[0].text
}
const exported = dense
  ? 'export {getManyDense as getMany} from "' +
    path +
    '";export {createStore,setMany,set} from "./packages/idb-keyval/src/index.ts"'
  : 'export * from "' + path + '"'
const code = await Promise.all(variants.map((v) => bundle(v, exported)))
assert.notEqual(code[0], code[1])
const sizes = {}
for (const exports of dense ? ['getManyDense'] : ['get,set', 'getMany', '*']) {
  const source = exports === '*' ? '*' : '{' + exports + '}'
  sizes[exports] = await Promise.all(
    variants.map(
      async (v) => gzipSync(await bundle(v, 'export ' + source + ' from "' + path + '"')).length,
    ),
  )
}
const pairs = 40
const report = {
  pairs,
  sizes,
  hashes: code.map((s) => createHash('sha256').update(s).digest('hex')),
  runs: {},
}
console.log(sizes)
if (reuse && process.argv.includes('--verify')) {
  const measured = JSON.parse(readFileSync('bench/evidence/2026-12-17/keyval-reuse.json', 'utf8'))
  assert.deepEqual(report.hashes, measured.hashes)
  assert.deepEqual(report.sizes, measured.sizes)
  console.log('Both browser bundles match the original measured bytes')
  process.exit(0)
}
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Controlled local origin</title>',
      }),
    )
    await page.goto('http://localhost/')
    const results = await page.evaluate(
      async ({ code, pairs, dense, edges }) => {
        const libs = await Promise.all(
          code.map((s) => import(URL.createObjectURL(new Blob([s], { type: 'text/javascript' })))),
        )
        const all = Array.from({ length: 4096 }, (_, i) => [i, { i, title: 'synthetic task ' + i }])
        await libs[0].setMany(all)
        const groups = {
          small: [3, 2, 0, 1],
          dense: Array.from({ length: 64 }, (_, i) => i),
          sparse: Array.from({ length: 64 }, (_, i) => i * 61),
          repeats: Array.from({ length: 64 }, (_, i) => (i % 5 === 0 ? -1 : i % 13)),
          large: Array.from({ length: 256 }, (_, i) => i * 13),
        }
        for (const lib of libs) {
          for (const keys of Object.values(groups)) {
            const rows = await lib.getMany(keys)
            if (rows.length !== keys.length || keys.some((key, i) => rows[i]?.i !== all[key]?.[0]))
              throw Error('incorrect keys')
            if (keys === groups.repeats && rows[1] === rows[14]) throw Error('aliased clones')
          }
          const holes = new Array(12)
          holes[2] = 4
          const output = await lib.getMany(holes)
          if (!Object.hasOwn(output, 0) || output[2]?.i !== 4) throw Error('sparse array')
          const custom = lib.createStore('provider', 'kv')
          await lib.set(7, { i: 7 }, custom)
          const calls = []
          const provider = (mode, run) =>
            custom(mode, (store) => {
              calls.push(mode)
              return run(store)
            })
          if ((await lib.getMany(groups.dense, provider))[7]?.i !== 7 || calls.join() !== 'readonly')
            throw Error('provider')
          const bad = await lib.getMany([...groups.dense, NaN]).then(
            () => '',
            (e) => e.name,
          )
          if (bad !== 'DataError') throw Error('invalid key')
        }
        if (dense) {
          for (const lib of libs) {
            const own = lib.createStore('probe', 'kv')
            await lib.setMany(
              [
                [0, 1],
                [3.5, 2],
                [63, 3],
              ],
              own,
            )
            const values = await lib.getMany(groups.dense, own)
            if (values[0] !== 1 || values[63] !== 3 || values[3] !== undefined || values.includes(2))
              throw Error('unrelated fractional key')
          }
        }
        if (edges) {
          // The minimum range length, one missing record, a surplus key and a sparse control.
          await libs[0].set(75.5, { i: 75.5 })
          Object.assign(groups, {
            minRange: Array.from({ length: 16 }, (_, i) => 16 + i),
            missing: Array.from({ length: 16 }, (_, i) => 4081 + i),
            fraction: Array.from({ length: 16 }, (_, i) => 64 + i),
            spaced: Array.from({ length: 16 }, (_, i) => i * 101),
          })
        }
        const result = {}
        for (const [name, keys] of Object.entries(groups)) {
          if (
            edges
              ? !['minRange', 'missing', 'fraction', 'spaced'].includes(name)
              : dense && name !== 'dense'
          )
            continue
          if (edges) {
            for (const lib of libs) {
              const rows = await lib.getMany(keys)
              if (rows.length !== keys.length || keys.some((key, i) => rows[i]?.i !== all[key]?.[0]))
                throw Error(name)
            }
          }
          const times = []
          const repeat = name === 'small' ? 8 : 1
          for (let i = -6; i < pairs; i++) {
            const t = []
            for (const k of i % 2 ? [0, 1] : [1, 0]) {
              const start = performance.now()
              for (let j = 0; j < repeat; j++) await libs[k].getMany(keys)
              t[k] = (performance.now() - start) / repeat
            }
            if (i >= 0) times.push(t)
          }
          result[name] = times
        }
        return result
      },
      { code, pairs, dense, edges },
    )
    report.runs[engine.name()] = { version: browser.version(), results }
    for (const [group, samples] of Object.entries(results)) {
      const means = [0, 1].map((i) => samples.reduce((a, p) => a + p[i], 0) / pairs)
      console.log(
        engine.name(),
        group,
        means.map((m) => m.toFixed(3)),
        ((means[1] / means[0] - 1) * 100).toFixed(1) + '%',
        samples.filter((p) => p[1] < p[0]).length,
        'wins',
      )
    }
  } finally {
    await browser.close()
  }
}
mkdirSync('artifacts', { recursive: true })
writeFileSync(
  edges
    ? 'artifacts/keyval-edges.json'
    : reuse
      ? 'artifacts/keyval-reuse.json'
      : dense
        ? 'artifacts/keyval-dense.json'
        : 'artifacts/keyval-transfer.json',
  JSON.stringify(report, null, 2) + '\n',
)
