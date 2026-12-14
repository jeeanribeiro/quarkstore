import { test, expect } from '@playwright/test'
import { build } from 'esbuild'

declare global {
  interface Window {
    candidate: typeof import('dexie')
    io: typeof import('dexie-export-import')
    portable: { portableBlobs(db: import('dexie').default): void }
  }
}
let js: string
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
      import * as candidate from '@quarkstore/dexie'
      import * as io from '@quarkstore/dexie/export-import'
      import * as portable from '@quarkstore/dexie/portable-blobs'
      Object.assign(window,{candidate,io,portable})
    `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'iife',
    target: 'es2020',
    write: false,
  })
  js = result.outputFiles[0].text
})
test.beforeEach(async ({ page }) => {
  await page.route('**/compat.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Compatibility</title>' }),
  )
  await page.goto('./compat.html')
  await page.addScriptTag({ content: js })
})

test('liveQuery accepts immediate cancellation and reports synchronous errors to the observer', async ({
  page,
}) => {
  const state = await page.evaluate(async () => {
    const { liveQuery } = window.candidate
    let calls = 0
    const cancelled = liveQuery(() => ++calls).subscribe({
      start: (subscription) => subscription.unsubscribe(),
    })
    const failure = await new Promise<string>((resolve) => {
      const subscription = liveQuery(() => {
        throw new Error('synchronous failure')
      }).subscribe({
        error: (e) => {
          subscription.unsubscribe()
          resolve(e.message)
        },
      })
    })
    return [cancelled.closed, calls, failure]
  })
  expect(state).toEqual([true, 0, 'synchronous failure'])
})

test('a stale live query cannot replace a newer result, even after changing tables', async ({
  page,
}) => {
  const state = await page.evaluate(async () => {
    const { Dexie, liveQuery } = window.candidate
    const db = new Dexie('reactive-switch')
    db.version(1).stores({ active: '', left: '', right: '' })
    const active = db.table('active')
    await active.put('left', 0)
    await db.table('left').put('old', 0)
    await db.table('right').put('new', 0)
    let release!: () => void, started!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const reading = new Promise<void>((resolve) => (started = resolve))
    const values: string[] = []
    let pending = false
    const data = liveQuery(async () => {
      const table = await active.get(0)
      const value = await db.table(table).get(0)
      if (pending && table === 'left') {
        started()
        await gate
      }
      return value
    })
    const result = await new Promise<string>((resolve, reject) => {
      const sub = data.subscribe({
        next(value) {
          values.push(value)
          if (value === 'old') {
            pending = true
            void db
              .table('left')
              .put('stale', 0)
              .then(() => reading)
              .then(() => active.put('right', 0))
              .catch(reject)
          } else if (value === 'new') {
            release()
            void db.table('right').put('final', 0).catch(reject)
          } else if (value === 'final') {
            sub.unsubscribe()
            resolve(data.getValue!())
          } else reject(new Error('Stale value ' + value))
        },
        error: reject,
      })
    })
    await db.delete()
    return { values, result }
  })
  expect(state).toEqual({ values: ['old', 'new', 'final'], result: 'final' })
})

test('portable files preserve bytes, type, shared references, maps, cursor reads and rollback', async ({
  page,
}) => {
  const state = await page.evaluate(async () => {
    const { Dexie } = window.candidate
    const { portableBlobs } = window.portable
    const db = new Dexie('portable', { addons: [portableBlobs] })
    db.version(1).stores({ files: 'id,label' })
    const table = db.table('files')
    const file = new File(['α👍'], 'demo.txt', { type: 'text/plain', lastModified: 123 })
    const row = {
      id: 1,
      label: 'first',
      file,
      more: new Map([['attachment', file]]),
      tags: new Set([file]),
    }
    await table.put(row)
    await db
      .transaction('rw', table, async () => {
        await table.put({ ...row, id: 2 })
        await table.add(row)
      })
      .then(
        () => {
          throw Error('must abort')
        },
        (err) => {
          if (err.name !== 'ConstraintError') throw err
        },
      )
    db.close()
    await db.open()
    const item = await table.get(1)
    const values = await table.bulkGet([1, 2])
    const tags: string[] = []
    await table.orderBy('label').each((x) => {
      tags.push(x.file.name)
    })
    const blob = await window.io.exportDB(db)
    const other = new Dexie('import-portable', { addons: [portableBlobs] })
    other.version(1).stores({ files: 'id,label' })
    await other.open()
    await window.io.importInto(other, blob, { acceptNameDiff: true, chunkSizeBytes: 7 })
    const restored = await other.table('files').get(1)
    const result = [
      await item.file.text(),
      item.file.type,
      item.file.name,
      item.file.lastModified,
      item.file === item.more.get('attachment'),
      item.tags.has(item.file),
      values[0].file instanceof File,
      values[1] === undefined,
      tags,
      await restored.file.text(),
    ]
    await db.delete()
    await other.delete()
    return result
  })
  expect(state).toEqual([
    'α👍',
    'text/plain',
    'demo.txt',
    123,
    true,
    true,
    true,
    true,
    ['demo.txt'],
    'α👍',
  ])
})

test('tiny UTF-8 chunks keep progress callbacks and a bounded number of file reads', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { Dexie } = window.candidate
    const db = new Dexie('chunk-boundaries')
    db.version(1).stores({ entries: 'id' })
    const value = '😺漢字'.repeat(31000)
    await db.table('entries').put({ id: 1, value })
    const archive = await window.io.exportDB(db)
    await db.delete()
    let reads = 0,
      progress = 0
    const slice = archive.slice.bind(archive)
    archive.slice = (...args) => {
      reads++
      return slice(...args)
    }
    const copy = await window.io.importDB(archive, {
      chunkSizeBytes: 127,
      progressCallback: () => {
        progress++
        return true
      },
    })
    const same = (await copy.table('entries').get(1)).value === value
    await copy.delete()
    return { reads, same, progress }
  })
  expect(result.same).toBe(true)
  expect(result.reads).toBeLessThanOrEqual(4)
  expect(result.progress).toBeGreaterThan(0)
})
