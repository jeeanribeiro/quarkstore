import { test, expect, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live, mutation, optimistic } from '../packages/reactive/src/index'
test('committed top 50 stays full, shared subscriptions and stale reads', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { tasks: table<{ id: number; status: string }>().primaryKey('id').index('status') },
  })
  await db.tasks.bulkPut(Array.from({ length: 60 }, (_, id) => ({ id, status: 'open' })))
  const q = db.tasks.where({ status: 'open' }).limit(50),
    query = live(q)
  const spy = vi.spyOn(q, 'toArray')
  const lengths: number[] = []
  const sub = query.subscribe((rows) => lengths.push(rows.length))
  const twin = live(db.tasks.where({ status: 'open' }).limit(50)).subscribe(() => {})
  await vi.waitFor(() => expect(lengths).toEqual([50]))
  await db.tasks.put({ id: 100, status: 'closed' })
  expect(spy).toHaveBeenCalledTimes(1)
  await db.tasks.update(1, (row) => ({ ...row, status: 'closed' }))
  await vi.waitFor(() => expect(lengths).toEqual([50, 50]))
  expect(query.getSnapshot().data.at(-1)?.id).toBe(50)
  await db.tasks.add({ id: -1, status: 'open' })
  expect(query.getSnapshot().data[0].id).toBe(-1)
  expect(spy).toHaveBeenCalledTimes(2)
  const stale = query.refresh()
  await query.refresh()
  await stale
  expect(lengths).toEqual([50, 50, 50, 50])
  sub.unsubscribe()
  twin.unsubscribe()
  expect(query.getSnapshot().loading).toBe(true)
  db.close()
})
const open = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: { tasks: table<{ id: number }>().primaryKey('id') },
  })
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
// Another tab commits a row. This one only gets a message.
const remote = async (db: ReturnType<typeof open>, channel: BroadcastChannel, id: number) => {
  await db.run(
    ['tasks'],
    [
      (tx, next) => {
        tx.objectStore('tasks').put({ id })
        tx.objectStore('$quark').put(id, 'revision')
        next()
      },
    ],
  )
  channel.postMessage({ sender: 'tab', revision: id, external: true, changes: [{ table: 'tasks' }] })
}
test('commits that outpace the read neither cancel it nor stack up more reads', async () => {
  const db = open(),
    q = db.tasks.limit(5),
    read = q.toArray.bind(q)
  let running = 0,
    peak = 0,
    ended = -Infinity
  const pauses: number[] = []
  vi.spyOn(q, 'toArray').mockImplementation(async (signal) => {
    peak = Math.max(peak, ++running)
    pauses.push(performance.now() - ended)
    // The snapshot belongs to the start of the read. Later commits are not part of it.
    const rows = await read(signal)
    await pause(20)
    running--
    ended = performance.now()
    return rows
  })
  const published = vi.fn()
  const sub = live(q).subscribe(published),
    channel = new BroadcastChannel('quark:' + db.name)
  let revision = 100
  const commit = () =>
    channel.postMessage({
      sender: 'another tab',
      revision: ++revision,
      external: true,
      changes: [{ table: 'tasks' }],
    })
  let timer
  try {
    await vi.waitFor(() => expect(published).toHaveBeenCalledTimes(1))
    timer = setInterval(commit, 4)
    await vi.waitFor(() => expect(published.mock.calls.length).toBeGreaterThan(4), { timeout: 3000 })
    clearInterval(timer)
    expect(peak).toBe(1)
    // A read blocks the writers of its table, so they get a pause of about the same length.
    expect(Math.min(...pauses)).toBeGreaterThan(10)
  } finally {
    clearInterval(timer)
    channel.close()
    sub.unsubscribe()
    db.close()
  }
})
test('a commit during a read is picked up by the next one even when nothing follows it', async () => {
  const db = open(),
    q = db.tasks.limit(5),
    read = q.toArray.bind(q)
  const seen: number[][] = []
  let reads = 0
  vi.spyOn(q, 'toArray').mockImplementation(async (signal) => {
    const rows = await read(signal)
    // Commit between the snapshot and its publication.
    if (++reads === 1) await db.tasks.put({ id: 7 })
    return rows
  })
  const sub = live(q).subscribe((rows) => seen.push(rows.map((row) => row.id)))
  await vi.waitFor(() => expect(seen).toEqual([[], [7]]))
  sub.unsubscribe()
  db.close()
})
test('a local edit never appears ahead of an earlier commit that is still waiting to be read', async () => {
  const db = open(),
    q = db.tasks.limit(5),
    read = q.toArray.bind(q)
  vi.spyOn(q, 'toArray').mockImplementation(async (signal) => {
    await pause(60)
    return read(signal)
  })
  const seen: number[][] = []
  const sub = live(q).subscribe((rows) => seen.push(rows.map((row) => row.id)))
  const channel = new BroadcastChannel('quark:' + db.name)
  try {
    await vi.waitFor(() => expect(seen).toEqual([[]]), { interval: 1 })
    // The live query still pauses after its first read.
    await remote(db, channel, 1)
    await pause(5)
    await db.tasks.put({ id: 2 })
    expect(await db.metadata('revision')).toBe(2)
    await vi.waitFor(() => expect(seen.at(-1)).toEqual([1, 2]), { timeout: 2000 })
    expect(seen.filter((ids) => ids.includes(2) && !ids.includes(1))).toEqual([])
  } finally {
    channel.close()
    sub.unsubscribe()
    db.close()
  }
})
test('a page suspended for minutes during a read shows later changes within a second', async () => {
  const db = open(),
    q = db.tasks.limit(5),
    read = q.toArray.bind(q)
  const channel = new BroadcastChannel('quark:' + db.name)
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  vi.spyOn(q, 'toArray').mockImplementationOnce(async (signal) => {
    const rows = await read(signal)
    await remote(db, channel, 1)
    vi.advanceTimersByTime(600000)
    return rows
  })
  const seen: number[][] = []
  const sub = live(q).subscribe((rows) => seen.push(rows.map((row) => row.id)))
  try {
    await vi.waitFor(() => expect(seen).toEqual([[]]), { interval: 1 })
    // An edit on this page also waits, because it comes after the one of the other tab.
    await db.tasks.put({ id: 2 })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(() => expect(seen).toEqual([[], [1, 2]]), { interval: 1 })
  } finally {
    vi.useRealTimers()
    channel.close()
    sub.unsubscribe()
    db.close()
  }
})
test('unsubscribing during a read or the pause after it leaves nothing running', async () => {
  const db = open(),
    q = db.tasks.limit(5),
    read = q.toArray.bind(q)
  const spy = vi.spyOn(q, 'toArray').mockImplementation(async (signal) => {
    await pause(60)
    return read(signal)
  })
  const quiet = async (reads: number) => {
    await pause(160)
    expect(spy).toHaveBeenCalledTimes(reads)
  }
  const published = vi.fn()
  const paused = live(q).subscribe(published)
  await vi.waitFor(() => expect(published).toHaveBeenCalled(), { interval: 1 })
  db.refresh('tasks')
  paused.unsubscribe()
  await quiet(1)
  const reading = live(q).subscribe(() => {})
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2), { interval: 1 })
  db.refresh('tasks')
  reading.unsubscribe()
  await quiet(2)
  db.close()
})
test('mutations and explicit optimistic rollback', async () => {
  let mark = 0
  const m = mutation(async (x: number) => {
    if (x < 0) throw Error('no')
    return x
  })
  const stop = m.subscribe(() => {})
  expect(await m.mutate(3)).toBe(3)
  await expect(
    optimistic(
      () => {
        mark = 1
        return () => {
          mark = 0
        }
      },
      () => m.mutate(-1),
    ),
  ).rejects.toThrow('no')
  expect(mark).toBe(0)
  expect(m.getStatus().error).toBeDefined()
  stop()
})
