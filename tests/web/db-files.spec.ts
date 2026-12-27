import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Browser = Window & typeof globalThis & { Api: typeof import('@quarkstore/db') }

test.beforeEach(async ({ page }) => {
  const { outputFiles } = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'Api',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: outputFiles[0].text })
})

// A private window of WebKit refuses files. Behind another request, a refused file used to block
// its table until the page was loaded again.
test('a row with a file is stored or rejected, and the database keeps answering', async ({ page }) => {
  const { native, results } = await page.evaluate(async () => {
    const { database, summarize, table } = (window as Browser).Api
    type Doc = { id: number; kind: string; name: string; file?: Blob }
    const file = () => new Blob(['hello'])
    const doc = (id: number, extra: Partial<Doc> = {}): Doc => ({
      id,
      kind: 'x',
      name: 'old',
      ...extra,
    })
    // Ask the browser without a library.
    const native = await new Promise<string>((resolve) => {
      const open = indexedDB.open(crypto.randomUUID())
      open.onupgradeneeded = () => open.result.createObjectStore('files')
      open.onsuccess = () => {
        const tx = open.result.transaction('files', 'readwrite')
        tx.objectStore('files').put({ file: file() }, 1)
        tx.oncomplete = () => resolve('stored')
        tx.onabort = () => resolve(tx.error!.name)
      }
    })
    const make = (serial?: boolean) =>
      database(crypto.randomUUID(), {
        version: 1,
        tables: {
          docs: table<Doc>().primaryKey('id').index('kind'),
          notes: table<{ id: number; text: string }>().primaryKey('id'),
        },
        serial,
      })
    type DB = ReturnType<typeof make>
    const writes: Record<string, (db: DB) => PromiseLike<unknown>> = {
      put: (db) => db.docs.put(doc(1, { file: file() })),
      update: (db) => db.docs.update(1, { file: file() }),
      bulkPut: (db) =>
        db.docs.bulkPut([
          doc(2, { name: 'new' }),
          doc(1, { file: file() }),
          doc(3, { file: file() }),
          doc(4, { name: 'new' }),
          doc(5, { file: file() }),
        ]),
      updateAll: (db) =>
        db.docs
          .where({ kind: 'x' })
          .updateAll((row) => ({ ...row, name: 'new', ...(row.id === 1 && { file: file() }) })),
      queued: (db) =>
        db.transaction(['docs', 'notes'], (tx) => {
          tx.notes.put({ id: 1, text: 'new' })
          tx.docs.put(doc(1, { file: file() }))
          tx.docs.update(2, { name: 'new' })
        }),
      awaited: (db) =>
        db.transaction(['docs', 'notes'], async (tx) => {
          const row = await tx.docs.get(1)
          await tx.notes.put({ id: 1, text: 'new' })
          await tx.docs.put({ ...row!, file: file() })
        }),
      parallel: (db) =>
        db.transaction(['docs', 'notes'], async (tx) => {
          await tx.docs.get(1)
          await Promise.all([
            tx.notes.put({ id: 1, text: 'new' }),
            tx.docs.update(1, { file: file() }),
            tx.docs.put(doc(2, { name: 'new' })),
          ])
        }),
    }
    const timer = <T>(work: PromiseLike<T>) =>
      Promise.race([
        work,
        new Promise<never>((_, reject) => setTimeout(() => reject(Error('No answer')), 4000)),
      ])
    const results: Record<string, unknown> = {}
    for (const serial of [undefined, false, true])
      for (const watched of [false, true])
        for (const [name, write] of Object.entries(writes)) {
          const db = make(serial)
          let commits = 0
          if (watched) await summarize(db.docs, { n: 'count' }).read()
          const stop = watched ? db.observe(() => commits++) : () => {}
          try {
            await db.docs.bulkPut([doc(1), doc(2)])
            await db.notes.put({ id: 1, text: 'old' })
            const revision = (await db.metadata<number>('revision'))!
            const outcome = await timer(write(db)).then(
              () => 'stored',
              (error) => error.name + (error.name === 'Error' ? ' ' + error.message : ''),
            )
            // Neither the tables nor the revision are stuck.
            const rows = await timer(db.docs.toArray())
            const note = await timer(db.notes.get(1))
            await timer(db.docs.put(doc(9)))
            results[[name, serial, watched].join(' ')] = {
              outcome,
              file: await rows[0].file?.text(),
              changed: rows.some((row) => row.name === 'new' || row.id > 2) || note!.text === 'new',
              revisions: (await db.metadata<number>('revision'))! - revision,
            }
          } catch (error) {
            results[[name, serial, watched].join(' ')] = String(error)
          } finally {
            stop()
            db.close()
            indexedDB.deleteDatabase(db.name)
          }
        }
    return { native, results }
  })
  expect(Object.keys(results)).toHaveLength(42)
  for (const [name, result] of Object.entries(results))
    expect(result, name).toEqual(
      native === 'stored'
        ? { outcome: 'stored', file: 'hello', changed: !/^(put|update) /.test(name), revisions: 2 }
        : { outcome: native, file: undefined, changed: false, revisions: 1 },
    )
})
