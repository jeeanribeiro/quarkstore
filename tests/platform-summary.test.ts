import { expect, test, vi } from 'vitest'
import { database, summarize, table } from '../packages/db/src/index'
import { live, queryKey } from '../packages/reactive/src/index'

type Order = {
  id: number
  status: 'open' | 'paid' | 'void'
  customer?: string
  total?: number
  rush: boolean
  day: Date
  tags: string[]
}
const orders = table<Order>()
  .primaryKey('id')
  .index('status')
  .index('day')
  .index('tags', { multi: true })
const make = (name: string = crypto.randomUUID()) =>
  database(name, {
    version: 1,
    tables: {
      orders,
      logs: table<{ id: number; text: string }>().primaryKey('id', { autoIncrement: true }),
    },
  })
const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n))
const order = (id: number, patch: Partial<Order> = {}): Order => ({
  id,
  status: (['open', 'paid', 'void'] as const)[id % 3],
  customer: 'c' + (id % 4),
  total: id / 10,
  rush: id % 2 === 0,
  day: day(id % 5),
  tags: [['a', 'b', 'a'], ['b'], []][id % 3],
  ...patch,
})
// The sum of these doubles without intermediate rounding. Scaling by a power of two is exact.
const exact = (values: number[]) =>
  Number(values.reduce((sum, x) => sum + BigInt(x * 2 ** 100), 0n)) / 2 ** 100

test('one read returns counts, exact sums, averages and extremes, also for no rows', async () => {
  const db = make()
  try {
    const paid = summarize(db.orders.where({ status: 'paid' }), {
      orders: 'count',
      revenue: { sum: 'total' },
      ticket: { average: 'total' },
      first: { min: 'day' },
      last: { max: 'day' },
      doubled: { sum: (o) => (o.total ?? 0) * 2 },
      name: { max: (o) => o.customer?.toUpperCase() },
    })
    expect(await paid.read()).toEqual({
      orders: 0,
      revenue: 0,
      ticket: undefined,
      first: undefined,
      last: undefined,
      doubled: 0,
      name: undefined,
    })
    const rows = Array.from({ length: 200 }, (_, id) => order(id))
    await db.orders.bulkPut(rows)
    const selected = rows.filter((r) => r.status === 'paid'),
      totals = selected.map((r) => r.total!)
    expect(await paid.read()).toEqual({
      orders: selected.length,
      revenue: exact(totals),
      ticket: exact(totals) / selected.length,
      first: day(0),
      last: day(4),
      doubled: exact(totals.map((x) => x * 2)),
      name: 'C3',
    })
    // Ten tenths are one, whatever the order. Adding them one by one gives 0.9999999999999999.
    await db.orders.clear()
    await db.orders.bulkPut(Array.from({ length: 10 }, (_, id) => order(id, { total: 0.1 })))
    expect(await summarize(db.orders, { sum: { sum: 'total' } }).read()).toEqual({ sum: 1 })
    // Values without a number or a key do not take part. The row still counts.
    await db.orders.clear()
    await db.orders.bulkPut([
      order(1, { total: undefined, customer: undefined }),
      order(2, { total: NaN }),
      order(3, { total: Infinity }),
      order(4, { total: -2 }),
      order(5, { total: 0 }),
    ])
    expect(
      await summarize(db.orders, {
        rows: 'count',
        sum: { sum: 'total' },
        average: { average: 'total' },
        min: { min: 'total' },
        customer: { min: 'customer' },
      }).read(),
    ).toEqual({ rows: 5, sum: -2, average: -1, min: -2, customer: 'c0' })
  } finally {
    db.close()
  }
})

test('groups come from fields, functions and array elements and sort like an index', async () => {
  const db = make()
  try {
    const rows = [
      order(1, { customer: 'b' }),
      order(2, { customer: 'a' }),
      order(3, { customer: 'b' }),
      order(4, { customer: undefined }),
      order(5, { customer: 'a' }),
    ]
    await db.orders.bulkPut(rows)
    expect(
      await summarize(db.orders, { n: 'count', sum: { sum: 'total' } }, { by: 'customer' }).read(),
    ).toEqual([
      { customer: 'a', n: 2, sum: 0.7 },
      { customer: 'b', n: 2, sum: 0.4 },
      { customer: undefined, n: 1, sum: 0.4 },
    ])
    expect(await summarize(db.orders, { n: 'count' }, { by: ['rush', 'customer'] }).read()).toEqual([
      { rush: false, customer: 'a', n: 1 },
      { rush: false, customer: 'b', n: 2 },
      { rush: true, customer: 'a', n: 1 },
      { rush: true, customer: undefined, n: 1 },
    ])
    // The array of row 1 repeats one element. The row counts once for it.
    await db.orders.update(1, { tags: ['b', 'a', 'b'] })
    expect(await summarize(db.orders, { n: 'count' }, { by: 'tags' }).read()).toEqual([
      { tags: 'a', n: 2 },
      { tags: 'b', n: 3 },
    ])
    expect(
      await summarize(
        db.orders,
        { n: 'count' },
        { by: { month: (o) => o.day.toISOString().slice(0, 7), status: 'status' } },
      ).read(),
    ).toEqual([
      { month: '2026-01', status: 'open', n: 1 },
      { month: '2026-01', status: 'paid', n: 2 },
      { month: '2026-01', status: 'void', n: 2 },
    ])
    // Dates, numbers and strings with the same text stay apart, and other values follow the keys.
    const keys = [undefined, 1, '1', day(1), day(1), true]
    expect(
      await summarize(db.orders, { n: 'count' }, { by: { key: (o) => keys[o.id] } }).read(),
    ).toEqual([
      { key: 1, n: 1 },
      { key: day(1), n: 2 },
      { key: '1', n: 1 },
      { key: true, n: 1 },
    ])
    expect(
      await summarize(db.orders.where({ status: 'open' }), { n: 'count' }, { by: 'id' }).read(),
    ).toEqual([{ id: 3, n: 1 }])
    expect(
      await summarize(db.orders.between('id', 90, 99), { n: 'count' }, { by: 'id' }).read(),
    ).toEqual([])
  } finally {
    db.close()
  }
})

test('a count alone reads no rows, and every query option applies', async () => {
  const db = make()
  await db.orders.bulkPut(Array.from({ length: 90 }, (_, id) => order(id)))
  const reads = [
    vi.spyOn(IDBIndex.prototype, 'getAll'),
    vi.spyOn(IDBObjectStore.prototype, 'getAll'),
    vi.spyOn(IDBIndex.prototype, 'openCursor'),
    vi.spyOn(IDBObjectStore.prototype, 'openCursor'),
  ]
  try {
    const open = db.orders.where({ status: 'open' })
    expect(summarize(open, { n: 'count' }).explain()).toEqual(open.explain())
    expect(await summarize(open, { n: 'count' }).read()).toEqual({ n: 30 })
    expect(await summarize(open.limit(7), { n: 'count' }).read()).toEqual({ n: 7 })
    for (const spy of reads) expect(spy).not.toHaveBeenCalled()
    expect(
      await summarize(
        open.filter((o) => o.rush),
        { n: 'count' },
      ).read(),
    ).toEqual({ n: 15 })
    expect(
      await summarize(db.orders.orderBy('id', 'desc').limit(3), { sum: { sum: 'id' } }).read(),
    ).toEqual({ sum: 89 + 88 + 87 })
    expect(
      await summarize(db.orders.anyOf('status', ['open', 'void']), { sum: { sum: 'id' } }).read(),
    ).toEqual({
      sum: Array.from({ length: 90 }, (_, i) => i).reduce((s, i) => s + (i % 3 === 1 ? 0 : i), 0),
    })
    expect(await summarize(db.orders.scan().where({ customer: 'c1' }), { n: 'count' }).read()).toEqual({
      n: 23,
    })
  } finally {
    vi.restoreAllMocks()
    db.close()
  }
})

test('a transaction summarizes its own writes, and errors reach the caller', async () => {
  const db = make()
  try {
    await db.orders.bulkPut([order(1), order(2)])
    const inside = await db.transaction(['orders'], async (tx) => {
      tx.orders.put(order(3, { total: 5 }))
      const { sum } = await summarize(tx.orders, { sum: { sum: 'total' } }).read()
      return sum
    })
    expect(inside).toBe(5.3)
    const groups = await db.transaction(
      ['orders', 'logs'],
      async (tx) => ({
        status: await summarize(
          tx.orders.where({ status: 'paid' }),
          { n: 'count' },
          { by: 'status' },
        ).read(),
        logs: await summarize(tx.logs, { n: 'count' }).read(),
      }),
      { mode: 'readonly' },
    )
    expect(groups).toEqual({ status: [{ status: 'paid', n: 1 }], logs: { n: 0 } })
    const fails = (measure: any, by?: any) => summarize(db.orders, { x: measure }, { by }).read()
    await expect(
      fails({
        sum: () => {
          throw Error('bad row')
        },
      }),
    ).rejects.toThrow('bad row')
    await expect(fails({ sum: async () => 1 })).rejects.toThrow('synchronous')
    await expect(fails({ max: async () => 1 })).rejects.toThrow('synchronous')
    await expect(fails('count', { k: async () => 1 })).rejects.toThrow('synchronous')
    expect(() => summarize(db.orders, { x: { avg: 'total' } as any })).toThrow(
      'Unknown measure avg. Use count, sum, average, min or max',
    )
    expect(() => summarize(db.orders, { status: 'count' }, { by: 'status' })).toThrow(
      'status names both a group and a measure',
    )
    await expect(
      summarize(db.orders, { n: 'count' }, { by: 'status' }).read(AbortSignal.abort(Error('left'))),
    ).rejects.toThrow('left')
    await expect(
      summarize((db.orders as any).where({ total: 1 }), { n: 'count' }).read(),
    ).rejects.toThrow('Call scan() or add index total')
  } finally {
    db.close()
  }
})

test('functions get the values that live results tell them apart by', async () => {
  const db = make()
  await db.orders.bulkPut([1, 4, 5].map((id) => order(id, { total: id, customer: 'c' + (id % 2) })))
  const billed = (rate: number, digits = 1) =>
    summarize(
      db.orders,
      { total: { sum: (o, rate) => (o.total ?? 0) * rate }, last: { max: (o, rate) => o.id * rate } },
      { by: { group: (o, _, digits) => o.customer?.slice(0, digits) }, values: [rate, digits] },
    )
  const all = (rate: number) =>
    summarize(db.orders, { total: { sum: (o, rate) => o.total! * rate } }, { values: [rate] })
  const results = [live(all(1)), live(all(3))],
    subs = results.map((result) => result.subscribe(() => {}))
  try {
    expect(await billed(2).read()).toEqual([{ group: 'c', total: 20, last: 10 }])
    expect(await billed(3, 2).read()).toEqual([
      { group: 'c0', total: 12, last: 12 },
      { group: 'c1', total: 18, last: 15 },
    ])
    expect(await billed(2).where({ status: 'paid' }).read()).toEqual([
      { group: 'c', total: 10, last: 8 },
    ])
    expect(queryKey(billed(2))).toBe(queryKey(billed(2)))
    expect(queryKey(billed(2))).not.toBe(queryKey(billed(3)))
    await vi.waitFor(() =>
      expect(results.map((r) => r.getSnapshot().data)).toEqual([{ total: 10 }, { total: 30 }]),
    )
    await db.orders.update(5, { total: 6 })
    expect(results.map((r) => r.getSnapshot().data)).toEqual([{ total: 11 }, { total: 33 }])
  } finally {
    for (const sub of subs) sub.unsubscribe()
    db.close()
  }
})

test('groups can be any value, and a sum beyond the largest number is infinite', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<{ id: number; kind?: unknown; size?: number }>().primaryKey('id') },
  })
  const kinds = summarize(db.items, { n: 'count' }, { by: 'kind' }),
    size = summarize(db.items, { size: { sum: 'size' } }),
    results = [live<unknown>(kinds), live<unknown>(size)]
  const kind = (n: number) => ({ code: BigInt(n), at: new Date(n) })
  try {
    await db.items.bulkPut([3, 1, 2, 1].map((n, id) => ({ id, kind: kind(n), size: 1e308 })))
    const subs = results.map((result) => result.subscribe(() => {}))
    await vi.waitFor(() => expect(results.every((r) => !r.getSnapshot().loading)).toBe(true))
    const groups = [1, 2, 3].map((n) => ({ kind: kind(n), n: n === 1 ? 2 : 1 }))
    expect(await kinds.read()).toEqual(groups)
    expect(results[1].getSnapshot().data).toEqual({ size: Infinity })
    // A new group takes the place that a fresh read gives it.
    await db.items.put({ id: 9, kind: kind(0) })
    expect(results[0].getSnapshot().data).toEqual([{ kind: kind(0), n: 1 }, ...groups])
    expect(results[0].getSnapshot().data).toEqual(await kinds.read())
    // Equal elements of an array are one group.
    await db.items.put({ id: 9, kind: [{ a: 1 }, { a: 1 }, { a: 2 }] })
    expect((await kinds.read()).slice(0, 2)).toEqual([
      { kind: { a: 1 }, n: 1 },
      { kind: { a: 2 }, n: 1 },
    ])
    // Only a new read finds the sum again once it fits.
    await db.items.bulkDelete([1, 2, 3])
    await vi.waitFor(() => expect(results[1].getSnapshot().data).toEqual({ size: 1e308 }))
    for (const sub of subs) sub.unsubscribe()
  } finally {
    db.close()
  }
})

test('sums stay exact beyond the safe integers and lookalike values are separate groups', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<{ id: number; kind?: unknown; size?: number }>().primaryKey('id') },
  })
  const kinds = summarize(db.items, { n: 'count' }, { by: 'kind' }),
    size = summarize(db.items, { sum: { sum: 'size' }, average: { average: 'size' } }),
    results = [live<unknown>(kinds), live<unknown>(size)],
    max = Number.MAX_SAFE_INTEGER
  try {
    const sizes = [max, 2, 0.5, -max, max, -1, 0.25, -max, 3]
    // Every second value has a text that could be mistaken for the one before it.
    const values = ['open', '"open', new Date(0), 'D0', 1, 'number1', true, 'booleantrue', { then: 1 }]
    await db.items.bulkPut(sizes.map((size, id) => ({ id, size, kind: values[id] })))
    const subs = results.map((result) => result.subscribe(() => {}))
    await vi.waitFor(() => expect(results.every((r) => !r.getSnapshot().loading)).toBe(true))
    expect(results[1].getSnapshot().data).toEqual({ sum: 4.75, average: 4.75 / 9 })
    // Numbers, dates and texts sort like keys. The others follow.
    const keys = [1, new Date(0), '"open', 'D0', 'booleantrue', 'number1', 'open']
    expect(results[0].getSnapshot().data).toEqual(
      [...keys, { then: 1 }, true].map((kind) => ({ kind, n: 1 })),
    )
    for (const id of sizes.keys()) {
      await db.items.delete(id)
      const rest = sizes.slice(id + 1)
      const sum = exact(rest)
      expect(results[1].getSnapshot().data).toEqual({
        sum,
        average: rest.length ? sum / rest.length : undefined,
      })
      expect(results.map((r) => r.getSnapshot().data)).toEqual([await kinds.read(), await size.read()])
    }
    // Both zeros are one group and so are all rows without a value.
    await db.items.bulkPut(
      [0, -0, undefined, undefined, null, NaN, NaN].map((kind, id) => ({ id, kind })),
    )
    expect(await kinds.read()).toEqual([
      { kind: 0, n: 2 },
      { kind: NaN, n: 2 },
      { kind: null, n: 1 },
      { kind: undefined, n: 2 },
    ])
    expect(results[0].getSnapshot().data).toEqual(await kinds.read())
    for (const sub of subs) sub.unsubscribe()
  } finally {
    db.close()
  }
})

test('a live summary of an empty range is a result and not an error', async () => {
  const db = make()
  await db.orders.bulkPut([order(1), order(2)])
  const none = db.orders.anyOf('status', []),
    results = [
      live<unknown>(summarize(none, { n: 'count' })),
      live<unknown>(summarize(none, { sum: { sum: 'total' } })),
      live<unknown>(
        summarize(db.orders.between('day', day(2), day(1)), { n: 'count' }, { by: 'tags' }),
      ),
    ],
    failed = vi.fn(),
    subs = results.map((result) => result.subscribe({ next: () => {}, error: failed }))
  try {
    await vi.waitFor(() =>
      expect(results.map((r) => r.getSnapshot().data)).toEqual([{ n: 0 }, { sum: 0 }, []]),
    )
    await db.orders.put(order(3))
    expect(results[0].getSnapshot()).toEqual({ data: { n: 0 }, loading: false })
    expect(failed).not.toHaveBeenCalled()
  } finally {
    for (const sub of subs) sub.unsubscribe()
    db.close()
  }
})

test('nothing reads a closed database for a summary that nobody follows any more', async () => {
  for (let turns = 0; turns < 10; turns++) {
    const db = make()
    await db.orders.bulkPut([order(1), order(2)])
    const sub = live(summarize(db.orders, { n: 'count' })).subscribe(() => {})
    void db.orders.put(order(3))
    // The commit arrives while the first read is under way.
    for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve))
    sub.unsubscribe()
    db.close()
    const open = vi.spyOn(indexedDB, 'open')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  }
})

const track = (db: ReturnType<typeof make>) => {
  const events = { patch: 0, invalidate: 0 }
  db.diagnostics.add(({ type }) => {
    if (type in events) events[type as keyof typeof events]++
  })
  return events
}

test('live totals follow writes without reading the table again', async () => {
  const db = make()
  await db.orders.bulkPut(Array.from({ length: 60 }, (_, id) => order(id)))
  const totals = summarize(db.orders.where({ status: 'paid' }), {
      n: 'count',
      sum: { sum: 'total' },
      last: { max: 'day' },
    }),
    result = live(totals),
    groups = live(summarize(db.orders, { n: 'count' }, { by: 'customer' }))
  expect(result.getSnapshot()).toEqual({ data: undefined, loading: true })
  const published = vi.fn(),
    sub = result.subscribe(published),
    off = groups.subscribe(() => {})
  const events = track(db)
  try {
    await vi.waitFor(() => expect(groups.getSnapshot().data).toHaveLength(4))
    await vi.waitFor(() => expect(result.getSnapshot().data?.n).toBe(20))
    const before = groups.getSnapshot().data!
    published.mockClear()
    // Each kind of write that knows its row changes the totals by the difference.
    await db.orders.put(order(1, { total: 100 }))
    expect(result.getSnapshot().data).toEqual(await totals.read())
    await db.orders.update(4, { status: 'open' })
    await db.orders.delete(7)
    await db.orders.add(order(61))
    await db.orders.bulkPut([order(64), order(67), order(1)])
    await db.orders.bulkDelete([64, 1000])
    await db.orders.where({ status: 'paid' }).limit(3).updateAll({ total: 7 })
    await db.transaction(['orders'], (tx) => {
      tx.orders.put(order(70))
      tx.orders.update(70, { total: 3 })
      tx.orders.delete(67)
    })
    expect(result.getSnapshot().data).toEqual(await totals.read())
    expect(events.invalidate).toBe(0)
    // A title or another table leaves the same object in place and wakes nobody.
    const current = result.getSnapshot(),
      calls = published.mock.calls.length
    await db.logs.add({ text: 'x' } as any)
    await db.orders.update(10, { tags: ['new'] })
    expect(result.getSnapshot()).toBe(current)
    expect(published).toHaveBeenCalledTimes(calls)
    // Only the groups that changed get a new object.
    await db.orders.add(order(80))
    const after = groups.getSnapshot().data!
    expect(after.find((g) => g.customer === 'c0')).not.toBe(before.find((g) => g.customer === 'c0'))
    const c1 = after.find((g) => g.customer === 'c1')!
    await db.orders.add(order(84))
    expect(groups.getSnapshot().data!.find((g) => g.customer === 'c1')).toBe(c1)
    // A new group appears in order and leaves with its last row.
    await db.orders.put(order(90, { customer: 'c11' }))
    expect(groups.getSnapshot().data!.map((g) => g.customer)).toEqual(['c0', 'c1', 'c11', 'c2', 'c3'])
    await db.orders.delete(90)
    expect(groups.getSnapshot().data!.map((g) => g.customer)).toEqual(['c0', 'c1', 'c2', 'c3'])
    expect(events.invalidate).toBe(0)
    // What a commit does not say has to be read: a cleared table, a large batch, another tab.
    await db.orders.clear()
    await vi.waitFor(() => expect(result.getSnapshot().data).toEqual({ n: 0, sum: 0, last: undefined }))
    await db.orders.bulkPut(Array.from({ length: 90 }, (_, id) => order(id)))
    await vi.waitFor(() => expect(result.getSnapshot().data?.n).toBe(30))
    expect(events.invalidate).toBeGreaterThan(0)
  } finally {
    sub.unsubscribe()
    off.unsubscribe()
    db.close()
  }
})

test('an extreme is read again only when its last row leaves', async () => {
  const db = make()
  await db.orders.bulkPut([1, 4, 7, 10].map((id) => order(id, { total: id })))
  const result = live(summarize(db.orders, { max: { max: 'total' }, min: { min: 'total' } }))
  const sub = result.subscribe(() => {}),
    events = track(db)
  try {
    await vi.waitFor(() => expect(result.getSnapshot().data).toEqual({ max: 10, min: 1 }))
    await db.orders.update(10, { customer: 'same total' })
    await db.orders.put(order(11, { total: 10 }))
    await db.orders.delete(10)
    await db.orders.update(11, { total: 12 })
    expect(result.getSnapshot().data).toEqual({ max: 12, min: 1 })
    expect(events.invalidate).toBe(0)
    await db.orders.delete(11)
    await vi.waitFor(() => expect(result.getSnapshot().data).toEqual({ max: 7, min: 1 }))
    expect(events.invalidate).toBe(1)
    // An empty table needs no read to know that nothing is left.
    await db.orders.bulkDelete([1, 4, 7])
    expect(result.getSnapshot().data).toEqual({ max: undefined, min: undefined })
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('commits during the first read count exactly once', async () => {
  const db = make(),
    peer = make(db.name)
  await db.orders.bulkPut(Array.from({ length: 400 }, (_, id) => order(id)))
  const totals = summarize(db.orders, { n: 'count', sum: { sum: 'total' } }),
    result = live(totals)
  const sub = result.subscribe(() => {})
  try {
    // Some of these commit before the snapshot, some while it is read and some after it.
    for (let i = 0; i < 40; i++) {
      void (i % 2 ? db : peer).orders.put(order(1000 + i))
      if (i % 5 === 0) await new Promise((resolve) => setTimeout(resolve))
    }
    await db.orders.put(order(2000))
    await vi.waitFor(() => expect(result.getSnapshot().data?.n).toBe(441))
    expect(result.getSnapshot().data).toEqual(await totals.read())
  } finally {
    sub.unsubscribe()
    db.close()
    peer.close()
  }
})

test.each([1, 2, 3])('random edits keep live totals equal to a fresh read, seed %i', async (seed) => {
  let state = seed * 7919
  const random = (n: number) => {
    state = (state * 48271) % 2147483647
    return state % n
  }
  const db = make(),
    peer = make(db.name)
  await db.orders.bulkPut(Array.from({ length: 150 }, (_, id) => order(id)))
  const all = [
    summarize(db.orders, { n: 'count', sum: { sum: 'total' }, average: { average: 'total' } }),
    summarize(db.orders.where({ status: 'paid' }), { max: { max: 'total' }, min: { min: 'day' } }),
    summarize(
      db.orders.filter((o) => o.rush),
      { n: 'count' },
      { by: ['status', 'customer'] },
    ),
    summarize(db.orders, { sum: { sum: 'total' }, max: { max: 'id' } }, { by: 'tags' }),
    summarize(
      db.orders,
      { n: 'count', sum: { sum: 'total' }, last: { max: 'day' } },
      { by: 'customer' },
    ),
    summarize(db.orders.orderBy('id', 'desc').limit(9), { sum: { sum: 'id' } }),
    summarize(db.orders.anyOf('status', ['open', 'void']).between('id', 20, 90), { n: 'count' }),
  ]
  const results = all.map((summary) => live<unknown>(summary)),
    subs = results.map((result) => result.subscribe(() => {}))
  const change = (): Omit<Partial<Order>, 'id'> => ({
    status: (['open', 'paid', 'void'] as const)[random(3)],
    customer: random(6) ? 'c' + random(5) : undefined,
    total: random(8) ? (random(2000) - 1000) / 100 : undefined,
    rush: !random(2),
    day: day(random(6)),
    tags: ['a', 'b', 'c', 'd'].filter(() => random(2)),
  })
  try {
    for (let i = 0; i < 120; i++) {
      const target = random(4) ? db : peer,
        id = random(160)
      const steps = [
        () => target.orders.put(order(id, change())),
        () => target.orders.update(id, change()),
        () => target.orders.update(id, (o) => ({ ...o, ...change() })),
        () => target.orders.delete(id),
        () =>
          target.orders.bulkPut(Array.from({ length: random(5) }, () => order(random(160), change()))),
        () => target.orders.bulkDelete([id, id + 1]),
        () => target.orders.between('id', id, id + 6).updateAll(change()),
        () => target.orders.between('id', id, id + 3).deleteAll(),
        () =>
          target.transaction(['orders', 'logs'], (tx) => {
            tx.logs.add({ text: 'x' } as any)
            tx.orders.put(order(id, change()))
            tx.orders.put(order(id, change()))
            tx.orders.delete(id + 1)
          }),
        () =>
          random(8)
            ? target.logs.clear()
            : target.orders.bulkPut(Array.from({ length: 70 }, (_, k) => order(k, change()))),
      ]
      const work = steps[random(steps.length)]()
      if (random(3)) await work
      if (i % 10) continue
      await work
      await vi.waitFor(async () => {
        for (const [k, summary] of all.entries())
          expect(results[k].getSnapshot(), 'summary ' + k + ' after step ' + i).toEqual({
            data: await summary.read(),
            loading: false,
          })
      })
    }
    // The totals also match a plain calculation over the stored rows.
    const rows = await db.orders.toArray(),
      totals = rows.flatMap((r) => (r.total === undefined ? [] : [r.total]))
    expect(results[0].getSnapshot().data).toEqual({
      n: rows.length,
      sum: exact(totals),
      average: totals.length ? exact(totals) / totals.length : undefined,
    })
  } finally {
    for (const sub of subs) sub.unsubscribe()
    db.close()
    peer.close()
  }
})

if (false) {
  const db = make()
  const read = async () => {
    const one = await summarize(db.orders, {
      n: 'count',
      sum: { sum: 'total' },
      average: { average: (o) => o.total },
      last: { max: 'day' },
      name: { min: (o) => o.customer },
    }).read()
    const n: number = one.n + one.sum
    const last: Date | undefined = one.last
    const name: string | undefined = one.name
    // @ts-expect-error there may be no rows to average
    const average: number = one.average
    const [group] = await summarize(db.orders, { n: 'count' }, { by: 'status' }).read()
    const status: 'open' | 'paid' | 'void' = group.status
    const [tag] = await summarize(
      db.orders,
      { n: 'count' },
      { by: { tag: 'tags', rush: 'rush' } },
    ).read()
    const element: string = tag.tag,
      rush: boolean = tag.rush
    const [pair] = await summarize(db.orders, { n: 'count' }, { by: ['rush', 'customer'] }).read()
    const customer: string | undefined = pair.customer
    return [n, last, name, average, status, element, rush, customer]
  }
  void read
  const daily = summarize(
    db.orders,
    { total: { sum: (o, rate) => o.total! * rate }, last: { max: (o, _, zone) => zone + o.id } },
    { by: { day: (o, _, zone) => o.day.toLocaleString('en', { timeZone: zone }) }, values: [2, 'UTC'] },
  )
  const rows: Promise<{ day: string; total: number; last: string | undefined }[]> = daily.read()
  void rows
  // @ts-expect-error a function gets no more than the values in the options
  summarize(db.orders, { x: { sum: (o, rate: number) => o.total! * rate } })
  // @ts-expect-error the value is text
  summarize(db.orders, { x: { sum: (o, rate) => o.total! * rate } }, { values: ['2'] })
  // @ts-expect-error a customer is not a number
  summarize(db.orders, { x: { sum: 'customer' } })
  // @ts-expect-error unknown field
  summarize(db.orders, { x: { sum: 'totl' } })
  // @ts-expect-error unknown measure
  summarize(db.orders, { x: 'median' })
  // @ts-expect-error unknown group
  summarize(db.orders, { x: 'count' }, { by: 'state' })
  const data: { n: number } | undefined = live(summarize(db.orders, { n: 'count' })).getSnapshot().data
  void data
}
