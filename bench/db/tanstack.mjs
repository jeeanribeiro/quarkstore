// Compares the collections of TanStack DB that keep their rows in IndexedDB.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { chromium, firefox, webkit } from 'playwright'
const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium }
const pairs = Number(process.env.PAIRS || 40),
  sizes = (process.env.SIZES || '1000,10000,100000').split(',').map(Number),
  worker = process.env.WORKER === '1',
  folder = process.env.OUTPUT || 'artifacts/db-tanstack',
  // A folder where tanstack-dexie-db-collection is installed. This repository does not depend on it.
  dexie = process.env.DEXIE_ADAPTER && resolve(process.env.DEXIE_ADAPTER),
  // Every provider uses the same copy of TanStack DB. That folder brings its own.
  tanstack = resolve(dexie || '.', 'node_modules/@tanstack/db'),
  providers = ['quark', 'official', 'indexed', ...(dexie ? ['dexie'] : [])]
const bundle = (
  await build({
    entryPoints: ['bench/db/tanstack.js'],
    alias: { '@tanstack/db': tanstack },
    plugins: [
      {
        name: 'dexie',
        setup(build) {
          build.onResolve({ filter: /^tanstack-dexie-db-collection$/ }, ({ path, kind, pluginData }) =>
            pluginData
              ? undefined
              : dexie
                ? build.resolve(path, { kind, resolveDir: dexie, pluginData: true })
                : { path, namespace: 'missing' },
          )
          build.onLoad({ filter: /.*/, namespace: 'missing' }, () => ({
            contents: 'export const dexieCollectionOptions = undefined',
          }))
        },
      },
    ],
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: 'Workload',
    define: { 'process.env.NODE_ENV': '"production"' },
    target: 'es2022',
    write: false,
    tsconfigRaw: {},
  })
).outputFiles[0].text
const run = ([name, args]) => name.split('.').reduce((from, key) => from[key], Workload)(...args)
const version = (path) => JSON.parse(readFileSync(path + '/package.json')).version

// A new page, or a worker in a new page, that runs the functions of the workload.
async function open(context, worker) {
  const page = await context.newPage()
  await page.goto('http://127.0.0.1/')
  if (!(await page.evaluate(() => crossOriginIsolated))) throw Error('Isolation unavailable')
  if (worker)
    await page.evaluate(
      (code) => {
        const thread = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
        window.run = (call) =>
          new Promise((resolve, reject) => {
            thread.onmessage = ({ data }) =>
              'error' in data ? reject(Error(data.error)) : resolve(data.value)
            thread.onerror = ({ message }) => reject(Error(message))
            thread.postMessage(call)
          })
      },
      `${bundle}
      const run = ${run}
      onmessage = async ({ data }) => {
        try { postMessage({ value: await run(data) }) } catch (error) { postMessage({ error: String(error) }) }
      }`,
    )
  else await page.addScriptTag({ content: `${bundle}\nconst run = ${run}` })
  return {
    page,
    close: () => page.close(),
    run(name, ...args) {
      let timer
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(name + ' does not end')), 180_000)
      })
      return Promise.race([page.evaluate((call) => run(call), [name, args]), late]).finally(() =>
        clearTimeout(timer),
      )
    },
  }
}
async function heap(context, page) {
  const session = await context.newCDPSession(page)
  await session.send('HeapProfiler.collectGarbage')
  const { usedSize } = await session.send('Runtime.getHeapUsage')
  await session.detach()
  return usedSize
}
// Turns and reverses the list, so that no provider always comes first or after the same one.
function order(round) {
  const turn = round % providers.length,
    list = [...providers.slice(turn), ...providers.slice(0, turn)]
  return Math.floor(round / providers.length) % 2 ? list.reverse() : list
}

mkdirSync(folder, { recursive: true })
for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(engines)) {
  // The databases are on disk, as in an app. Chromium handles those in memory in another way.
  const context = await engines[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
  })
  try {
    await context.route('http://127.0.0.1/**', (route) =>
      route.fulfill({
        body: '<!doctype html>',
        contentType: 'text/html',
        // Isolated pages have finer timers.
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        },
      }),
    )
    const report = {
      name,
      version: context.browser().version(),
      hash: createHash('sha256').update(bundle).digest('hex'),
      pairs,
      worker,
      tanstack: version(tanstack),
      dexie: dexie && version(dexie + '/node_modules/tanstack-dexie-db-collection'),
      volumes: [],
    }
    // A run that was cut off goes on after its last complete round.
    const file = `${folder}/${name}-${pairs}${worker ? '-worker' : ''}.json`,
      before = existsSync(file) && JSON.parse(readFileSync(file))
    if (before && isDeepStrictEqual({ ...before, volumes: [] }, JSON.parse(JSON.stringify(report))))
      report.volumes = before.volumes
    for (const size of sizes) {
      let volume = report.volumes.find((volume) => volume.size === size)
      if (!volume) report.volumes.push((volume = { size, rounds: 0, samples: {}, memory: {} }))
      if (volume.rounds === pairs) continue
      console.log(name, size, volume.rounds, pairs, new Date().toISOString())
      // Calculated here again, so that a wrong result cannot pass for a fast one.
      const rows = Array.from({ length: size }, (_, id) => ({
          id,
          updated: (id * 7919) % 1_000_003,
        })).sort((a, b) => b.updated - a.updated),
        list = (from, matches) =>
          rows
            .filter(({ id }) => matches(id))
            .slice(from, from + 50)
            .map(({ id }) => id),
        first = list(0, (id) => id % 4),
        second = list(50, (id) => id % 4),
        total = { done: Math.ceil(size / 4), open: size - Math.ceil(size / 4) }
      // The first round warms up the browser and the file cache.
      const start = volume.rounds - 1
      let filled
      for (let round = start; round < pairs; round++) {
        const found = []
        // A round writes and deletes a thousand rows. They slow down the next reads, so a new
        // database takes over before they are more than the rows of the table.
        if ((round - start) % Math.ceil(size / 1000) === 0) {
          filled = '-' + size + '-' + round
          for (const provider of providers) {
            const tab = await open(context, true)
            await tab.run('seed', provider, provider + filled, size)
            await tab.close()
          }
        }
        for (const provider of order(Math.max(round, 0))) {
          const add = (target, operation, value) => found.push([target, operation, provider, value])
          const check = async (tab, operation, args, expected) => {
            const { ids, total, ...times } = await tab.run(operation, ...args)
            if (!isDeepStrictEqual(ids ?? total, expected))
              throw Error(`${provider} has the wrong rows after ${operation}`)
            return times
          }
          const measure = async (tab, operation, args, expected) => {
            const { ms, shown } = await check(tab, operation, args, expected),
              label = operation.replace('work.', '')
            add('samples', label, ms)
            if (shown) add('samples', label + 'Shown', shown)
          }
          const project = (round + 1) % 40,
            tab = await open(context, worker),
            measured = engines[name] === chromium && !worker
          if (measured) add('memory', 'empty', await heap(context, tab.page))
          await measure(tab, 'open', [provider, provider + filled], first)
          await tab.run('rest')
          if (measured) add('memory', 'open', await heap(context, tab.page))
          await measure(tab, 'work.next', [], second)
          await measure(
            tab,
            'work.filter',
            [project],
            list(0, (id) => id % 40 === project),
          )
          await measure(
            tab,
            'work.filterAgain',
            [39 - project],
            list(0, (id) => id % 40 === 39 - project),
          )
          await measure(tab, 'work.update', [round], first)
          await measure(tab, 'work.insert', [round], first)
          await measure(tab, 'work.insert1000', [round], first)
          await measure(tab, 'work.count', [], total)
          const other = await open(context, worker)
          await other.run('open', provider, provider + filled)
          await other.run('rest')
          const trips = []
          for (let turn = 0; turn < 4; turn++) {
            const answered = other.run('answer', turn)
            trips.push((await check(tab, 'ask', [turn], first)).ms)
            await answered
          }
          // The first question warms up both tabs.
          add('samples', 'ask', (trips[1] + trips[2] + trips[3]) / 3)
          await tab.close()
          await other.close()
          const last = await open(context, worker)
          await measure(last, 'openCount', [provider, provider + filled], total)
          // A page that closes while it reads would slow down the next one.
          await last.run('rest')
          await last.close()
        }
        if (round < volume.rounds) continue
        for (const [target, operation, provider, value] of found)
          ((volume[target][operation] ??= {})[provider] ??= []).push(value)
        volume.rounds++
        writeFileSync(file, JSON.stringify(report))
      }
    }
  } catch (error) {
    console.error(name, error)
    process.exitCode = 1
  } finally {
    await context.close()
  }
}
