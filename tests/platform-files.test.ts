import { afterEach, expect, test, vi } from 'vitest'
import { database, summarize, table } from '../packages/db/src/index'
import { backup, importStore, restore } from '../packages/db/src/migrate'
import { privateWindow } from './private-window.js'

type Doc = { id: number; kind: string; name?: string; file?: Blob; parts?: unknown }
const docs = table<Doc>().primaryKey('id').index('kind')
const notes = table<{ id: number; text: string }>().primaryKey('id', { autoIncrement: true })
const make = (serial?: boolean) =>
  database(crypto.randomUUID(), { version: 1, tables: { docs, notes }, serial })
type DB = ReturnType<typeof make>
const file = (text = 'hello') => new Blob([text])
const doc = (id: number, extra: Partial<Doc> = {}): Doc => ({ id, kind: 'x', name: 'old', ...extra })
const apple = () => vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' })
afterEach(() => void vi.unstubAllGlobals())

// Like the hook of Sync, this one sends requests of its own, also from their results.
function chain(tx: IDBTransaction) {
  const store = tx.objectStore('$quark')
  store.put('edit', 'edit')
  store.getKey('missing').onsuccess = () => {
    store.get('edit').onsuccess = () => store.delete('edit')
  }
}
const observers: Record<string, (db: DB) => unknown> = {
  'no observer': () => {},
  'an observer': (db) => db.observe(() => {}),
  'a hook': (db) => db.hooks.add(chain),
  totals: async (db) => {
    const totals = summarize(db.docs, { n: 'count' })
    await totals.read()
  },
}
const writes: Record<string, (db: DB) => PromiseLike<unknown>> = {
  put: (db) => db.docs.put(doc(1, { file: file() })),
  add: (db) => db.docs.add(doc(9, { file: file() })),
  'nested put': (db) => db.docs.put(doc(1, { parts: [new Map([['a', new Set([file()])]])] })),
  'update with fields': (db) => db.docs.update(1, { file: file() }),
  'update with a function': (db) => db.docs.update(1, (row) => ({ ...row, file: file() })),
  bulkPut: (db) =>
    db.docs.bulkPut([
      doc(1, { name: 'new' }),
      doc(2, { file: file() }),
      doc(3, { file: file() }),
      doc(9, { name: 'new' }),
      doc(10, { file: file() }),
    ]),
  'bulkPut with a file first': (db) => db.docs.bulkPut([doc(1, { file: file() }), doc(9)]),
  'a long bulkPut': (db) =>
    db.docs.bulkPut(
      Array.from({ length: 80 }, (_, i) => doc(i, i === 70 ? { file: file() } : { name: 'new' })),
    ),
  updateAll: (db) =>
    db.docs
      .where({ kind: 'x' })
      .updateAll((row) => (row.id === 2 ? { ...row, file: file() } : { ...row, name: 'new' })),
  'updateAll with a file first': (db) =>
    db.docs.updateAll((row) => (row.id === 1 ? { ...row, file: file() } : null)),
  'queued commands': (db) =>
    db.transaction(['docs', 'notes'], (tx) => {
      tx.notes.put({ id: 1, text: 'new' })
      tx.docs.put(doc(1, { file: file() }))
      tx.docs.update(2, { name: 'new' })
      tx.docs.update(2, { file: file() })
    }),
  'an update after an update': (db) =>
    db.transaction(['docs'], (tx) => {
      tx.docs.update(1, { name: 'new' })
      tx.docs.update(1, { file: file() })
    }),
  'awaited commands': (db) =>
    db.transaction(['docs', 'notes'], async (tx) => {
      const row = await tx.docs.get(1)
      await tx.notes.put({ id: 1, text: 'new' })
      await tx.docs.put({ ...row!, file: file() })
    }),
  'parallel commands': (db) =>
    db.transaction(['docs', 'notes'], async (tx) => {
      await tx.docs.get(1)
      await Promise.all([
        tx.docs.put(doc(1, { file: file() })),
        tx.notes.put({ id: 1, text: 'new' }),
        tx.docs.update(2, { file: file() }),
      ])
    }),
}

for (const serial of [undefined, true])
  test(`a row with a refused file rejects and undoes its transaction${serial ? ' in a chain' : ''}`, async () => {
    for (const [watching, watch] of Object.entries(observers)) {
      const db = make(serial)
      await db.docs.bulkPut([doc(1), doc(2), doc(3)])
      await db.notes.put({ id: 1, text: 'old' })
      await watch(db)
      const before = [await db.docs.toArray(), await db.notes.toArray()]
      for (const [name, write] of Object.entries(writes)) {
        const refused = privateWindow()
        const label = `${name} with ${watching}`
        const revision = (await db.metadata<number>('revision'))!
        const reason = await write(db).then(
          () => 'resolved',
          (error) => error,
        )
        expect(reason, label).toMatchObject({ name: 'UnknownError' })
        expect(refused.length, label).toBe(1)
        expect([await db.docs.toArray(), await db.notes.toArray()], label).toEqual(before)
        // Neither the store nor the revision counter is stuck.
        await db.notes.put({ id: 1, text: 'old' })
        expect(await db.metadata('revision'), label).toBe(revision + 1)
        vi.restoreAllMocks()
      }
      db.close()
    }
  })

test('files wait for the requests before them and keep their order', async () => {
  apple()
  for (const serial of [undefined, true])
    for (const watch of Object.values(observers)) {
      const db = make(serial)
      await db.docs.bulkPut([doc(1), doc(2), doc(3)])
      await watch(db)
      const text = async (id: number) => (await db.docs.get(id))?.file?.text()
      expect(await db.docs.put(doc(7, { file: file('seven') }))).toBe(7)
      expect(await db.docs.update(7, { name: 'renamed' })).toMatchObject({ id: 7, name: 'renamed' })
      expect(await text(7)).toBe('seven')
      await db.docs.bulkPut([
        doc(4, { name: 'a' }),
        doc(5, { name: 'b', file: file('first') }),
        doc(6, { name: 'c' }),
        doc(5, { name: 'd', file: file('last') }),
        doc(1, { name: 'e' }),
      ])
      expect(await text(5)).toBe('last')
      expect((await db.docs.toArray()).map((row) => row.name).join()).toBe('e,old,old,a,d,c,renamed')
      const result = await db.transaction(['docs', 'notes'], async (tx) => {
        const keys = await Promise.all([
          tx.notes.add({ text: 'one' } as never),
          tx.docs.put(doc(8, { file: file('eight') })),
          tx.notes.add({ text: 'two' } as never),
          tx.docs.put(doc(9, { file: file('nine') })),
        ])
        const row = await tx.docs.update(8, (row) => ({ ...row, file: file('changed') }))
        return [...keys, await row!.file!.text(), (await tx.docs.get(9))!.id]
      })
      expect(result).toEqual([1, 8, 2, 9, 'changed', 9])
      expect(await text(8)).toBe('changed')
      expect(await db.docs.where({ kind: 'x' }).updateAll((row) => ({ ...row, name: 'all' }))).toBe(9)
      expect((await db.docs.toArray()).map((row) => row.name)).toEqual(Array(9).fill('all'))
      expect(await text(9)).toBe('nine')
      db.close()
    }
})

test('an import and a restore of files reject in a private window and work elsewhere', async () => {
  const source = make()
  await source.notes.bulkPut([1, 2, 3, 4, 5].map((id) => ({ id, text: 'note ' + id })))
  const convert = { map: ({ id, text }: any) => doc(id, id % 3 ? { file: file(text) } : {}) }
  const from = { database: source.name, store: 'notes' }
  const text = async (db: DB) =>
    Promise.all((await db.docs.toArray()).map((row) => row.file?.text() ?? row.name))
  const expected = ['note 1', 'note 2', 'old', 'note 4', 'note 5']
  apple()
  const imported = make()
  expect(await importStore(from, imported.docs, { ...convert, chunkSize: 4 })).toMatchObject({
    count: 5,
    verified: true,
  })
  expect(await text(imported)).toEqual(expected)
  const saved: Uint8Array[] = []
  for await (const part of backup(imported)) saved.push(part)
  const restored = make()
  await restore(restored, saved)
  expect(await text(restored)).toEqual(expected)

  const refused = privateWindow()
  for (const [i, copy] of [
    (db: DB) => importStore(from, db.docs, convert),
    (db: DB) => restore(db, saved),
  ].entries()) {
    const target = make()
    await expect(copy(target)).rejects.toMatchObject({ name: 'UnknownError' })
    expect(refused).toHaveLength(i + 1)
    expect(await target.docs.count()).toBe(0)
    await target.docs.put(doc(1))
    expect(await target.metadata('revision')).toBe(1)
    target.close()
  }
  for (const db of [source, imported, restored]) db.close()
})
