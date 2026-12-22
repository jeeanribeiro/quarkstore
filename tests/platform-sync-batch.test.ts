import { expect, onTestFinished, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { createSync, type Operation, type Remote } from '../packages/sync/src/index'

type Key = string | number
const tasks = table<{ id: Key; title: string }>().primaryKey('id')
const row = (id: Key, title = 'local') => ({ id, title })
const change = (key: Key, revision: number, table = 'tasks'): Remote => ({
  table,
  key,
  revision,
  value: row(key, 'remote ' + revision),
})

function device() {
  const db = database(crypto.randomUUID(), { version: 1, tables: { tasks, notes: tasks } })
  const sent: Operation[] = []
  let revision = 0
  let changes: Remote[] = []
  let duringPull: (() => Promise<unknown>) | undefined
  const sync = createSync(db, {
    endpoint: 'http://local',
    workspace: 'demo',
    tables: ['tasks', 'notes'],
    token: () => 'alice',
    automatic: false,
    fetch: async (url, init) => {
      const action = new URL(String(url)).searchParams.get('action')
      if (action === 'session') return Response.json({ id: 'alice' })
      if (action === 'push') {
        const { operations }: { operations: Operation[] } = JSON.parse(String(init?.body))
        sent.push(...operations)
        const results = operations.map(({ id, ...op }) => ({
          id,
          remote: { ...op, revision: ++revision },
        }))
        return Response.json({ results })
      }
      await duringPull?.()
      duringPull = undefined
      return Response.json({ changes: changes.splice(0), cursor: revision, more: false })
    },
  })
  onTestFinished(() => {
    vi.restoreAllMocks()
    sync.dispose()
    db.close()
  })
  function pull(page: Remote[], edit?: () => Promise<unknown>) {
    changes = page
    revision = Math.max(revision, ...page.map((r) => r.revision))
    duringPull = edit
    return sync.flush()
  }
  return { db, sync, sent, pull }
}

test('reserving and acknowledging a dense batch use bounded reads and keep each base revision', async () => {
  const { db, sync, pull, sent } = device()
  const keys = [4, 2, 7, 1, 6, 8, 5, 3]
  await pull(keys.map((key, i) => change(key, i + 1)))
  await db.tasks.bulkPut(keys.map((id) => row(id)))
  await db.tasks.delete(2)
  const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  await sync.flush()
  expect(sent.map(({ key, revision, value }) => [key, revision, value])).toEqual(
    Array.from({ length: keys.length }, (_, i) => {
      const id = i + 1
      return [id, keys.indexOf(id) + 1, id === 2 ? null : row(id)]
    }),
  )
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(get.mock.calls.filter(([key]) => Array.isArray(key))).toHaveLength(0)
  expect(scan).toHaveBeenCalled()
  for (const [range, limit] of scan.mock.calls) {
    expect(range).toBeInstanceOf(IDBKeyRange)
    expect(limit).toBeLessThanOrEqual(keys.length)
  }
})

test.each([{ extra: [1.5] }, { extra: [1.1, 1.2, 1.3, 1.4, 1.5] }])(
  'sparse base reads skip unrelated fractional keys $extra and retain the last revision',
  async ({ extra }) => {
    const { db, sync, pull, sent } = device()
    // With just one extra key the range has the requested count, but key 3 is missing.
    const keys = [1, ...extra, 2, 4]
    await pull(keys.map((id, i) => change(id, i + 1)))
    const edited = [1, 2, 3, 4]
    await db.tasks.bulkPut(edited.map((id) => row(id)))
    const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
    const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll')
    await sync.flush()
    expect(sent.map((op) => op.revision)).toEqual([1, keys.length - 1, 0, keys.length])
    expect(await db.tasks.get(1.5)).toEqual(row(1.5, 'remote ' + (extra.length + 1)))
    for (const [range, limit] of probe.mock.calls) {
      if (range instanceof IDBKeyRange && range.includes(['base', 'tasks', 1.5]))
        expect(limit).toBeLessThanOrEqual(edited.length + 1)
    }
    for (const [range] of scan.mock.calls) {
      if (range instanceof IDBKeyRange) expect(range.includes(['base', 'tasks', 1.5])).toBe(false)
    }
    expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  },
)

test('shuffled pulls match pending edits and open conflicts by key across repeated rows', async () => {
  const { db, sync, pull } = device()
  await pull(['d', 'b', 'c', 'a'].map((id, i) => change(id, i + 1)))
  // These edits commit after the cycle takes its list of pending keys.
  await pull(
    ['b', 'a', 'd', 'c', 'd', 'b', 'a', 'c'].map((id, i) => change(id, i + 5)),
    () => db.tasks.bulkPut([row('d'), row('b')]),
  )
  expect(await db.tasks.toArray()).toEqual([
    row('a', 'remote 11'),
    row('b'),
    row('c', 'remote 12'),
    row('d'),
  ])
  expect(await sync.conflicts()).toMatchObject([
    { base: row('b', 'remote 2'), local: row('b'), remote: change('b', 10), fields: ['title'] },
    { base: row('d', 'remote 1'), local: row('d'), remote: change('d', 9), fields: ['title'] },
  ])
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 2 })
  expect(await db.metadata('cursor')).toBe(12)
})

test('equal-looking keys in different tables and key types retain distinct bases', async () => {
  const { db, sync, pull, sent } = device()
  await pull([change('1', 1), change(1, 2, 'notes'), change(1, 3), change('1', 4, 'notes')])
  await db.tasks.bulkPut([row('1'), row(1)])
  await db.notes.bulkPut([row('1'), row(1)])
  await sync.flush()
  expect(sent.map(({ table, key, revision }) => [table, key, revision])).toEqual([
    ['notes', 1, 2],
    ['notes', '1', 4],
    ['tasks', 1, 3],
    ['tasks', '1', 1],
  ])
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('edits reach the open conflicts of their rows before and after the only lookup answers', async () => {
  const { db, sync, pull } = device()
  await pull(['a', 'b', 'c', 'd'].map((id, i) => change(id, i + 1)))
  await pull([change('b', 5), change('d', 6)], () => db.tasks.bulkPut([row('b'), row('d')]))
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 2 })

  await db.tasks.bulkPut(['a', 'b', 'c', 'd'].map((id) => row(id, 'batch')))
  const local = async () => (await sync.conflicts()).map((c) => c.local)
  expect(await local()).toEqual([row('b', 'batch'), row('d', 'batch')])
  expect(await sync.stats()).toMatchObject({ pending: 2, conflicts: 2 })

  await db.transaction(['tasks'], async (tx) => {
    await tx.tasks.put(row('b', 'first'))
    await tx.tasks.get('a')
    await tx.tasks.put(row('c', 'later'))
    await tx.tasks.put(row('d', 'later'))
    await tx.tasks.delete('b')
  })
  expect(await local()).toEqual([null, row('d', 'later')])
  expect(await sync.stats()).toMatchObject({ pending: 2, conflicts: 2 })
  expect(await db.metadata(['pending', 'tasks', 'c'])).toMatchObject({ value: row('c', 'later') })

  // The last conflict goes away in the transaction that queues its row.
  const [first, second] = await sync.conflicts()
  await sync.resolve(first, 'local')
  await sync.resolve(second, row('d', 'merged'))
  expect(await sync.stats()).toMatchObject({ pending: 4, conflicts: 0 })
  expect(await db.metadata(['pending', 'tasks', 'd'])).toMatchObject({ value: row('d', 'merged') })
})
