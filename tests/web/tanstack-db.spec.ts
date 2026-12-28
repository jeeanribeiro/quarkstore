import { test, expect, type Page } from '@playwright/test'
import { build } from 'esbuild'

const bundled = build({
  stdin: {
    contents: `export * from '@tanstack/db'
      export { database, table } from '@quarkstore/db'
      export { quarkStoreCollectionOptions } from '@quarkstore/tanstack-db'
      export { simulate } from './tests/tanstack-model'`,
    resolveDir: process.cwd(),
  },
  format: 'iife',
  globalName: 'Tan',
  bundle: true,
  write: false,
  tsconfigRaw: {},
})
type Task = { id: number; status: string; updated: number; title: string }
async function load(page: Page) {
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: (await bundled).outputFiles[0].text })
}
// `read()` counts the rows that the page has got from this database. It also has one of its own.
async function connect(page: Page, name: string) {
  await load(page)
  await page.evaluate(async (name) => {
    let rows = 0
    for (const { prototype } of [IDBObjectStore, IDBIndex] as any[])
      for (const method of ['get', 'getAll', 'getAllRecords', 'openCursor']) {
        const native = prototype[method]
        if (!native) continue
        prototype[method] = function (...args: unknown[]) {
          const request = native.apply(this, args),
            store = this.objectStore ?? this
          if (store.name !== '$quark' && store.transaction.db.name === name)
            request.addEventListener('success', () => {
              rows += Array.isArray(request.result) ? request.result.length : +!!request.result
            })
          return request
        }
      }
    const { database, table } = (window as any).Tan
    const db = database(name, {
      version: 1,
      tables: { tasks: table().primaryKey('id').index(['status', 'updated']) },
    })
    await db.open()
    Object.assign(window, { db, read: () => rows })
  }, name)
}
// The 50 newest open tasks.
async function list(page: Page) {
  await page.evaluate(() => {
    const { db, Tan } = window as any,
      { eq, ...tan } = Tan
    const tasks = tan.createCollection(tan.quarkStoreCollectionOptions({ table: db.tasks }))
    const newest = tan.createLiveQueryCollection((q: any) =>
      q
        .from({ t: tasks })
        .where(({ t }: any) => eq(t.status, 'open'))
        .orderBy(({ t }: any) => t.updated, 'desc')
        .limit(50),
    )
    newest.subscribeChanges(() => {})
    Object.assign(window, { tasks, newest })
  })
}
async function open(page: Page, name: string) {
  await connect(page, name)
  await list(page)
}
const shown = (page: Page): Promise<Task[]> =>
  page.evaluate(() =>
    (window as any).newest.toArray.map(({ id, status, updated, title }: Task) => ({
      id,
      status,
      updated,
      title,
    })),
  )
const top = async (page: Page) => (await shown(page))[0]?.title
async function close(...pages: Page[]) {
  for (const page of pages)
    await page.evaluate(async () => {
      const { newest, tasks, db } = window as any
      await newest.cleanup()
      await tasks.cleanup()
      db.close()
    })
}
const task = (id: number, updated: number, title: string) => ({ id, status: 'open', updated, title })

test('one page of 100,000 rows reads only that page', async ({ playwright, browserName, baseURL }) => {
  test.setTimeout(120_000)
  // On disk, as in an app. Chromium takes four times as long to fill a table in memory.
  const context = await playwright[browserName].launchPersistentContext('', { baseURL }),
    page = await context.newPage()
  const name = 'tanstack-' + crypto.randomUUID(),
    size = 100_000
  // The library creates the table and a worker fills it. On a page, WebKit for Windows would take
  // minutes. The page keeps its connection meanwhile. Firefox gives up on opening a database that is
  // still busy after ten seconds, and so many new rows can keep a slow disk busy for longer.
  await connect(page, name)
  await page.evaluate(
    ({ name, size }) => {
      const work = (name: string, size: number) => {
        const opened = indexedDB.open(name)
        opened.onsuccess = () => {
          const db = opened.result
          let from = 0
          const batch = () => {
            if (from >= size) {
              db.close()
              return postMessage('done')
            }
            const tx = db.transaction('tasks', 'readwrite'),
              tasks = tx.objectStore('tasks')
            for (const end = Math.min(size, from + 10_000); from < end; from++)
              tasks.put({
                id: from,
                status: from % 4 ? 'open' : 'done',
                updated: (from * 7919) % size,
                title: 'Task ' + from,
              })
            tx.oncomplete = batch
          }
          batch()
        }
      }
      const code = `(${work})(${JSON.stringify(name)}, ${size})`
      const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
      return new Promise((done, fail) => {
        worker.onmessage = done
        worker.onerror = fail
      })
    },
    { name, size },
  )
  const expected = Array.from({ length: size }, (_, id) => ({ id, updated: (id * 7919) % size }))
    .filter(({ id }) => id % 4)
    .sort((a, b) => b.updated - a.updated)
    .map(({ id }) => id)
  const state = () =>
    page.evaluate(() => ({ held: (window as any).tasks.size, read: (window as any).read() }))
  await list(page)
  await page.evaluate(() => (window as any).newest.preload())
  expect((await shown(page)).map(({ id }) => id)).toEqual(expected.slice(0, 50))
  // One more row tells whether another page follows.
  expect(await state()).toEqual({ held: 50, read: 51 })
  await page.evaluate(() => (window as any).newest.utils.setWindow({ offset: 50, limit: 50 }))
  expect((await shown(page)).map(({ id }) => id)).toEqual(expected.slice(50, 100))
  const { held, read } = await state()
  expect(held).toBe(100)
  expect(read).toBeLessThan(110)
  await close(page)
  await context.close()
})

test('a change in one tab appears in the other', async ({ page, context }) => {
  const name = 'tanstack-' + crypto.randomUUID(),
    other = await context.newPage()
  await open(page, name)
  await page.evaluate(() =>
    (window as any).db.tasks.bulkPut(
      Array.from({ length: 200 }, (_, id) => ({
        id,
        status: 'open',
        updated: id,
        title: 'Task ' + id,
      })),
    ),
  )
  await open(other, name)
  for (const tab of [page, other]) await expect.poll(() => top(tab)).toBe('Task 199')

  await other.evaluate(
    (row) => (window as any).tasks.insert(row).when('settled'),
    task(500, 500, 'New'),
  )
  await expect.poll(() => top(page)).toBe('New')
  await page.evaluate(() =>
    (window as any).tasks.update(500, (draft: Task) => void (draft.title = 'Seen')).when('settled'),
  )
  await expect.poll(() => top(other)).toBe('Seen')
  // A write that does not go through TanStack DB.
  await other.evaluate(() => (window as any).db.tasks.delete(500))
  for (const tab of [page, other]) {
    await expect.poll(() => top(tab)).toBe('Task 199')
    expect(await shown(tab)).toHaveLength(50)
  }
  await close(page, other)
})

test('a write is shown at once, saved before it is confirmed and taken back if it fails', async ({
  page,
  context,
}) => {
  const name = 'tanstack-' + crypto.randomUUID(),
    other = await context.newPage()
  await open(page, name)
  await page.evaluate(() =>
    (window as any).db.tasks.bulkPut(
      Array.from({ length: 200 }, (_, id) => ({
        id,
        status: 'open',
        updated: id,
        title: 'Task ' + id,
      })),
    ),
  )
  await expect.poll(() => top(page)).toBe('Task 199')
  await open(other, name)
  const insert = (row: Task) =>
    page.evaluate(async (row) => {
      const { tasks, newest } = window as any
      const transaction = tasks.insert(row),
        first = newest.toArray[0].title
      const result = await transaction.when('settled').then(
        () => 'saved',
        (error: Error) => error.name + ': ' + error.message,
      )
      return { first, result, after: newest.toArray[0].title }
    }, row)
  const stored = (id: number) =>
    other.evaluate((id) => (window as any).db.tasks.get(id).then((row: Task) => row?.title), id)

  expect(await insert(task(500, 500, 'New'))).toEqual({ first: 'New', result: 'saved', after: 'New' })
  expect(await stored(500)).toBe('New')

  // The collection has not loaded task 3, so it cannot know that the key is taken.
  const taken = await insert(task(3, 600, 'Taken'))
  expect(taken).toMatchObject({ first: 'Taken', after: 'New' })
  expect(taken.result).toContain('ConstraintError')
  expect(await stored(3)).toBe('Task 3')

  // The transaction has already written the row when it aborts.
  await page.evaluate(() => {
    const { db } = window as any
    db.hooks.add((_: IDBTransaction, __: unknown, fail: (error: Error) => void) =>
      fail(Error('No space')),
    )
  })
  expect(await insert(task(501, 700, 'Lost'))).toEqual({
    first: 'Lost',
    result: 'Error: No space',
    after: 'New',
  })
  expect(await stored(501)).toBeUndefined()
  await close(page, other)
})

test('live queries follow random changes', async ({ page, browserName }) => {
  test.setTimeout(120_000)
  await load(page)
  // WebKit for Windows answers one IndexedDB request per frame.
  const [seeds, steps] = browserName === 'webkit' ? [3, 25] : [12, 50]
  for (let seed = 1; seed <= seeds; seed++)
    expect(
      await page.evaluate(({ seed, steps }) => (window as any).Tan.simulate(seed, steps), {
        seed,
        steps,
      }),
    ).toBeGreaterThan(0)
})
