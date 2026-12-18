import { expect, test, vi } from 'vitest'
import { database, table, type Cursor, type Page, type Commit } from '../packages/db/src/index'
import { live, queryKey } from '../packages/reactive/src/index'

type Row = {
  id: number
  room: string
  status: 'a' | 'b' | 'c'
  n: number
  tags: string[]
  name: string
}
const base = table<Row>().primaryKey('id')
const items = base
  .index(['room', 'status', 'n'])
  .index('status')
  .index('name', { unique: true })
  .index('tags', { multi: true })
const make = () => database(crypto.randomUUID(), { version: 1, tables: { items } })
const rows: Row[] = Array.from({ length: 40 }, (_, id) => ({
  id,
  room: id < 36 ? 'here' : 'there',
  status: (['a', 'b', 'c'] as const)[id % 3],
  n: id % 4,
  tags: [['work', 'home', 'work'], ['home'], [], ['work']][id % 4],
  name: 'item' + id,
}))
const ids = (input: Row[]) => input.map((r) => r.id)
async function pages(q: { page(cursor?: Cursor): Promise<Page<Row>> }) {
  const all: Row[] = []
  let cursor
  do {
    const page = await q.page(cursor)
    all.push(...page.rows)
    cursor = page.cursor
    expect(all.length).toBeLessThanOrEqual(rows.length)
  } while (cursor)
  return all
}

test.each(['asc', 'desc'] as const)(
  'distinct compound intervals merge in %s order before limits and pages',
  async (direction) => {
    const db = make()
    await db.items.bulkPut(rows)
    const filter = db.items.where({ room: 'here' }).anyOf('status', ['b', 'a', 'b'])
    const q = filter.orderBy('n', direction)
    const expected = rows
      .filter((r) => r.room === 'here' && r.status !== 'c')
      .sort((a, b) => (a.n - b.n || a.id - b.id) * (direction === 'desc' ? -1 : 1))
    const get = vi.spyOn(IDBIndex.prototype, 'getAll'),
      records = vi.spyOn(
        IDBIndex.prototype as IDBIndex & { getAllRecords(options: { count: number }): unknown },
        'getAllRecords',
      )
    const txn = vi.spyOn(IDBDatabase.prototype, 'transaction')
    try {
      expect(q.explain()).toMatchObject({
        index: 'room+status+n',
        sort: false,
        merge: true,
        interval: { field: 'status', prefix: ['here'] },
        remaining: [],
      })
      expect(await q.limit(3).toArray()).toEqual(expected.slice(0, 3))
      expect(txn).toHaveBeenCalledOnce()
      if (direction === 'asc') expect(get.mock.calls.map((c) => c[1])).toEqual([3, 3])
      else expect(records.mock.calls.map((c) => c[0]?.count)).toEqual([3, 3])
      expect(await pages(q.limit(3))).toEqual(expected)
      expect(await q.first()).toEqual(expected[0])
      expect(await q.limit(5).count()).toBe(5)
      expect(await q.count()).toBe(expected.length)
      expect(rows.filter((r) => q.matches(r)).sort((a, b) => q.compare(a, b))).toEqual(expected)
      expect(await pages(filter.limit(2))).toEqual(await filter.toArray())
      const narrowed = q.between('n', 1, 2).between('id', 6, 28).limit(3)
      expect(await pages(narrowed)).toEqual(
        expected.filter((r) => r.n >= 1 && r.n <= 2 && r.id >= 6 && r.id <= 28),
      )
      const page = await q.limit(4).page()
      await db.items.delete(expected[3].id)
      expect((await q.limit(4).page(page.cursor)).rows).toEqual(expected.slice(4, 8))
    } finally {
      get.mockRestore()
      records.mockRestore()
      txn.mockRestore()
      db.close()
    }
  },
)

test('anyOf handles empty, residual, repeated, primary and structured keys', async () => {
  const db = make()
  try {
    await db.items.bulkPut(rows)
    expect(await db.items.anyOf('id', []).page()).toEqual({ rows: [], cursor: undefined })
    expect(await db.items.anyOf('status', []).count()).toBe(0)
    expect(ids(await db.items.anyOf('id', [4, 0, 1, 4]).orderBy('id', 'desc').toArray())).toEqual([
      4, 1, 0,
    ])
    expect(await pages(db.items.anyOf('id', [4, 0, 1, 4]).limit(1))).toEqual([
      rows[0],
      rows[1],
      rows[4],
    ])
    const q = db.items.where({ status: 'a' }).anyOf('n', [0, 2]).anyOf('n', [2, 1])
    expect(q.explain().remaining).toEqual(['n', 'n'])
    expect(await q.toArray()).toEqual(rows.filter((r) => r.status === 'a' && r.n === 2))
    expect(await db.items.anyOf('status', ['a', 'b']).orderBy('n').scan().limit(3).toArray()).toEqual([
      rows[0],
      rows[4],
      rows[12],
    ])
    expect(queryKey(q)).not.toBe(queryKey(q.anyOf('n', [3])))
    const keys = database(crypto.randomUUID(), {
      version: 1,
      tables: { k: table<{ id: Date }>().primaryKey('id') },
    })
    await keys.k.put({ id: new Date(1) })
    expect(await keys.k.anyOf('id', [new Date(1), new Date(1)]).count()).toBe(1)
    keys.close()
  } finally {
    db.close()
  }
})

test('startsWith uses exact UTF-16 bounds in single, compound and residual reads', async () => {
  const schema = table<{ id: number; group: string; text?: IDBValidKey }>().primaryKey('id')
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { a: schema.index('text'), b: schema.index(['group', 'text', 'id']) },
  })
  const names = [
    '',
    'a',
    'A',
    'a\uffff',
    'a\uffff\uffffx',
    '\uffff',
    '\uffffz',
    '😀',
    '😀a',
    '😁',
    1,
    new Uint8Array([1]),
    undefined,
  ]
  const input = names.map((text, id) => ({ id, text, group: 'g' }))
  try {
    await db.a.bulkPut(input)
    await db.b.bulkPut(input)
    for (const prefix of ['', 'a', 'a\uffff', '\uffff', '😀', '\ud83d', 'z']) {
      const expected = input.filter((r) => typeof r.text === 'string' && r.text.startsWith(prefix))
      for (const q of [
        db.a.startsWith('text', prefix),
        db.b.where({ group: 'g' }).startsWith('text', prefix),
        db.b.startsWith('text', prefix).scan(),
      ]) {
        expect((await q.toArray()).sort((a, b) => a.id - b.id)).toEqual(expected)
        expect(await q.count()).toBe(expected.length)
        expect(input.filter((row) => q.matches(row))).toEqual(expected)
      }
    }
    expect(queryKey(db.a.startsWith('text', 'A'))).not.toBe(queryKey(db.a.startsWith('text', 'a')))
  } finally {
    db.close()
  }
})

test.each(['asc', 'desc'] as const)(
  'multi-entry membership and %s primary-key seeks agree with live patches',
  async (direction) => {
    const db = make()
    await db.items.bulkPut(rows)
    const q = db.items
      .anyOf('tags', ['work', 'home', 'work'])
      .between('id', 5, 33)
      .orderBy('id', direction)
    const expected = rows.filter((r) => r.id >= 5 && r.id <= 33 && r.tags.length)
    if (direction === 'desc') expected.reverse()
    const result = live(q)
    const off = result.listen(() => {})
    try {
      expect(q.explain()).toMatchObject({ index: 'tags', merge: true, sort: false })
      expect(await q.toArray()).toEqual(expected)
      expect(await q.count()).toBe(expected.length)
      expect(await pages(q.limit(2))).toEqual(expected)
      expect(await db.items.where({ tags: 'work' }).toArray()).toEqual(
        rows.filter((r) => r.tags.includes('work')),
      )
      const both = db.items.where({ tags: 'work' }).anyOf('tags', ['home'])
      expect(await both.toArray()).toEqual(
        rows.filter((r) => r.tags.includes('work') && r.tags.includes('home')),
      )
      expect(await db.items.where({ status: 'a', tags: 'work' }).toArray()).toEqual(
        rows.filter((r) => r.status === 'a' && r.tags.includes('work')),
      )
      await vi.waitFor(() => expect(result.getSnapshot().data).toEqual(expected))
      await db.items.update(6, { tags: ['home', 'work'] })
      await db.items.update(8, { tags: [] })
      await db.items.delete(7)
      expect(result.getSnapshot().data).toEqual(await q.toArray())
    } finally {
      off()
      db.close()
    }
  },
)

test('multiEntry schema changes require explicit replacement and survive reopening', async () => {
  const name = crypto.randomUUID()
  const old = database(name, { version: 1, tables: { items: base.index('tags') } })
  await old.items.put(rows[0])
  old.close()
  await expect(database(name, { version: 2, tables: { items } }).open()).rejects.toThrow('drop')
  const changed = database(name, { version: 2, tables: { items }, drop: ['items.tags'] })
  expect(await changed.items.where({ tags: 'work' }).count()).toBe(1)
  changed.close()
  expect(await changed.items.where({ tags: 'home' }).first()).toEqual(rows[0])
  // @ts-expect-error multi-entry keys are unordered
  await expect(changed.items.orderBy('tags').toArray()).rejects.toThrow(/multi-entry/)
  // @ts-expect-error multi-entry keys cannot be used in ranges
  await expect(changed.items.between('tags').count()).rejects.toThrow(/multi-entry/)
  // @ts-expect-error a compound cannot include a multi-entry field
  expect(() => items.index(['room', 'tags'])).toThrow(/compound/)
  // @ts-expect-error same restriction with reversed declaration order
  expect(() => base.index(['room', 'tags']).index('tags', { multi: true })).toThrow(/compound/)
  // @ts-expect-error IndexedDB forbids multiEntry compound paths
  expect(() => base.index(['tags', 'room'], { multi: true })).toThrow(/compound/)
  changed.close()
})

test('invalid keys name the table, field and value kind including residual conditions', async () => {
  const db = make()
  try {
    for (const value of [undefined, null, true, false, NaN, {}]) {
      const kind = value == null || Number.isNaN(value) ? String(value) : typeof value
      const problem = new RegExp(
        'items\\.name.*' + kind + (kind === 'boolean' ? '.*IndexedDB.*0.*1.*string' : ''),
      )
      const invalid = value as unknown as string
      await expect(db.items.where({ name: invalid }).count()).rejects.toThrow(problem)
      await expect(db.items.where({ id: 1 }).anyOf('name', [invalid]).first()).rejects.toThrow(problem)
      if (value !== undefined)
        await expect(db.items.between('name', undefined, invalid).toArray()).rejects.toThrow(problem)
    }
  } finally {
    db.close()
  }
})

test('a non-string prefix rejects the read with table, field and value kind', async () => {
  const db = make()
  try {
    for (const value of [5, undefined, null, true, NaN, {}, new Date(0)]) {
      const kind = value == null || Number.isNaN(value) ? String(value) : typeof value
      const q = db.items.startsWith('name', value as never)
      await expect(q.toArray()).rejects.toThrow(new RegExp('items\\.name.*' + kind))
    }
  } finally {
    db.close()
  }
})

test.each(['get', 'has', 'delete', 'update', 'getMany', 'bulkDelete'] as const)(
  '%s identifies an invalid primary key and preserves the transaction',
  async (method) => {
    const db = make()
    await db.items.put(rows[1])
    try {
      for (const value of [undefined, null, true, NaN, {}]) {
        const key = value as never
        const kind = value == null || Number.isNaN(value) ? String(value) : typeof value
        const error = {
          name: 'DataError',
          message: expect.stringMatching(new RegExp('items.*' + kind)),
        }
        const attempt =
          method === 'getMany' || method === 'bulkDelete'
            ? db.items[method]([1, key])
            : method === 'update'
              ? db.items.update(key, { n: 0 })
              : db.items[method](key)
        await expect(attempt).rejects.toMatchObject(error)
      }
      expect(await db.items.toArray()).toEqual([rows[1]])
      expect(await db.metadata('revision')).toBe(1)
    } finally {
      db.close()
    }
  },
)

test('getMany reports the key in its private snapshot even if the caller changes the array', async () => {
  const db = make()
  try {
    const keys = [1, undefined as never, 2]
    const read = db.items.getMany(keys)
    keys[1] = 4
    await expect(read).rejects.toThrow(/items.*undefined/)
  } finally {
    db.close()
  }
})

test('frame-limited updates reject missing keys without opening an unbounded cursor', async () => {
  const db = make()
  vi.stubGlobal('document', {})
  let time = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (time += 15))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    await db.items.bulkPut(rows)
    await db.items.update(1, { n: 5 })
    expect(cursor).toHaveBeenCalled()
    for (const key of [undefined, null]) {
      await expect(db.items.update(key as never, () => null)).rejects.toThrow(
        new RegExp('items.*' + key),
      )
    }
    await expect(db.items.getMany([1, NaN])).rejects.toThrow(/items.*NaN/)
    expect(await db.items.get(0)).toEqual(rows[0])
  } finally {
    cursor.mockRestore()
    clock.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})

test('an invalid observed bulk delete rolls back preceding transaction writes', async () => {
  const db = make()
  await db.items.put(rows[1])
  const stop = db.observe(() => {})
  try {
    await expect(
      db.transaction(['items'], async (tx) => {
        await tx.items.put(rows[2])
        await tx.items.bulkDelete([1, undefined as never])
      }),
    ).rejects.toThrow(/items.*undefined/)
    expect(await db.items.toArray()).toEqual([rows[1]])
    expect(await db.metadata('revision')).toBe(1)
  } finally {
    stop()
    db.close()
  }
})

test('query writes select once, count actual changes and publish only committed rows', async () => {
  const db = make(),
    events: Commit[] = [],
    hook = vi.fn()
  await db.items.bulkPut(rows)
  const stop = db.observe((c) => events.push(c))
  db.hooks.add(hook)
  try {
    const q = db.items
      .where({ room: 'here', status: 'a' })
      .between('n', 1, 2)
      .orderBy('n', 'desc')
      .limit(4)
    const selected = await q.toArray()
    expect(await q.updateAll({ n: 4 })).toBe(4)
    expect(events).toHaveLength(1)
    expect(events[0].changes.map((c) => c.key)).toEqual(ids(selected))
    expect(hook).toHaveBeenCalledTimes(4)
    expect(await db.items.update(999, { n: 4 })).toBeUndefined()
    expect(
      await db.items
        .limit(3)
        .updateAll((r) => (r.id === 0 ? undefined : r.id === 1 ? null : { ...r, n: 7 })),
    ).toBe(2)
    expect(await db.items.get(0)).toEqual(rows[0])
    expect(await db.items.get(1)).toBeUndefined()
    expect(await db.items.get(2)).toEqual({ ...rows[2], n: 7 })
    expect(await db.items.updateAll(() => undefined)).toBe(0)
    expect(await db.items.anyOf('tags', ['home', 'work']).limit(2).deleteAll()).toBe(2)
    expect(await db.items.count()).toBe(37)
    const before = await db.items.toArray()
    await expect(db.items.limit(3).updateAll({ name: 'same' })).rejects.toMatchObject({
      name: 'ConstraintError',
    })
    await expect(db.items.updateAll((r) => ({ ...r, id: r.id + 1 }))).rejects.toThrow('primary key')
    await expect(
      db.transaction(['items'], async (tx) => {
        await tx.items.limit(3).deleteAll()
        await tx.items.updateAll({ name: 'x' })
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await db.items.toArray()).toEqual(before)
    expect(events).toHaveLength(3)
    expect(await db.metadata('revision')).toBe(4)
  } finally {
    stop()
    db.close()
  }
})

if (false) {
  const db = make()
  // @ts-expect-error a multi-entry filter requires one element
  db.items.where({ tags: ['work'] })
  // @ts-expect-error element is string
  db.items.anyOf('tags', [1])
  // @ts-expect-error literal type of status
  db.items.anyOf('status', ['other'])
  // @ts-expect-error multi applies to arrays only
  base.index('name', { multi: true })
  // @ts-expect-error startsWith requires strings
  db.items.startsWith('id', '1')
  // @ts-expect-error patches exclude the primary key
  db.items.updateAll({ id: 1 })
}

test('patches preserve the stored key and publish the same before and after images as an updater', async () => {
  const db = make()
  const events: Commit[] = []
  await db.items.put(rows[1])
  const stop = db.observe((c) => events.push(c))
  try {
    const patched = { ...rows[1], n: 99 }
    expect(await db.items.update(1, { n: 99 })).toEqual(patched)
    expect(events[0].changes).toEqual([
      { table: 'items', key: 1, old: rows[1], value: patched, known: true, deleted: false },
    ])
    await expect(db.items.update(1, { id: 7 } as unknown as { n: number })).rejects.toThrow(
      'primary key',
    )
    expect(await db.items.get(1)).toEqual(patched)
    expect(events).toHaveLength(1)
  } finally {
    stop()
    db.close()
  }
})

test('server-side explain and query identity work without IndexedDB for new predicates', () => {
  vi.stubGlobal('indexedDB', undefined)
  vi.stubGlobal('IDBKeyRange', undefined)
  try {
    const db = make()
    const q = db.items.where({ room: 'here' }).anyOf('status', ['a', 'b']).orderBy('n')
    expect(q.explain().interval.values).toEqual(['a', 'b'])
    expect(db.items.startsWith('name', '').explain().index).toBe('name')
    expect(queryKey(q)).not.toBe(
      queryKey(db.items.where({ room: 'here' }).anyOf('status', ['a']).orderBy('n')),
    )
  } finally {
    vi.unstubAllGlobals()
  }
})
