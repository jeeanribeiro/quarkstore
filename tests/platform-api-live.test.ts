import { expect, test, vi } from 'vitest'
import { get } from 'svelte/store'
import { database, table } from '../packages/db/src/index'
import { live } from '../packages/reactive/src/index'
import * as vue from '../packages/vue/src/index'
import * as svelte from '../packages/svelte/src/index'

const rows = table<{ id: number; status: string }>().primaryKey('id').index('status')
const make = () =>
  database(crypto.randomUUID(), { version: 1, tables: { projects: rows, tasks: rows, other: rows } })

test('live computations use one scoped snapshot and publish objects by reference', async () => {
  const db = make()
  const value = live(db, ['projects', 'tasks'], async (tx) => ({
    project: await tx.projects.get(1),
    open: await tx.tasks.where({ status: 'open' }).count(),
  }))
  const second = live(db, ['projects', 'tasks'], (tx) => tx.tasks.count())
  const first = { data: undefined, loading: true }
  expect(value.getSnapshot()).toEqual(first)
  expect(value.getServerSnapshot()).toEqual(first)
  const changes = vi.fn(),
    secondChanges = vi.fn()
  const stop = value.subscribe(changes),
    off = second.subscribe(secondChanges)
  try {
    await vi.waitFor(() => expect(changes).toHaveBeenCalledWith({ project: undefined, open: 0 }))
    await db.transaction(['projects', 'tasks'], (tx) => {
      tx.projects.put({ id: 1, status: 'ready' })
      tx.tasks.put({ id: 2, status: 'open' })
    })
    await vi.waitFor(() => expect(value.getSnapshot().data?.open).toBe(1))
    expect(changes.mock.calls.map(([v]) => v)).toEqual([
      { project: undefined, open: 0 },
      { project: { id: 1, status: 'ready' }, open: 1 },
    ])
    await db.other.clear()
    await value.refresh()
    await second.refresh()
    expect(changes).toHaveBeenCalledTimes(3)
    expect(secondChanges.mock.calls).toEqual([[0], [1]])
    expect(value.getServerSnapshot()).toEqual(first)
  } finally {
    stop.unsubscribe()
    off.unsubscribe()
    db.close()
  }
  expect(value.getSnapshot()).toEqual(first)
})

test('a remote invalidation retries errors and an unchanged primitive recovers once', async () => {
  const db = make(),
    channel = new BroadcastChannel('quark:' + db.name)
  let fail = false
  const read = vi.fn(() => {
    if (fail) throw Error('retry')
    return 0
  })
  const stream = live(db, ['tasks'], read)
  const next = vi.fn(),
    error = vi.fn(),
    sub = stream.subscribe({ next, error })
  try {
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(0))
    await db.other.put({ id: 1, status: 'x' })
    await stream.refresh()
    expect(read).toHaveBeenCalledTimes(2)
    expect(next).toHaveBeenCalledOnce()
    fail = true
    channel.postMessage({
      sender: 'external',
      external: true,
      revision: 2,
      changes: [{ table: 'tasks' }],
    })
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce())
    expect(stream.getSnapshot().error).toBeInstanceOf(Error)
    fail = false
    channel.postMessage({
      sender: 'external',
      external: true,
      revision: 3,
      changes: [{ table: 'tasks' }],
    })
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(2))
    expect(stream.getSnapshot()).toEqual({ data: 0, loading: false })
  } finally {
    sub.unsubscribe()
    channel.close()
    db.close()
  }
})

test('computed refresh cancels stale publications and coalesces bursts during a read', async () => {
  const db = make()
  let calls = 0
  const stream = live(db, ['tasks'], async (tx) => {
    const id = ++calls
    await tx.tasks.get(1)
    if (id === 3) for (let i = 0; i < 30; i++) db.refresh('tasks')
    return id
  })
  const next = vi.fn(),
    sub = stream.subscribe(next)
  try {
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(1))
    await Promise.all([stream.refresh(), stream.refresh()])
    await vi.waitFor(() => expect(next.mock.calls).toEqual([[1], [3], [4]]))
    expect(calls).toBe(4)
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('queries and computations are lazy on the server, including disabled inputs', () => {
  const db = make()
  const open = vi.spyOn(db, 'open')
  const value = live(db, ['tasks'], (tx) => tx.tasks.count())
  expect(get(svelte.useLive(value))).toEqual({ data: undefined, loading: true })
  expect(vue.useLive(() => value).loading.value).toBe(true)
  for (const disabled of [false, undefined, null] as const) {
    expect(get(svelte.useQuery(disabled))).toEqual({ data: [], loading: false })
    expect(vue.useQuery(() => disabled).loading.value).toBe(false)
  }
  expect(open).not.toHaveBeenCalled()
})

if (false) {
  const db = make()
  const stream = live(db, ['tasks'], (tx) => {
    // @ts-expect-error snapshots are read only
    tx.tasks.where({ id: 1 }).deleteAll()
    // @ts-expect-error table outside snapshot
    tx.other.get(1)
    // @ts-expect-error the primary key is a number
    tx.tasks.get('a')
    return tx.tasks.count()
  })
  const count: number | undefined = stream.getSnapshot().data
  stream.subscribe((n) => n.toFixed())
  void count
  // @ts-expect-error unknown table
  live(db, ['missing'], () => true)
}
