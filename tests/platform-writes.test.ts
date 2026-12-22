import { expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live } from '../packages/reactive/src/index'
type Row = { id: number; slug: string; n: number; extra?: unknown }
const schema = table<Row>().primaryKey('id').index('slug', { unique: true }).index(['n', 'slug'])
const make = (name: string = crypto.randomUUID()) =>
  database(name, { version: 1, tables: { items: schema, other: schema } })
const row = (id: number) => ({ id, n: 0, slug: 'row-' + id })
test('undefined keeps the stored row even after mutation or a consecutive update', async () => {
  const db = make()
  await db.items.put(row(1))
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  const del = vi.spyOn(IDBObjectStore.prototype, 'delete')
  const skip = (value: Row) => {
    value.n = 99
    return undefined
  }
  try {
    expect(await db.items.update(1, skip)).toEqual(row(1))
    const missing = vi.fn()
    expect(await db.items.update(2, missing)).toBeUndefined()
    expect(missing).not.toHaveBeenCalled()
    await db.transaction(['items'], (tx) => tx.items.update(1, skip))
    expect(put).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
    expect(await db.metadata('revision')).toBe(1)
    await db.transaction(['items'], (tx) => {
      tx.items.update(1, (r) => ({ ...r, n: 1 }))
      tx.items.update(1, skip)
      tx.items.update(1, (r) => ({ ...r, n: r.n + 1 }))
    })
    expect(await db.items.get(1)).toEqual({ ...row(1), n: 2 })
    expect(await db.metadata('revision')).toBe(2)
  } finally {
    put.mockRestore()
    del.mockRestore()
    db.close()
  }
})
test('undefined skips observers, live patches and hooks while null publishes a deletion', async () => {
  const db = make()
  await db.items.put(row(1))
  const events = vi.fn(),
    hook = vi.fn(),
    publish = vi.fn()
  const stop = db.observe(events)
  const sub = live(db.items).subscribe(publish)
  try {
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith([row(1)]))
    expect(await db.items.update(1, () => undefined)).toEqual(row(1))
    db.hooks.add(hook)
    expect(
      await db.items.update(1, (r) => {
        r.n++
        return undefined
      }),
    ).toEqual(row(1))
    await db.transaction(['items'], (tx) => tx.items.update(1, () => undefined))
    expect(await db.metadata('revision')).toBe(1)
    expect(hook).not.toHaveBeenCalled()
    expect(events).not.toHaveBeenCalled()
    expect(publish).toHaveBeenCalledOnce()
    expect(await db.items.update(1, () => null)).toBeUndefined()
    const change = { table: 'items', key: 1, old: row(1), value: undefined, known: true, deleted: true }
    expect(hook.mock.calls[0][1]).toStrictEqual(change)
    expect(events).toHaveBeenCalledWith({ revision: 2, changes: [change] })
    expect(publish).toHaveBeenLastCalledWith([])
    expect(await db.items.get(1)).toBeUndefined()
  } finally {
    stop()
    sub.unsubscribe()
    db.close()
  }
})
test('a patch that repeats the stored values writes nothing and any other patch is written', async () => {
  type Patch = { n?: number; text?: string; at?: Date; tags?: string[] }
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<Patch & { id: number }>().primaryKey('id').index('n') },
  })
  const stored = { id: 1, n: NaN, text: 'a', at: new Date(5), tags: ['x'] }
  await db.items.bulkPut([stored, { id: 2, n: 0, text: 'a' }])
  const events = vi.fn(),
    hook = vi.fn()
  const same: Patch[] = [{}, { text: 'a' }, { n: NaN, text: 'a' }]
  for (const patch of same) expect(await db.items.update(1, patch)).toEqual(stored)
  const stop = db.observe(events)
  db.hooks.add(hook)
  try {
    for (const patch of same) expect(await db.items.update(1, patch)).toEqual(stored)
    await db.transaction(['items'], async (tx) => {
      expect(await tx.items.update(1, { text: 'a' })).toEqual(stored)
      expect(await tx.items.where({ id: 2 }).updateAll({ n: 0, text: 'a' })).toBe(0)
    })
    expect(await db.items.scan().updateAll({ text: 'a' })).toBe(0)
    expect(events).not.toHaveBeenCalled()
    expect(hook).not.toHaveBeenCalled()
    expect(await db.metadata('revision')).toBe(1)

    // An equal object could still be a different value, and a field set to undefined is stored.
    const written: [number, Patch][] = [
      [1, { at: new Date(5) }],
      [1, { tags: ['x'] }],
      [2, { n: -0 }],
      [2, { at: undefined }],
      [2, { text: 'b' }],
    ]
    for (const [i, [id, patch]] of written.entries()) {
      await db.items.update(id, patch)
      expect(await db.metadata('revision')).toBe(2 + i)
    }
    expect(await db.items.get(2)).toStrictEqual({ id: 2, n: -0, text: 'b', at: undefined })
    expect(await db.items.scan().updateAll({ text: 'b' })).toBe(1)
    expect(hook).toHaveBeenCalledTimes(6)
  } finally {
    stop()
    db.close()
  }
})
test('failed writes roll back the new value and the revision, without any notification', async () => {
  const db = make(),
    events = vi.fn()
  await db.items.bulkPut([row(1), row(2)])
  const stop = db.observe(events)
  await expect(db.items.update(2, (r) => ({ ...r, slug: 'row-1' }))).rejects.toMatchObject({
    name: 'ConstraintError',
  })
  await expect(db.items.bulkPut([row(3), { ...row(4), slug: 'row-1' }])).rejects.toMatchObject({
    name: 'ConstraintError',
  })
  await expect(
    db.transaction(['items', 'other'], (t) => {
      t.other.add(row(9))
      t.items.update(1, (r) => ({ ...r, slug: 'row-2' }))
    }),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(events).not.toHaveBeenCalled()
  expect(await db.items.toArray()).toEqual([row(1), row(2)])
  expect(await db.other.count()).toBe(0)
  expect(await db.metadata('revision')).toBe(1)
  stop()
  db.close()
})
test('idempotent scalar updates preserve typed values and reject proxies', async () => {
  const db = make()
  await db.items.add(row(1))
  expect(await db.items.update(1, (r) => ({ ...r }))).toEqual(row(1))
  expect(await db.metadata('revision')).toBe(2)
  await expect(db.items.update(1, (r) => new Proxy(r, {}))).rejects.toMatchObject({
    name: 'DataCloneError',
  })
  await db.items.update(1, (r) => {
    r.n = -0
    return r
  })
  expect(Object.is((await db.items.get(1))!.n, -0)).toBe(true)
  await db.items.update(1, (r) => ({ ...r, extra: undefined }))
  expect(Object.hasOwn((await db.items.get(1))!, 'extra')).toBe(true)
  await db.items.update(1, (r) => ({ ...r, extra: new Uint8Array([1, 2]) }))
  await db.items.update(1, (r) => {
    ;(r.extra as Uint8Array)[0] = 7
    return r
  })
  expect((await db.items.get(1))?.extra).toEqual(new Uint8Array([7, 2]))
  await db.items.update(1, (r) => ({ n: r.n, slug: r.slug, id: r.id }))
  expect(Object.keys((await db.items.get(1))!)).toEqual(['n', 'slug', 'id'])
  await db.items.update(1, (r) => ({
    ...r,
    get n() {
      return 8
    },
  }))
  expect((await db.items.get(1))?.n).toBe(8)
  db.close()
})
test('multiple connections serialize revisions and retain old rows for observers', async () => {
  const db = make(),
    peer = make(db.name),
    events: any[] = []
  const stop = peer.observe((e) => events.push(e))
  await db.items.put(row(1))
  await Promise.all(
    Array.from({ length: 60 }, (_, i) =>
      (i % 2 ? db : peer).items.update(1, (r) => {
        r.n++
        return r
      }),
    ),
  )
  expect((await db.items.get(1))?.n).toBe(60)
  expect(events.slice(1).map((e) => e.changes[0].old.n)).toEqual(
    Array.from({ length: 60 }, (_, i) => i),
  )
  expect(await db.metadata('revision')).toBe(61)
  await db.transaction(['items', 'other'], (t) => {
    t.items.update(1, (r) => ({ ...r, n: 62 }))
    t.items.update(1, (r) => ({ ...r, n: r.n * 2 }))
    t.other.put(row(1))
  })
  expect((await db.items.get(1))?.n).toBe(124)
  expect(events.at(-1).changes.length).toBe(3)
  expect(await db.metadata('revision')).toBe(62)
  stop()
  peer.close()
  db.close()
})
test('an async outbox hook can write metadata, abort a batch and see unchanged rows', async () => {
  const db = make()
  await db.items.put(row(1))
  db.hooks.add((tx, c, fail) => {
    const store = tx.objectStore('$quark')
    store.get('before').onsuccess = () => {
      if (c.key === 3) fail(Error('hook abort'))
      else store.put(c.value, 'hook')
    }
  })
  await db.items.update(1, (r) => r)
  expect(await db.metadata('hook')).toEqual(row(1))
  await expect(db.items.bulkPut([row(2), row(3)])).rejects.toThrow('hook abort')
  expect(await db.metadata('hook')).toEqual(row(1))
  expect(await db.items.count()).toBe(1)
  db.close()
})
test('cursor fallback and bounded first pages agree in both directions after deleting a boundary', async () => {
  const db = make()
  const rows = Array.from({ length: 11 }, (_, i) => row(i))
  await db.items.bulkPut(rows)
  for (const dir of ['asc', 'desc'] as const) {
    const q = db.items.where({ n: 0 }).orderBy('slug', dir).limit(4)
    const all = await q.toArray()
    const first = await q.page()
    expect(first.rows).toEqual(all)
    await db.items.delete(first.rows[3].id)
    expect((await q.page(first.cursor)).rows).toEqual((await q.limit(10).toArray()).slice(3, 7))
    await db.items.put(first.rows[3])
  }
  const proto = IDBIndex.prototype as any,
    original = proto.getAllRecords
  const commit = IDBTransaction.prototype.commit
  try {
    delete proto.getAllRecords
    delete (IDBTransaction.prototype as any).commit
    await db.items.bulkDelete([1, 2, 3])
    const q = db.items.where({ n: 0 }).orderBy('slug', 'desc')
    expect((await q.limit(4).page()).rows).toEqual((await q.toArray()).slice(0, 4))
    expect((await q.limit(8).page()).cursor).toBeUndefined()
  } finally {
    if (original) proto.getAllRecords = original
    IDBTransaction.prototype.commit = commit
    db.close()
  }
})

test('errors for values that cannot be stored name the table, the row and the field', async () => {
  type Item = { id: number; extra?: unknown }
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<Item>().primaryKey('id') },
  })
  await db.items.put({ id: 1 })
  const save = () => {}
  const self: Record<string, unknown> = { ok: [1] }
  self.self = self
  self.list = [new Date(), { save }]
  const native = new DOMException('from the callback', 'DataCloneError')
  // An object like this throws as soon as anything looks inside.
  const { proxy: revoked, revoke } = Proxy.revocable({}, {})
  revoke()
  const cases: [string, () => Promise<unknown>][] = [
    ['items.extra', () => db.items.put({ id: 2, extra: save })],
    ['items.extra.list[1].save', () => db.items.add({ id: 2, extra: self })],
    ['items[1].extra', () => db.items.bulkPut([{ id: 2 }, { id: 3, extra: new Proxy([], {}) }])],
    ['items row', () => db.items.put(new Proxy({ id: 2 }, {}))],
    ['items.extra', () => db.items.update(1, { extra: Symbol('x') })],
    ['items.extra', () => db.items.update(1, (r) => ({ ...r, extra: new Proxy({}, {}) }))],
    ['items.extra.list[0]', () => db.items.put({ id: 2, extra: { list: [revoked] } })],
    ['items[1].extra', () => db.items.bulkPut([{ id: 2 }, { id: 3, extra: revoked }])],
    ['items.extra', () => db.items.update(1, { extra: revoked })],
    ['items.extra', () => db.items.where({ id: 1 }).updateAll({ extra: revoked })],
    ['items.extra.save', () => db.items.where({ id: 1 }).updateAll({ extra: { save } })],
    [
      'items.extra',
      () =>
        db.transaction(['items'], async (tx) => {
          await tx.items.put({ id: 2 })
          await tx.items.put({ id: 3, extra: save })
        }),
    ],
  ]
  try {
    for (const hook of [undefined, () => {}]) {
      if (hook) db.hooks.add(hook)
      for (const [place, run] of cases) {
        const error = (await run().catch((e) => e)) as DOMException
        expect(error).toBeInstanceOf(DOMException)
        expect(error.name).toBe('DataCloneError')
        expect(error.message).toMatch(`${place} cannot be stored. Use plain data`)
      }
      const own = () => {
        throw native
      }
      await expect(db.items.update(1, own)).rejects.toBe(native)
      await expect(db.items.where({ id: 1 }).updateAll(own)).rejects.toBe(native)
    }
    expect(await db.items.toArray()).toEqual([{ id: 1 }])
  } finally {
    db.close()
  }
})

test('unlimited descending reads need no cursor in browsers without getAllRecords', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<{ id: number; n: number }>().primaryKey('id').index('n') },
  })
  const protos = [IDBIndex.prototype, IDBObjectStore.prototype] as any[]
  const originals = protos.map((proto) => proto.getAllRecords)
  const walks = [
    vi.spyOn(IDBIndex.prototype, 'openCursor'),
    vi.spyOn(IDBObjectStore.prototype, 'openCursor'),
  ]
  try {
    for (const proto of protos) delete proto.getAllRecords
    const rows = [5, 2, 8, 1, 7, 3, 6, 4].map((id) => ({ id, n: id % 3 }))
    await db.items.bulkPut(rows)
    // Equal index keys follow the primary key, also backwards.
    const expected = [...rows].sort((a, b) => b.n - a.n || b.id - a.id)
    const q = db.items.orderBy('n', 'desc')
    expect(await q.toArray()).toEqual(expected)
    expect(await db.items.anyOf('n', [0, 2]).orderBy('n', 'desc').toArray()).toEqual(
      expected.filter((r) => r.n !== 1),
    )
    expect(await db.items.between('id', 3, 6).orderBy('id', 'desc').toArray()).toEqual(
      [6, 5, 4, 3].map((id) => ({ id, n: id % 3 })),
    )
    expect(walks.flatMap((walk) => walk.mock.calls)).toEqual([])
    expect(await q.limit(3).toArray()).toEqual(expected.slice(0, 3))
    expect((await q.page()).rows).toEqual(expected)
    const reason = Error('stop')
    await expect(q.toArray(AbortSignal.abort(reason))).rejects.toBe(reason)
  } finally {
    protos.forEach((proto, i) => originals[i] && (proto.getAllRecords = originals[i]))
    vi.restoreAllMocks()
    db.close()
  }
})

test('frame-limited pages keep the same transaction and revision semantics', async () => {
  vi.stubGlobal('document', {})
  const db = make()
  let now = 0
  const timer = vi.spyOn(performance, 'now').mockImplementation(() => (now += 12))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    await db.items.put(row(1))
    await db.items.put(row(2))
    expect(await db.items.update(1, (r) => ({ ...r, n: r.n + 1 }))).toEqual({ ...row(1), n: 1 })
    expect(cursor).toHaveBeenCalledWith(1)
    expect(await db.items.update(2, () => undefined)).toEqual(row(2))
    expect(cursor).toHaveBeenCalledWith(2)
    expect(await db.items.get(2)).toEqual(row(2))
    expect(await db.items.update(9, () => row(9))).toBeUndefined()
    await expect(db.items.update(2, (r) => ({ ...r, slug: 'row-1' }))).rejects.toMatchObject({
      name: 'ConstraintError',
    })
    expect(await db.metadata('revision')).toBe(3)
    await db.transaction(['items'], (t) => {
      t.items.update(1, (r) => ({ ...r, n: r.n + 1 }))
      t.items.update(2, () => null)
    })
    expect(await db.items.get(1)).toEqual({ ...row(1), n: 2 })
    expect(await db.items.get(2)).toBeUndefined()
    expect(await db.metadata('revision')).toBe(4)
    await db.items.bulkPut([row(3), row(4)])
    expect(await db.items.count()).toBe(3)
  } finally {
    cursor.mockRestore()
    timer.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})

test('adaptive batches preserve input snapshots, missing keys, aborts and ordered emissions', async () => {
  vi.stubGlobal('document', {})
  let clock = 0
  const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 15))
  const db = make()
  const events: any[] = []
  const off = db.observe((event) => events.push(event), { detailed: true })
  const rows = Array.from({ length: 20 }, (_, id) => row(id))
  const put = IDBObjectStore.prototype.put
  const writes = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key?,
  ) {
    const req = key === undefined ? put.call(this, value) : put.call(this, value, key)
    if (this.name === 'items' && value.id === 0)
      req.addEventListener('success', () => {
        rows[15].slug = 'mutated'
      })
    return req
  })
  try {
    await db.items.bulkPut(rows)
    expect(await db.items.get(15)).toEqual(row(15))
    expect(events[0].changes.map((e: any) => e.key)).toEqual(rows.map((r) => r.id))
    const ids = Array<number>(5)
    ids[0] = ids[3] = 1
    ids[2] = 14
    ids[4] = 42
    const result = await db.items.getMany(ids)
    expect(result).toEqual([row(1), undefined, row(14), row(1), undefined])
    expect(result[0]).not.toBe(result[3])
    await expect(db.items.getMany([2, NaN])).rejects.toMatchObject({ name: 'DataError' })
    await expect(db.items.bulkDelete([1, NaN])).rejects.toMatchObject({ name: 'DataError' })
    await expect(db.items.bulkPut([row(20), { ...row(21), slug: 'row-0' }])).rejects.toMatchObject({
      name: 'ConstraintError',
    })
    expect(await db.items.count()).toBe(20)
    expect(await db.metadata('revision')).toBe(1)
    expect(events).toHaveLength(1)
    await db.items.bulkDelete([1, 2])
    expect(await db.items.getMany([1, 2, 0])).toEqual([undefined, undefined, row(0)])
    expect(events[1].changes.map((e: any) => e.key)).toEqual([1, 2])
  } finally {
    off()
    writes.mockRestore()
    db.close()
    timer.mockRestore()
    vi.unstubAllGlobals()
  }
})

test('sorted scans keep the correct top rows across windows and compare against a full sort', async () => {
  const db = make()
  try {
    const rows = Array.from({ length: 151 }, (_, id) => ({
      ...row(id),
      n: id % 3,
      slug: String((id * 37) % 151),
    }))
    await db.items.bulkPut(rows)
    const ordered = db.items.where({ n: 1 }).orderBy('id', 'desc').scan()
    expect(ordered.explain().sort).toBe(true)
    const expected = rows.filter((x) => x.n === 1).reverse()
    expect(await ordered.toArray()).toEqual(expected)
    expect(await ordered.limit(7).toArray()).toEqual(expected.slice(0, 7))
    expect(await ordered.limit(7).count()).toBe(7)
    expect(await ordered.limit(1).first()).toEqual(expected[0])
  } finally {
    db.close()
  }
})

test('observed generated keys and values match storage when a caller mutates a pending input', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<Row>().primaryKey('id', { autoIncrement: true }) },
  })
  const commits: any[] = []
  const stop = db.observe((e) => commits.push(e))
  try {
    await db.open()
    const data = { slug: 'before', n: 1 }
    const writing = db.items.add(data)
    await Promise.resolve()
    data.slug = 'after'
    expect(await writing).toBe(1)
    expect(commits[0].changes[0].value).toEqual({ slug: 'before', n: 1, id: 1 })
    expect(commits[0].changes[0].value).toEqual(await db.items.get(1))
    await db.items.update(1, (r) => Object.assign(Object.create(null), r))
    expect(await db.metadata('revision')).toBe(2)
  } finally {
    stop()
    db.close()
  }
})

test('a calibrated page reuses its fast dispatch path across independent databases', async () => {
  vi.stubGlobal('document', {})
  let now = 0
  const timer = vi.spyOn(performance, 'now').mockImplementation(() => ++now)
  const db = make(),
    other = make()
  const rows = Array.from({ length: 16 }, (_, id) => row(id))
  const snapshot = vi.spyOn(globalThis, 'structuredClone')
  try {
    await db.items.bulkPut(rows)
    expect(snapshot.mock.calls.some(([input]) => input === rows)).toBe(true)
    snapshot.mockClear()
    await other.items.bulkPut(rows)
    expect(snapshot.mock.calls.some(([input]) => input === rows)).toBe(false)
    expect(await other.items.count()).toBe(rows.length)
    expect(await other.metadata('revision')).toBe(1)
    const off = other.observe(() => {})
    try {
      await other.items.bulkPut(rows)
      expect(snapshot.mock.calls.some(([input]) => input === rows)).toBe(true)
    } finally {
      off()
    }
  } finally {
    snapshot.mockRestore()
    timer.mockRestore()
    db.close()
    other.close()
    vi.unstubAllGlobals()
  }
})
test('reopen still verifies compound index order, uniqueness and extra indexes', async () => {
  const name = crypto.randomUUID()
  const spec = (version: number, drop?: string[]) =>
    database(name, { version, drop, tables: { items: schema } })
  const raw = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onerror = () => reject(req.error)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('$quark')
      const store = db.createObjectStore('items', { keyPath: 'id' })
      store.createIndex('n+slug', ['slug', 'n'])
      store.createIndex('slug', 'slug')
      store.createIndex('extra', 'extra')
      store.put(row(1))
    }
    req.onsuccess = () => resolve(req.result)
  })
  raw.close()
  await expect(spec(1).open()).rejects.toThrow('drop')
  await expect(spec(2, ['items.slug']).open()).rejects.toThrow('drop')
  const upgraded = spec(2, ['items.slug', 'items.n+slug', 'items.extra'])
  const db = await upgraded.open()
  const store = db.transaction('items').objectStore('items')
  expect(Array.from(store.indexNames)).toEqual(['n+slug', 'slug'])
  expect(store.index('n+slug').keyPath).toEqual(['n', 'slug'])
  expect(store.index('slug').unique).toBe(true)
  upgraded.close()
  expect(await upgraded.items.get(1)).toEqual(row(1))
  upgraded.close()
})

test('pipelined puts repair stale revisions before commit, even across failed writes and reopen', async () => {
  const db = make()
  const peer = make(db.name)
  const puts: number[] = []
  const original = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key?,
  ) {
    if (this.name === '$quark' && key === 'revision') puts.push(value)
    return key === undefined ? original.call(this, value) : original.call(this, value, key)
  })
  try {
    await db.items.put(row(1))
    await peer.items.put(row(2))
    // Adjacent local writers need only one metadata write per commit.
    expect(puts).toEqual([1, 2])
    expect(await db.metadata('revision')).toBe(2)
    await expect(db.items.add(row(2))).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await peer.metadata('revision')).toBe(2)
    const stop = peer.observe(vi.fn())
    try {
      await db.items.put(row(3))
    } finally {
      stop()
    }
    expect(await db.metadata('revision')).toBe(3)
    db.close()
    await peer.other.put(row(1))
    expect(await db.items.put(row(4))).toBe(4)
    expect(await db.metadata('revision')).toBe(5)
    puts.length = 0
    await Promise.all(Array.from({ length: 12 }, (_, i) => db.items.put(row(i + 10))))
    expect(puts).toEqual(Array.from({ length: 12 }, (_, i) => i + 6))
    expect(await peer.metadata('revision')).toBe(17)
    puts.length = 0
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? db : peer).items.put(row(i + 30))))
    expect(puts).toEqual(Array.from({ length: 20 }, (_, i) => i + 18))
    expect(await db.metadata('revision')).toBe(37)
    expect(await db.items.count()).toBe(36)
    puts.length = 0
    await peer.items.update(1, (r) => ({ ...r, n: r.n + 1 }))
    await db.items.put(row(51))
    await peer.items.update(1, (r) => ({ ...r, n: r.n + 1 }))
    await db.items.put(row(52))
    expect(puts).toEqual([38, 39, 40, 41])
    expect((await db.items.get(1))?.n).toBe(2)
    const unrelated = make()
    try {
      puts.length = 0
      await unrelated.items.put(row(1))
      await peer.items.put(row(53))
      expect(puts).toEqual([1, 42])
      expect(await unrelated.metadata('revision')).toBe(1)
      expect(await db.metadata('revision')).toBe(42)
    } finally {
      unrelated.close()
    }
  } finally {
    spy.mockRestore()
    db.close()
    peer.close()
  }
})

test.each(['put', 'update'] as const)(
  'a failed revision write rolls back %s and preserves the peer revision',
  async (operation) => {
    const db = make(),
      peer = make(db.name)
    await peer.items.put(row(1))
    // Advance the clock outside this module, as a worker in another context would.
    const raw = await peer.open()
    await new Promise<void>((resolve, reject) => {
      const tx = raw.transaction('$quark', 'readwrite')
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => resolve()
      tx.objectStore('$quark').put(2, 'revision')
    })
    const attempts: number[] = []
    const original = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key?,
    ) {
      if (this.name === '$quark' && key === 'revision') {
        attempts.push(value)
        if (value === 3) throw new DOMException('Full', 'QuotaExceededError')
      }
      return key === undefined ? original.call(this, value) : original.call(this, value, key)
    })
    try {
      const write = () =>
        operation === 'put' ? db.items.put(row(2)) : db.items.update(1, (r) => ({ ...r, n: r.n + 1 }))
      await expect(write()).rejects.toMatchObject({ name: 'QuotaExceededError' })
      expect(await peer.items.get(2)).toBeUndefined()
      expect(await peer.items.get(1)).toEqual(row(1))
      // The row read gives update the authoritative revision before either write.
      // A direct put can still speculate and must roll back its correction.
      expect(attempts).toEqual(operation === 'put' ? [2, 3] : [3])
      expect(await peer.metadata('revision')).toBe(2)
      spy.mockRestore()
      await write()
      expect(await db.metadata('revision')).toBe(3)
      if (operation === 'put') expect(await peer.items.get(2)).toEqual(row(2))
      else expect(await peer.items.get(1)).toEqual({ ...row(1), n: 1 })
    } finally {
      spy.mockRestore()
      db.close()
      peer.close()
    }
  },
)

test('a single-entry compound key is distinct from a scalar index on reopen', async () => {
  const name = crypto.randomUUID()
  const raw = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onerror = () => reject(req.error)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('$quark')
      req.result.createObjectStore('items', { keyPath: 'id' }).createIndex('slug', ['slug'])
    }
    req.onsuccess = () => resolve(req.result)
  })
  raw.close()
  const db = database(name, {
    version: 1,
    tables: { items: table<Row>().primaryKey('id').index('slug') },
  })
  await expect(db.open()).rejects.toThrow('drop')
  db.close()
})

test('a long explicit transaction queues writes in order and reads its own pending updates', async () => {
  const db = make()
  try {
    await db.transaction(['items', 'other'], (tx) => {
      for (let i = 0; i < 4096; i++) tx.items.put(row(i))
      tx.items.update(0, (value) => ({ ...value, n: value.n + 1 }))
      tx.items.update(0, (value) => ({ ...value, n: value.n + 2 }))
      tx.items.delete(1)
      tx.items.update(1, () => {
        throw Error('Deleted record passed to updater')
      })
      tx.items.bulkPut([])
      tx.other.put(row(8))
    })
    expect(await db.items.count()).toBe(4095)
    expect(await db.items.get(0)).toEqual({ ...row(0), n: 3 })
    expect(await db.other.get(8)).toEqual(row(8))
    expect(await db.metadata('revision')).toBe(1)
    await expect(
      db.transaction(['items', 'other'], (tx) => {
        tx.other.clear()
        tx.items.put({ ...row(0), n: 7 })
        tx.items.add(row(2))
        tx.items.delete(2)
        tx.items.update(0, () => {
          throw Error('Must not run after a constraint failure')
        })
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await db.other.get(8)).toEqual(row(8))
    expect(await db.items.get(0)).toEqual({ ...row(0), n: 3 })
    expect(await db.metadata('revision')).toBe(1)
  } finally {
    db.close()
  }
})
test('queued observer entries contain generated keys, ordered old values and no aborted changes', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      items: table<Row>().primaryKey('id', { autoIncrement: true }).index('slug', { unique: true }),
    },
  })
  const events: any[] = []
  const off = db.observe((c) => events.push(c), { detailed: true })
  try {
    await db.transaction(['items'], (tx) => {
      tx.items.add({ slug: 'first', n: 0 })
      tx.items.put({ slug: 'second', n: 2 })
      tx.items.update(1, (r) => ({ ...r, n: 3 }))
      tx.items.delete(2)
      tx.items.bulkPut([
        { slug: 'third', n: 4 },
        { slug: 'fourth', n: 5 },
      ])
    })
    expect(events).toHaveLength(1)
    expect(events[0].revision).toBe(1)
    expect(events[0].changes.map((c: any) => [c.key, c.value?.id, c.old?.n, c.value?.n])).toEqual([
      [1, 1, undefined, 0],
      [2, 2, undefined, 2],
      [1, 1, 0, 3],
      [2, undefined, undefined, undefined],
      [3, 3, undefined, 4],
      [4, 4, undefined, 5],
    ])
    await expect(
      db.transaction(['items'], (tx) => {
        tx.items.add({ slug: 'fresh', n: 8 })
        tx.items.put({ slug: 'third', n: 9 })
        tx.items.clear()
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(events).toHaveLength(1)
    expect(await db.items.add({ slug: 'safe', n: 99 })).toBe(5)
    expect(events[1].revision).toBe(2)
    expect(events[1].changes[0].value).toEqual(await db.items.get(5))
  } finally {
    off()
    db.close()
  }
})
test('standalone put and update preserve active outbox hooks and rollback on a later hook abort', async () => {
  const db = make()
  const hooks: number[] = []
  db.hooks.add((tx, change, fail) => {
    hooks.push(change.key as number)
    const meta = tx.objectStore('$quark')
    const read = meta.get('count')
    read.onsuccess = () => {
      if (change.value.n === 11) fail(Error('hook rejected'))
      else meta.put((read.result ?? 0) + 1, 'count')
    }
  })
  try {
    await db.items.put(row(1))
    await db.items.update(1, (r) => ({ ...r, n: 1 }))
    await expect(
      db.transaction(['items'], (tx) => {
        tx.items.put(row(2))
        tx.items.update(1, (r) => ({ ...r, n: r.n + 10 }))
      }),
    ).rejects.toThrow('hook rejected')
    expect(hooks).toEqual([1, 1, 2, 1])
    expect(await db.metadata('count')).toBe(2)
    expect(await db.metadata('revision')).toBe(2)
    expect(await db.items.get(2)).toBeUndefined()
    expect((await db.items.get(1))?.n).toBe(1)
  } finally {
    db.close()
  }
})

test('four consecutive scalar updates read once, commit four writes and isolate callback inputs', async () => {
  const db = make()
  await db.items.put(row(1))
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  const seen: Row[] = []
  try {
    await db.transaction(['items'], (tx) => {
      for (let i = 0; i < 4; i++)
        tx.items.update(1, (value) => {
          expect(value.n).toBe(i)
          expect(seen).not.toContain(value)
          seen.push(value)
          value.n++
          queueMicrotask(() => {
            value.n = 90
          })
          return value
        })
    })
    expect(get.mock.calls.filter(([key]) => key === 1)).toHaveLength(1)
    expect(put.mock.calls.filter(([, key]) => key === undefined)).toHaveLength(4)
    expect(await db.items.get(1)).toEqual({ ...row(1), n: 4 })
    expect(await db.metadata('revision')).toBe(2)
  } finally {
    get.mockRestore()
    put.mockRestore()
    db.close()
  }
})

test('a constraint failure halfway through consecutive updates suppresses later callbacks and rolls back', async () => {
  const db = make()
  const later = vi.fn()
  try {
    await db.items.bulkPut([row(1), row(2)])
    await expect(
      db.transaction(['items'], (tx) => {
        tx.items.update(1, (r) => ({ ...r, n: 1 }))
        tx.items.update(1, (r) => ({ ...r, slug: 'row-2' }))
        tx.items.update(1, later)
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(later).not.toHaveBeenCalled()
    expect(await db.items.get(1)).toEqual(row(1))
    expect(await db.metadata('revision')).toBe(1)
  } finally {
    db.close()
  }
})

test('nested data, accessors, interleaving commands and deletes use the stored value', async () => {
  const db = make()
  let reads = 0
  try {
    await db.items.put(row(1))
    await db.transaction(['items', 'other'], (tx) => {
      tx.items.update(1, (r) => ({
        ...r,
        get n() {
          reads++
          return 2
        },
      }))
      tx.items.update(1, (r) => {
        expect(r.n).toBe(2)
        const extra = { count: 1 }
        queueMicrotask(() => {
          extra.count = 8
        })
        return { ...r, extra }
      })
      tx.items.update(1, (r) => {
        expect(r.extra).toEqual({ count: 1 })
        return { ...r, n: 4 }
      })
      tx.items.put({ ...row(1), n: 5 })
      tx.items.update(1, (r) => {
        expect(r.n).toBe(5)
        return { ...r, n: 6 }
      })
      tx.other.update(1, () => {
        throw Error('another store')
      })
      tx.items.update(1, () => null)
      tx.items.update(1, () => {
        throw Error('deleted row')
      })
    })
    expect(reads).toBe(1)
    expect(await db.items.get(1)).toBeUndefined()
    expect(await db.other.count()).toBe(0)
  } finally {
    db.close()
  }
})

test('observers and hooks retain each intermediate version of consecutive updates', async () => {
  const db = make(),
    events: any[] = [],
    hooks: number[] = []
  await db.items.put(row(0))
  const off = db.observe((e) => events.push(e))
  db.hooks.add((_, c) => hooks.push(c.value.n))
  try {
    await db.transaction(['items'], (tx) => {
      for (let i = 0; i < 4; i++) tx.items.update(0, (r) => ({ ...r, n: r.n + 1 }))
    })
    expect(hooks).toEqual([1, 2, 3, 4])
    expect(events).toHaveLength(1)
    expect(events[0].changes.map((c: any) => [c.old.n, c.value.n])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ])
  } finally {
    off()
    db.close()
  }
})

test('a failed write releases its last prediction without rewinding an active writer', async () => {
  const a = make(),
    b = make(a.name)
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  try {
    await a.items.put(row(1))
    await b.open()
    await expect(a.items.add(row(1))).rejects.toMatchObject({ name: 'ConstraintError' })
    put.mockClear()
    await b.items.put(row(2))
    expect(put.mock.calls.filter(([, key]) => key === 'revision')).toEqual([[2, 'revision']])
    const outcomes = await Promise.allSettled([
      a.items.add(row(1)),
      b.items.put(row(3)),
      a.items.put(row(4)),
    ])
    expect(outcomes.map((o) => o.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
    expect(await b.metadata('revision')).toBe(4)
    expect(await a.items.count()).toBe(4)
  } finally {
    put.mockRestore()
    a.close()
    b.close()
  }
})

test('consecutive updates see native clone semantics for symbol keys and self-replacing getters', async () => {
  const db = make()
  const marker = Symbol()
  try {
    await db.items.put(row(1))
    await db.transaction(['items'], (tx) => {
      tx.items.update(1, (r) => ({ ...r, [marker]: 1, n: 1 }))
      tx.items.update(1, (r) => {
        expect(Object.getOwnPropertySymbols(r)).toEqual([])
        return {
          ...r,
          get n() {
            Object.defineProperty(this, 'n', { value: 9, enumerable: true })
            return 2
          },
        }
      })
      tx.items.update(1, (r) => {
        expect(r.n).toBe(2)
        return { ...r, n: r.n + 1 }
      })
    })
    expect((await db.items.get(1))?.n).toBe(3)
  } finally {
    db.close()
  }
})

test('point writes preserve keys, order and rollback across observation changes', async () => {
  const auto = table<Row>().primaryKey('id', { autoIncrement: true }).index('slug', { unique: true })
  const db = database(crypto.randomUUID(), { version: 1, tables: { items: auto } })
  try {
    expect(await db.items.put({ slug: 'first', n: 1 })).toBe(1)
    await expect(db.items.put({ slug: 'first', n: 2 })).rejects.toMatchObject({
      name: 'ConstraintError',
    })
    const events = vi.fn()
    const pending = db.items.put({ slug: 'second', n: 2 })
    const off = db.observe(events)
    expect(await pending).toBe(2)
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 2,
        changes: [
          expect.objectContaining({ table: 'items', key: 2, value: { id: 2, slug: 'second', n: 2 } }),
        ],
      }),
    )
    off()
    expect(await db.items.put({ id: 1, slug: 'first', n: 3 })).toBe(1)
    expect(await db.items.delete(1)).toBeUndefined()
    expect(await db.items.clear()).toBeUndefined()
    expect(await db.metadata('revision')).toBe(5)
    expect(await db.items.count()).toBe(0)
    expect(events).toHaveBeenCalledTimes(1)
  } finally {
    db.close()
  }
})

test('a reopened writer reads the current clock before concurrent updates', async () => {
  const db = make()
  await db.items.put(row(1))
  const connection = await db.open()
  const external = connection.transaction('$quark', 'readwrite')
  external.objectStore('$quark').put(40, 'revision')
  db.close()
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  try {
    await Promise.all(
      Array.from({ length: 32 }, () => db.items.update(1, (r) => ({ ...r, n: r.n + 1 }))),
    )
    expect(put.mock.calls.filter(([, key]) => key === 'revision').map(([value]) => value)).toEqual(
      Array.from({ length: 32 }, (_, i) => i + 41),
    )
    expect((await db.items.get(1))?.n).toBe(32)
    expect(await db.metadata('revision')).toBe(72)
  } finally {
    put.mockRestore()
    db.close()
  }
})

test('an active writer corrects an external revision once and avoids another miss', async () => {
  const db = make()
  await db.items.put(row(1))
  const raw = await db.open()
  const advance = (n: number) =>
    raw.transaction('$quark', 'readwrite').objectStore('$quark').put(n, 'revision')
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put')
  const attempts = () => spy.mock.calls.filter(([, k]) => k === 'revision').map(([value]) => value)
  try {
    advance(40)
    spy.mockClear()
    await db.items.update(1, (r) => ({ ...r, n: r.n + 1 }))
    expect(attempts()).toEqual([2, 41])
    advance(80)
    spy.mockClear()
    await Promise.all(
      Array.from({ length: 32 }, () => db.items.update(1, (r) => ({ ...r, n: r.n + 1 }))),
    )
    expect(attempts()).toEqual(Array.from({ length: 32 }, (_, i) => 81 + i))
    expect(await db.metadata('revision')).toBe(112)
    expect((await db.items.get(1))?.n).toBe(33)
  } finally {
    spy.mockRestore()
    db.close()
  }
})
