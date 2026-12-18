import { expect, test, vi } from 'vitest'
import { database, table, type Cursor, type Page } from '../packages/db/src/index'
import { live, queryKey } from '../packages/reactive/src/index'

type Row = { id: number; room: string; status: string; score?: number | null }
const base = table<Row>().primaryKey('id')
const items = base.index('room').index(['room', 'status']).index(['room', 'score']).index('score')
const make = () => database(crypto.randomUUID(), { version: 1, tables: { items } })
const withoutScoreOrder = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: { items: base.index('room').index(['status', 'score']) },
  })
const row = (id: number): Row => ({ id, room: 'a', status: 'open', score: id % 4 })
const rows = Array.from({ length: 12 }, (_, i) => row(i))

async function pages(query: { page(cursor?: Cursor): Promise<Page<Row>> }) {
  const result: Row[] = []
  let cursor
  do {
    const page = await query.page(cursor)
    result.push(...page.rows)
    cursor = page.cursor
    expect(new Set(result.map((r) => r.id)).size).toBe(result.length)
  } while (cursor)
  return result
}

test('the best range drives the index and every residual range applies before limits', async () => {
  const db = make()
  try {
    await db.items.bulkPut([...rows, { ...row(12), room: 'b' }])
    const open = db.items.where({ room: 'a' }).between('score', 1, 3, { openLow: true })
    const q = open
      .between('id', 2, 10)
      .between('score', 0, 3, { openHigh: true })
      .orderBy('score', 'desc')
    expect(q.explain()).toMatchObject({
      index: 'room+score',
      interval: { field: 'score', low: 1 },
      remaining: ['id', 'score'],
    })
    const expected = [10, 6, 2].map(row)
    expect(await q.toArray()).toEqual(expected)
    expect(await q.first()).toEqual(row(10))
    expect(await q.count()).toBe(3)
    expect(await q.limit(2).count()).toBe(2)
    expect(await pages(q.limit(2))).toEqual(expected)
    expect(rows.filter((r) => q.matches(r))).toEqual([...expected].reverse())
    expect(await open.count()).toBe(6)
    expect(open.between('id', 1, 4).explain()).toMatchObject({
      index: 'room+score',
      remaining: ['id'],
    })
    const reversed = db.items.between('id', 3, 9).between('score', 2).where({ room: 'a' })
    expect(reversed.explain()).toMatchObject({ index: 'room+score', remaining: ['id'] })
    expect(await reversed.toArray()).toEqual([6, 3, 7].map(row))
  } finally {
    db.close()
  }
})

test('empty ranges return no results and invalid bounds still reject, even on residuals', async () => {
  const db = make()
  try {
    await db.items.bulkPut(rows)
    for (const q of [
      db.items.between('id', 7, 2),
      db.items.between('score', 1, 1, { openLow: true }),
      db.items.where({ room: 'a' }).between('score', 2, 2, { openHigh: true }),
      db.items.between('id', 0, 3).between('id', 4, 10),
      db.items.between('id', 0, 3).between('id', 3, undefined, { openLow: true }),
    ]) {
      expect(await q.toArray()).toEqual([])
      expect(await q.page()).toEqual({ rows: [], cursor: undefined })
      expect(await q.first()).toBeUndefined()
      expect(await q.count()).toBe(0)
      expect(rows.some((r) => q.matches(r))).toBe(false)
    }
    expect(await db.items.between('id', 1, 3).between('id', 3, 5).toArray()).toEqual([row(3)])
    for (const q of [
      db.items.between('score', null),
      db.items.between('score', undefined, null).between('id', 1, 2),
      db.items.between('id', 9, 5).between('score', NaN),
    ])
      await expect(q.count()).rejects.toMatchObject({ name: 'DataError' })
  } finally {
    db.close()
  }
})

test('empty intervals still require a usable plan and indexed pagination', async () => {
  const db = withoutScoreOrder()
  try {
    const q = db.items.between('score', 2, 1)
    await expect(q.toArray()).rejects.toThrow('Call scan() or add index score')
    await expect(q.count()).rejects.toThrow('Call scan() or add index score')
    expect(await q.scan().toArray()).toEqual([])
    await expect(q.orderBy('score').scan().page()).rejects.toThrow('indexed ordering')
    await expect(db.items.between('score', null).first()).rejects.toThrow('items.score: invalid null')
  } finally {
    db.close()
  }
})

test('range planning and query identity use one interval list during server rendering', () => {
  vi.stubGlobal('indexedDB', undefined)
  vi.stubGlobal('IDBKeyRange', undefined)
  try {
    const db = make()
    const q = (min: number) => db.items.between('id', min).between('score', 0, 1)
    expect(q(1).settings).toEqual({
      ranges: [
        { field: 'id', low: 1 },
        { field: 'score', low: 0, high: 1 },
      ],
    })
    expect(q(1).explain().remaining).toEqual(['score'])
    expect(queryKey(q(1))).not.toBe(queryKey(q(2)))
  } finally {
    vi.unstubAllGlobals()
  }
})

test('live queries with different earlier ranges keep separate results after changes', async () => {
  const db = make()
  await db.items.bulkPut(rows)
  const q = (min: number) => db.items.between('id', min, 10).between('score', 2, 3)
  const a = live(q(2)),
    b = live(q(6))
  const off = a.listen(() => {}),
    stop = b.listen(() => {})
  try {
    await vi.waitFor(() => {
      expect(a.getSnapshot().data).toEqual([2, 3, 6, 7, 10].map(row))
      expect(b.getSnapshot().data).toEqual([6, 7, 10].map(row))
    })
    await db.items.update(3, (r) => ({ ...r, score: 0 }))
    await db.items.put({ ...row(5), score: 2 })
    expect(a.getSnapshot().data).toEqual(await q(2).toArray())
    expect(b.getSnapshot().data).toEqual(await q(6).toArray())
  } finally {
    off()
    stop()
    db.close()
  }
})

test('scan uses indexed ordering and pages unless another index matches more equalities', async () => {
  const db = make()
  try {
    const missing = { ...row(12), score: null }
    await db.items.bulkPut([...rows, missing, { ...row(13), status: 'done' }])
    for (const [q, index] of [
      [db.items.orderBy('score'), 'score'],
      [db.items.where({ room: 'a' }).orderBy('score', 'desc'), 'room+score'],
      [db.items.where({ status: 'open' }).orderBy('score'), 'score'],
    ] as const) {
      const indexed = q.explain()
      expect(indexed).toMatchObject({ strategy: 'index', index, sort: false, requires: ['score'] })
      expect(q.scan().explain()).toEqual(indexed)
      expect(q.scan().matches(missing)).toBe(false)
      const expected = await q.toArray()
      expect(await q.scan().limit(2).toArray()).toEqual(expected.slice(0, 2))
      expect(await pages(q.scan().limit(2))).toEqual(expected)
    }
    const filtered = db.items.where({ room: 'a', status: 'open' }).orderBy('score')
    expect(filtered.explain()).toMatchObject({ index: 'room+score', sort: false })
    expect(filtered.scan().explain()).toMatchObject({ index: 'room+status', sort: true })
    expect(await filtered.scan().toArray()).toEqual([...(await filtered.toArray()), missing])
    await expect(filtered.scan().page()).rejects.toThrow('indexed ordering')
  } finally {
    db.close()
  }
})

test('unbounded intervals require valid keys on indexes, residuals, scans and live patches', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: base.index('room').index('score'), other: base.index(['status', 'score']) },
  })
  const input = [
    row(0),
    row(1),
    { ...row(2), score: null },
    { ...row(3), score: NaN },
    { id: 4, room: 'a', status: 'open' },
  ]
  await db.items.bulkPut(input)
  await db.other.bulkPut(input)
  const indexed = db.items.between('score', undefined, undefined)
  const residual = indexed.where({ room: 'a' })
  const scan = db.other.between('score').scan()
  const result = live(residual)
  const stop = result.listen(() => {})
  try {
    expect(residual.explain()).toMatchObject({ index: 'room', remaining: ['score'] })
    for (const q of [indexed, residual, scan]) {
      expect(await q.toArray()).toEqual(input.slice(0, 2))
      expect(await q.count()).toBe(2)
      expect(input.filter((r) => q.matches(r))).toEqual(input.slice(0, 2))
    }
    await vi.waitFor(() => expect(result.getSnapshot().data).toEqual(input.slice(0, 2)))
    await db.items.update(0, (r) => ({ ...r, score: undefined }))
    await db.items.put(row(2))
    await db.items.add({ ...row(5), score: null })
    expect(result.getSnapshot().data).toEqual([row(1), row(2)])
    expect(await residual.toArray()).toEqual(result.getSnapshot().data)
  } finally {
    stop()
    db.close()
  }
})

test.each(['asc', 'desc'] as const)(
  'sorted scans put invalid keys last in %s order, including live windows',
  async (direction) => {
    const db = withoutScoreOrder()
    const input: Row[] = rows.map((r) => ({ ...r, score: [null, undefined, NaN, 2, 1, 2][r.id % 6] }))
    delete input[1].score
    const sorted = db.items.orderBy('score', direction).scan()
    expect(sorted.explain().sort).toBe(true)
    const q = sorted.limit(8)
    const ids =
      direction === 'asc'
        ? [4, 10, 3, 5, 9, 11, 0, 1, 2, 6, 7, 8]
        : [11, 9, 5, 3, 10, 4, 8, 7, 6, 2, 1, 0]
    const expected = ids.map((id) => input[id])
    await db.items.bulkPut(input)
    const result = live(q)
    const stop = result.listen(() => {})
    const check = async () => {
      const fresh = await q.toArray()
      await vi.waitFor(() => expect(result.getSnapshot().data).toEqual(fresh))
    }
    try {
      expect(await sorted.toArray()).toEqual(expected)
      expect(await sorted.limit(2).toArray()).toEqual(expected.slice(0, 2))
      expect(await q.toArray()).toEqual(expected.slice(0, 8))
      expect(await db.items.where({ room: 'a' }).orderBy('score', direction).scan().toArray()).toEqual(
        expected,
      )
      await check()
      await db.items.add({ ...row(12), score: null })
      await check()
      await db.items.update(0, (r) => ({ ...r, score: 3 }))
      await check()
      await db.items.update(5, (r) => ({ ...r, score: undefined }))
      await check()
      await db.items.delete(4)
      await check()
    } finally {
      stop()
      db.close()
    }
  },
)

test('a scan without an ordering index sorts dates and keeps invalid dates and missing values', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      items: table<{ id: number; group: string; date?: Date }>()
        .primaryKey('id')
        .index(['group', 'date']),
    },
  })
  try {
    await db.items.bulkPut([
      { id: 1, group: 'a' },
      { id: 2, group: 'a', date: new Date(2) },
      { id: 3, group: 'a', date: new Date(NaN) },
      { id: 4, group: 'a', date: new Date(4) },
    ])
    const q = db.items.orderBy('date', 'desc').scan()
    expect((await q.toArray()).map((r) => r.id)).toEqual([4, 2, 3, 1])
  } finally {
    db.close()
  }
})

test('diagnostics report required fields once per instance, table and index', async () => {
  const schema = base.index(['room', 'status', 'score']).index(['status', 'room'])
  const config = { version: 1, tables: { items: schema, archive: schema } }
  const db = database(crypto.randomUUID(), config),
    peer = database(db.name, config)
  const seen: string[] = []
  const record = ({ type, detail }: { type: string; detail: string }) => {
    if (type === 'requires') seen.push(detail)
  }
  try {
    const q = db.items.where({ room: 'a' })
    await q.count()
    db.diagnostics.add(record)
    peer.diagnostics.add(record)
    await q.toArray()
    await q.limit(1).first()
    await db.items.where({ room: 'b' }).count()
    await db.archive.where({ room: 'b' }).count()
    await db.items.where({ status: 'open' }).count()
    await peer.items.where({ room: 'a' }).count()
    expect(seen).toEqual([
      'items room+status+score requires status,score',
      'archive room+status+score requires status,score',
      'items status+room requires room',
      'items room+status+score requires status,score',
    ])
  } finally {
    db.close()
    peer.close()
  }
})

test('descending exact index reads use equal bounds instead of only', async () => {
  const db = make()
  await db.items.bulkPut(rows)
  const only = vi.spyOn(IDBKeyRange, 'only'),
    bound = vi.spyOn(IDBKeyRange, 'bound')
  try {
    for (const filter of [{ room: 'a' }, { room: 'a', status: 'open' }]) {
      const q = db.items.where(filter).orderBy('room', 'desc')
      expect(await q.first()).toEqual(row(11))
      expect(await pages(q.limit(3))).toEqual([...rows].reverse())
    }
    expect(only).not.toHaveBeenCalledWith('a')
    expect(only).not.toHaveBeenCalledWith(['a', 'open'])
    expect(bound).toHaveBeenCalledWith('a', 'a')
    expect(bound).toHaveBeenCalledWith(['a', 'open'], ['a', 'open'])
  } finally {
    only.mockRestore()
    bound.mockRestore()
    db.close()
  }
})

test.each(['asc', 'desc'] as const)(
  'fixed index keys satisfy %s primary order, pages and live limits',
  async (direction) => {
    const db = make()
    const input = [...rows, { ...row(20), room: 'b' }, { ...row(21), status: 'done' }]
    await db.items.bulkPut(input)
    try {
      for (const filter of [{ room: 'a' }, { room: 'a', status: 'open' }]) {
        const q = db.items.where(filter).orderBy('id', direction)
        expect(q.explain()).toMatchObject({
          strategy: 'index',
          index: filter.status ? 'room+status' : 'room',
          sort: false,
          remaining: [],
          requires: [],
        })
        const expected = input.filter((r) => r.room === 'a' && (!filter.status || r.status === 'open'))
        if (direction === 'desc') expected.reverse()
        expect(await q.limit(3).toArray()).toEqual(expected.slice(0, 3))
        expect(await pages(q.limit(4))).toEqual(expected)
        const top = q.limit(3),
          result = live(top)
        const stop = result.listen(() => {})
        try {
          await vi.waitFor(() => expect(result.getSnapshot().data).toEqual(expected.slice(0, 3)))
          const id = direction === 'asc' ? -1 : 22
          await db.items.add(row(id))
          expect(result.getSnapshot().data).toEqual(await top.toArray())
          await db.items.delete(id)
          await vi.waitFor(() => expect(result.getSnapshot().data).toEqual(expected.slice(0, 3)))
        } finally {
          stop()
        }
      }
    } finally {
      db.close()
    }
  },
)

test.each(['asc', 'desc'] as const)(
  'fixed index keys seek and stop at the primary range in %s order',
  async (direction) => {
    const db = make()
    const input = Array.from({ length: 160 }, (_, id) => ({ ...row(id), room: id % 2 ? 'b' : 'a' }))
    await db.items.bulkPut(input)
    const seek = vi.spyOn(IDBCursor.prototype, 'continuePrimaryKey')
    const reads: string[] = []
    db.diagnostics.add(({ type, detail }) => {
      if (type === 'read') reads.push(detail)
    })
    const cost = (returned: number, max = returned + 2) => {
      const detail = reads.shift()
      expect(detail).toMatch(new RegExp('examined (\\d+) returned ' + returned + '$'))
      const examined = Number(detail!.match(/examined (\d+)/)![1])
      expect(examined).toBeGreaterThanOrEqual(returned)
      expect(examined).toBeLessThanOrEqual(max)
    }
    try {
      const desc = direction === 'desc'
      const expected = [100, 102, 104, 106, 108, 110].map(row)
      if (desc) expected.reverse()
      for (const compound of [false, true]) {
        const filter = db.items.where(compound ? { room: 'a', status: 'open' } : { room: 'a' })
        const ordered = compound
          ? filter.orderBy('id', direction)
          : desc
            ? filter.orderBy('room', 'desc')
            : filter
        const q = ordered.between('id', 100, 110)
        expect(await q.toArray()).toEqual(expected)
        cost(6)
        expect(seek).toHaveBeenCalledWith(compound ? ['a', 'open'] : 'a', desc ? 110 : 100)
        expect(await q.first()).toEqual(expected[0])
        cost(1)
        expect(await q.count()).toBe(6)
        cost(6)
        expect(await pages(q.limit(2))).toEqual(expected)
        for (let i = 0; i < 3; i++) cost(2, 5)
        const overlap = ordered
          .between('id', 20, 140)
          .between('id', 100, 110, { openLow: true, openHigh: true })
        expect(await overlap.toArray()).toEqual(expected.slice(1, -1))
        cost(4)
        expect(await ordered.between('id', 101, 109).toArray()).toEqual(expected.slice(1, -1))
        cost(4)
        const tail = desc ? ordered.between('id', undefined, 8) : ordered.between('id', 150)
        expect(await tail.toArray()).toEqual(
          (desc ? [8, 6, 4, 2, 0] : [150, 152, 154, 156, 158]).map(row),
        )
        cost(5)
      }
      const q = db.items.where({ room: 'a' }).between('id', 100, 110).orderBy('id', direction).limit(2)
      const first = await q.page()
      cost(2, 5)
      await db.items.delete(first.rows[1].id)
      expect((await q.page(first.cursor)).rows).toEqual(expected.slice(2, 4))
      cost(2, 5)
      expect(reads).toEqual([])
    } finally {
      seek.mockRestore()
      db.close()
    }
  },
)

test('a compound index with the primary key still bounds the read directly', () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: items.index(['room', 'id']) },
  })
  const q = db.items.where({ room: 'a' }).between('id', 3, 7).orderBy('id')
  expect(q.scan().explain()).toMatchObject({
    index: 'room+id',
    remaining: [],
    interval: { field: 'id' },
  })
})

test('complete ordered plans still win and residual read events count examined and returned rows', async () => {
  const db = make()
  const reads: string[] = []
  db.diagnostics.add(({ type, detail }) => {
    if (type === 'read') reads.push(detail)
  })
  try {
    await db.items.bulkPut(rows)
    const q = db.items.where({ room: 'a' })
    expect(q.orderBy('score').explain()).toMatchObject({
      index: 'room+score',
      sort: false,
      remaining: [],
    })
    expect(q.between('score', 1, 3).orderBy('score').explain()).toMatchObject({
      index: 'room+score',
      remaining: [],
      requires: [],
    })
    expect(db.items.between('id', 1, 3).orderBy('id').explain()).toMatchObject({
      strategy: 'primary',
      remaining: [],
    })
    const limited = q.between('id', 3, 7).orderBy('id').limit(2)
    expect(limited.explain()).toMatchObject({ index: 'room', remaining: ['id'] })
    expect(await limited.toArray()).toEqual([row(3), row(4)])
    expect(await limited.page()).toMatchObject({ rows: [row(3), row(4)] })
    expect(await db.items.orderBy('status').scan().limit(2).toArray()).toEqual([row(0), row(1)])
    expect(reads).toEqual([
      'items examined 2 returned 2',
      'items examined 3 returned 2',
      'items examined 12 returned 2',
    ])
  } finally {
    db.close()
  }
})
