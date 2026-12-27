import { expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live, mutation, queryKey } from '../packages/reactive/src/index'

type Item = { id: number; group: string; score: number; label?: string }
const record = (id: number, score = id): Item => ({ id, score, group: 'x' })
const items = table<Item>().primaryKey('id').index('group').index(['group', 'score']).index('score')
const make = () => database(crypto.randomUUID(), { version: 1, tables: { items, other: items } })

test('multi-get preserves order, fractional keys, gaps, copied arguments and independent clones', async () => {
  const db = make()
  await db.items.bulkPut([record(1), record(1.1), record(1.8), record(2), record(4), record(9)])
  const get = vi.spyOn(IDBObjectStore.prototype, 'get'),
    range = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  try {
    expect(await db.items.getMany([])).toEqual([])
    const keys = [1, 2, 3, 4],
      pending = db.items.getMany(keys)
    keys.fill(0)
    expect(await pending).toEqual([record(1), record(2), undefined, record(4)])
    expect(range).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(4)
    expect(await db.items.getMany([9, 8, 7, 6])).toEqual([record(9), undefined, undefined, undefined])
    expect(await db.items.getMany([1, 2, 3, 4, 5, 6])).toEqual([
      record(1),
      record(2),
      undefined,
      record(4),
      undefined,
      undefined,
    ])
    expect(get).toHaveBeenCalledTimes(4)
    const duplicates = await db.items.getMany([9, 1.1, 2, 9])
    expect(duplicates).toEqual([record(9), record(1.1), record(2), record(9)])
    expect(duplicates[0]).not.toBe(duplicates[3])
    expect(await db.items.getMany(new Array(5))).toEqual(Array(5).fill(undefined))
    const holes = new Array<number>(4)
    holes[0] = 2
    holes[3] = 9
    expect(await db.items.getMany(holes)).toEqual([record(2), undefined, undefined, record(9)])
    // Longer lists are converted in groups. Neither their edges nor their holes move a row.
    for (const length of [7, 8, 9, 16, 33]) {
      const many = Array.from({ length }, (_, i) => [9, 2, 9, 5, 1.5][i % 5])
      for (const i of [7, 8, length - 1]) if (i < length) delete many[i]
      const rows = await db.items.getMany(many)
      expect(rows).toHaveLength(length)
      expect(rows).toEqual(
        Array.from(many, (key) => (key === 9 || key === 2 ? record(key) : undefined)),
      )
    }
    await expect(db.items.getMany([1, NaN])).rejects.toMatchObject({ name: 'DataError' })
  } finally {
    get.mockRestore()
    range.mockRestore()
    db.close()
  }
})

test('generated keys, constraint failures and revisions survive the fast path', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      items: table<Item>().primaryKey('id', { autoIncrement: true }).index('score', { unique: true }),
    },
  })
  const events: string[] = []
  db.diagnostics.add((e) => events.push(e.type))
  const input = { score: 1, group: 'x' }
  expect(await db.items.put(input)).toBe(1)
  expect(input).not.toHaveProperty('id')
  const outcomes = await Promise.allSettled([
    db.items.add(input),
    db.items.put({ ...input, score: 2 }),
    db.items.add({ ...input, score: 3 }),
  ])
  expect(outcomes.map((p) => (p.status === 'fulfilled' ? p.value : p.reason.name))).toEqual([
    'ConstraintError',
    2,
    3,
  ])
  expect(await db.metadata('revision')).toBe(3)
  expect(events).toContain('abort')
  expect(events.filter((e) => e === 'commit')).toHaveLength(3)
  const real = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (this.name === '$quark') throw Error('metadata failure')
    return real.call(this, value, key)
  })
  try {
    await expect(db.items.put({ ...input, score: 4 })).rejects.toThrow('metadata failure')
  } finally {
    spy.mockRestore()
  }
  expect(await db.items.count()).toBe(3)
  expect(await db.metadata('revision')).toBe(3)
  expect(await db.items.delete(2)).toBeUndefined()
  expect(await db.items.clear()).toBeUndefined()
  expect(await db.items.count()).toBe(0)
  db.close()
})

test('one committed patch for multiple commands, stable primary tie breaking and bounded refills', async () => {
  const db = make()
  await db.items.bulkPut([record(1, 9), record(2, 8), record(3, 7), record(4, 6)])
  const query = db.items.where({ group: 'x' }).orderBy('score', 'desc').limit(3)
  const spy = vi.spyOn(query, 'toArray'),
    result = live(query)
  expect(result.getServerSnapshot().loading).toBe(true)
  const seen: Item[][] = []
  const sub = result.subscribe((data) => seen.push(data))
  try {
    await vi.waitFor(() => expect(seen.length).toBe(1))
    await db.transaction(['items', 'other'], (tx) => {
      tx.items.update(1, (r) => ({ ...r, label: 'updated' }))
      tx.items.update(2, (r) => ({ ...r, score: 9 }))
      tx.items.put(record(0, 8))
      tx.other.put(record(8))
    })
    expect(seen).toHaveLength(2)
    expect(seen[0].map((x) => x.id)).toEqual([1, 2, 3])
    expect(seen[0][0].label).toBeUndefined()
    expect(seen[1].map((x) => x.id)).toEqual([2, 1, 0])
    await db.items.put(record(7, 1))
    await db.other.clear()
    await db.items.add({ ...record(5), group: 'y' })
    await db.items.update(5, (r) => ({ ...r, score: 15 }))
    expect(seen).toHaveLength(2)
    await db.items.bulkPut([record(8, 12), record(6, 12)])
    expect(seen.at(-1)?.map((x) => x.id)).toEqual([8, 6, 2])
    expect(spy).toHaveBeenCalledTimes(1)
    await db.items.update(8, (r) => ({ ...r, score: 0 }))
    await vi.waitFor(() => expect(seen.at(-1)?.map((x) => x.id)).toEqual([6, 2, 1]))
    await db.items.bulkDelete([1, 2])
    await vi.waitFor(() => expect(seen.at(-1)?.map((x) => x.id)).toEqual([6, 0, 3]))
    expect(seen.every((list) => list.length === 3)).toBe(true)
    await db.items.bulkPut(Array.from({ length: 70 }, (_, i) => record(i + 20)))
    await vi.waitFor(() => expect(seen.at(-1)?.[0].id).toBe(89))
    expect(spy).toHaveBeenCalledTimes(4)
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('reactive range changes, missing index components, custom key types and stale mutations', async () => {
  type Entry = { id: Date; category: string; score?: number }
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<Entry>().primaryKey('id').index(['category', 'score']) },
  })
  const r = (n: number, score?: number) => ({ id: new Date(n), category: 'a', score })
  const q = db.items.where({ category: 'a' }).orderBy('score')
  const seen = live(q)
  const observer = vi.fn()
  const sub = seen.subscribe({ next: observer })
  try {
    await vi.waitFor(() => expect(observer).toHaveBeenCalledTimes(1))
    await db.items.put(r(1))
    await db.items.put(r(2, NaN))
    expect(observer).toHaveBeenCalledTimes(1)
    await db.items.bulkPut([r(1, 1), r(2, 1), r(3, 2)])
    expect(seen.getSnapshot().data).toEqual(await q.toArray())
    await db.items.delete(new Date(1))
    expect(seen.getSnapshot().data).toEqual([r(2, 1), r(3, 2)])
    await db.items.update(new Date(3), (row) => ({ ...row, score: undefined }))
    expect(seen.getSnapshot().data).toEqual([r(2, 1)])
    expect(queryKey(db.items.where({ id: new Date(1) }))).not.toBe(
      queryKey(db.items.where({ id: new Date(2) })),
    )
    const binary = database('keys', {
      version: 1,
      tables: { data: table<{ id: IDBValidKey }>().primaryKey('id') },
    })
    expect(queryKey(binary.data.where({ id: new Uint8Array([1, 2]) }))).toBe(
      queryKey(binary.data.where({ id: new Uint8Array([1, 2]).buffer })),
    )
  } finally {
    sub.unsubscribe()
    db.close()
  }
  const m = mutation(async (value: Promise<number>) => value)
  let resolve!: (n: number) => void, reject!: (e: Error) => void
  const first = m.mutate(
    new Promise((r) => {
      resolve = r
    }),
  )
  const second = m.mutate(
    new Promise((_, r) => {
      reject = r
    }),
  )
  await m.mutate(Promise.resolve(3))
  resolve(1)
  reject(Error('obsolete'))
  await expect(first).resolves.toBe(1)
  await expect(second).rejects.toThrow('obsolete')
  expect(m.getStatus()).toEqual({ data: 3, loading: false })
})

test('reconciling dropped messages and external writes without subscriptions leaking', async () => {
  const db = make(),
    reports: string[] = []
  db.diagnostics.add((e) => reports.push(e.detail))
  const q = live(db.items)
  const update = vi.fn()
  const one = q.subscribe(update),
    two = db.observe(() => {})
  const peer = database(db.name, db.options),
    off = peer.observe(() => {})
  const channel = new BroadcastChannel('quark:' + db.name)
  try {
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    channel.postMessage({ revision: 3, changes: [], external: true, sender: 'remote' })
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    channel.postMessage({ revision: 3, changes: [], external: true, sender: 'remote' })
    channel.postMessage({
      revision: 4,
      changes: [{ table: 'items' }],
      external: true,
      sender: 'remote',
    })
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(3))
    expect(reports.some((e) => e.includes('missed commit'))).toBe(true)
    expect(reports.some((e) => e.includes('remote commit'))).toBe(true)
    db.refresh()
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(4))
  } finally {
    one.unsubscribe()
    two()
    off()
    channel.close()
    db.close()
    peer.close()
  }
  db.refresh()
  vi.stubGlobal('BroadcastChannel', undefined)
  const unsub = db.observe(update)
  try {
    db.refresh('items')
    expect(update).toHaveBeenCalledTimes(5)
  } finally {
    unsub()
    vi.unstubAllGlobals()
  }
})

test('a fast first batch cannot permanently disable frame-limited scheduling', async () => {
  vi.stubGlobal('document', {})
  let now = 0,
    gap = 1
  const db = make(),
    timer = vi.spyOn(performance, 'now').mockImplementation(() => (now += gap))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    await db.items.bulkPut([record(1), record(2)])
    gap = 16
    await db.items.put(record(3))
    gap = 1
    await db.items.put(record(4))
    gap = 16
    await db.items.update(1, (r) => ({ ...r, score: 17 }))
    expect(cursor).not.toHaveBeenCalled()
    await db.items.put(record(5))
    await db.items.update(1, (r) => ({ ...r, score: r.score + 1 }))
    expect(cursor).toHaveBeenCalledWith(1)
    expect((await db.items.get(1))?.score).toBe(18)
    expect(await db.metadata('revision')).toBe(6)
  } finally {
    cursor.mockRestore()
    timer.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})

test('a fast dispatcher stops probing even after one isolated slow pair', async () => {
  vi.stubGlobal('document', {})
  let now = 0,
    gap = 1
  const db = make(),
    timer = vi.spyOn(performance, 'now').mockImplementation(() => (now += gap))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    for (let i = 0; i < 8; i++) {
      gap = i === 2 ? 12 : 1
      await db.items.put(record(i))
    }
    gap = 16
    await db.items.put(record(9))
    await db.items.put(record(10))
    await db.items.update(1, (r) => ({ ...r, score: 55 }))
    expect(cursor).not.toHaveBeenCalled()
    expect((await db.items.get(1))?.score).toBe(55)
  } finally {
    cursor.mockRestore()
    timer.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})

// The clock only moves when a test says so: on every reading for a page that delivers one
// event per frame, or from a hook for a page that is merely busy between two events.
function page(step = 0) {
  vi.stubGlobal('document', {})
  const clock = { now: 0, step }
  const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock.now += clock.step))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  // Requests for key 0 are the checks of the scheduler: one that waits for an earlier answer,
  // then three that are timed. A late one stands for a long task on the page.
  const getKey = IDBObjectStore.prototype.getKey,
    late = new Map<number, number>()
  let asked = 0
  const probes = vi.spyOn(IDBObjectStore.prototype, 'getKey').mockImplementation(function (
    this: IDBObjectStore,
    key: IDBValidKey | IDBKeyRange,
  ) {
    const request = getKey.call(this, key)
    const ms = key === 0 && late.get(++asked)
    if (ms) request.addEventListener('success', () => (clock.now += ms))
    return request
  })
  const restores = [
    () => vi.unstubAllGlobals(),
    () => timer.mockRestore(),
    () => cursor.mockRestore(),
    () => probes.mockRestore(),
  ]
  return {
    clock,
    cursor,
    late,
    checks: () => asked,
    // How many results had arrived when each request to the table was issued. A stalled
    // request is followed by a long task before the next result arrives.
    trace(method: 'put' | 'get', stall?: Map<number, number>) {
      const native = IDBObjectStore.prototype[method] as (...args: unknown[]) => IDBRequest
      const issued: number[] = []
      let delivered = 0
      const spy = vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (
        this: IDBObjectStore,
        ...args: unknown[]
      ) {
        const request = native.apply(this, args)
        if (this.name === 'items') {
          const ms = stall?.get(issued.length)
          issued.push(delivered)
          request.addEventListener('success', () => {
            delivered++
            if (ms) clock.now += ms
          })
        }
        return request
      } as never)
      restores.push(() => spy.mockRestore())
      return issued
    },
    restore() {
      for (const restore of restores.reverse()) restore()
    },
  }
}
function reported(db: ReturnType<typeof make>) {
  const modes: string[] = []
  db.diagnostics.add((e) => e.type === 'schedule' && modes.push(e.detail))
  return modes
}
const bump = (r: Item) => ({ ...r, score: r.score + 1 })

test('slow gaps caused by work between events do not switch a page to chained requests', async () => {
  const p = page(),
    db = make(),
    modes = reported(db)
  // A hook that outlasts a frame, as replication does with large documents on a slow device.
  db.hooks.add(() => {
    p.clock.now += 20
  })
  try {
    await db.items.bulkPut([record(1), record(2), record(3)])
    expect(p.checks()).toBe(0)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(4)
    expect(p.cursor).not.toHaveBeenCalled()
    // The answer holds for a while. Later writes neither ask again nor keep measuring.
    await db.items.bulkPut([record(4), record(5), record(6)])
    await db.items.update(1, bump)
    expect(p.checks()).toBe(4)
    expect(p.cursor).not.toHaveBeenCalled()
    expect(modes).toEqual([])
    expect((await db.items.get(1))?.score).toBe(3)
    expect(await db.metadata('revision')).toBe(4)
  } finally {
    p.restore()
    db.close()
  }
})

test('one slow gap among the first six never asks for a check', async () => {
  const p = page(),
    db = make()
  try {
    for (const step of [0, 16, 0, 0, 0, 0]) {
      p.clock.step = step
      await db.items.put(record(step ? 1 : 2))
    }
    // The six watched gaps are used up. A page that passed them is not measured again.
    p.clock.step = 16
    await db.items.update(1, bump)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(0)
    expect(p.cursor).not.toHaveBeenCalled()
    expect((await db.items.get(1))?.score).toBe(3)
  } finally {
    p.restore()
    db.close()
  }
})

test('two slow gaps ask for a check even with a fast one between them', async () => {
  const p = page(),
    db = make()
  try {
    // A busy page can deliver two results together and the next one a frame later.
    for (const step of [16, 0, 16]) {
      p.clock.step = step
      await db.items.put(record(step ? 1 : 2))
    }
    expect(p.checks()).toBe(0)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(4)
    expect(p.cursor).toHaveBeenCalledWith(1)
    expect((await db.items.get(1))?.score).toBe(2)
  } finally {
    p.restore()
    db.close()
  }
})

test('a frame-limited page confirms the suspicion, reports each switch and can switch back', async () => {
  const p = page(16),
    db = make(),
    modes = reported(db)
  try {
    await db.items.put(record(1))
    await db.items.put(record(2))
    expect(p.checks()).toBe(0)
    expect(modes).toEqual([])
    await db.items.update(1, bump)
    expect(p.checks()).toBe(4)
    expect(p.cursor).toHaveBeenCalledTimes(1)
    expect(modes).toEqual(['serial'])
    // Within ten seconds the answer stands without another check.
    p.clock.now += 9000
    await db.items.update(1, bump)
    expect(p.checks()).toBe(4)
    expect(p.cursor).toHaveBeenCalledTimes(2)
    // Events stop arriving a frame apart. The next check notices.
    p.clock.step = 0
    p.clock.now += 1000
    await db.items.update(1, bump)
    expect(p.checks()).toBe(8)
    expect(p.cursor).toHaveBeenCalledTimes(2)
    expect(modes).toEqual(['serial', 'pipelined'])
    // Had that been a mistake, the very next gaps would say so without waiting.
    p.clock.step = 16
    await db.items.put(record(3))
    await db.items.put(record(4))
    await db.items.update(1, bump)
    expect(p.checks()).toBe(12)
    expect(p.cursor).toHaveBeenCalledTimes(3)
    expect(modes).toEqual(['serial', 'pipelined', 'serial'])
    expect((await db.items.get(1))?.score).toBe(5)
    expect(await db.metadata('revision')).toBe(8)
  } finally {
    p.restore()
    db.close()
  }
})

test('a page cleared by a check is asked again a second later, whatever its gaps look like', async () => {
  const p = page(),
    db = make()
  const busy = () => {
    p.clock.now += 20
  }
  db.hooks.add(busy)
  try {
    await db.items.bulkPut([record(1), record(2), record(3)])
    await db.items.update(1, bump)
    expect(p.checks()).toBe(4)
    db.hooks.delete(busy)
    p.clock.step = 16
    p.clock.now += 500
    await db.items.put(record(4))
    await db.items.put(record(5))
    await db.items.update(1, bump)
    // Still inside the pause: nothing is measured and nothing is asked.
    expect(p.checks()).toBe(4)
    expect(p.cursor).not.toHaveBeenCalled()
    p.clock.now += 500
    await db.items.put(record(6))
    await db.items.update(1, bump)
    expect(p.checks()).toBe(8)
    expect(p.cursor).toHaveBeenCalledWith(1)
    expect((await db.items.get(1))?.score).toBe(4)
  } finally {
    p.restore()
    db.close()
  }
})

test('a page that stays busy is asked again half as often each time and keeps its requests', async () => {
  const p = page(),
    db = make()
  db.hooks.add(() => {
    p.clock.now += 20
  })
  const rows = [record(1), record(2), record(3)]
  try {
    let checks = 0
    for (const pause of [1000, 2000, 4000, 8000, 10000, 10000]) {
      await db.items.bulkPut(rows)
      await db.items.update(1, bump)
      expect(p.checks()).toBe((checks += 4))
      // The hook keeps the clock moving, so look halfway through the pause and after it.
      p.clock.now += pause / 2
      await db.items.bulkPut(rows)
      await db.items.update(1, bump)
      expect(p.checks()).toBe(checks)
      p.clock.now += pause / 2
    }
    expect(p.cursor).not.toHaveBeenCalled()
  } finally {
    p.restore()
    db.close()
  }
})

test('transactions queued behind a check wait for its answer with one request each', async () => {
  const p = page(16),
    db = make()
  try {
    await db.items.put(record(1))
    await db.items.put(record(2))
    await Promise.all([3, 4, 5, 6, 7].map((id) => db.items.put(record(id))))
    expect(p.checks()).toBe(5 + 3)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(8)
    expect(p.cursor).toHaveBeenCalledWith(1)
    expect(await db.items.count()).toBe(7)
    expect(await db.metadata('revision')).toBe(8)
  } finally {
    p.restore()
    db.close()
  }
})

// A transaction with a callback never puts a check ahead of the callback's requests. The results
// of a check are events of that transaction, and a browser can resume a wait on something else
// inside one of them, where it passes for a wait on the transaction. order() lists the writes to
// the table and the requests for key 0 as they are issued. wait() settles one microtask after
// the next request for key 0, away from the transaction: until another result arrives the
// transaction takes no request, as after a timer. fake-indexeddb keeps a transaction active
// between events, so the helper refuses those requests itself.
function order() {
  const proto = IDBObjectStore.prototype,
    getKey = proto.getKey,
    put = proto.put,
    issued: string[] = []
  let outside = false,
    release: (() => void) | undefined
  const refuse = () => {
    if (outside) throw new DOMException('Inactive', 'TransactionInactiveError')
  }
  proto.getKey = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
    refuse()
    const request = getKey.call(this, key)
    if (key === 0) issued.push('key')
    request.addEventListener('success', () => (outside = false))
    const go = release
    release = undefined
    if (go)
      queueMicrotask(() => {
        outside = true
        go()
      })
    return request
  }
  proto.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    refuse()
    if (this.name === 'items') issued.push('put')
    return put.apply(this, args)
  }
  return {
    issued,
    wait: () => new Promise<void>((resolve) => (release = resolve)),
    // An aborted transaction delivers no result. Later operations start in tasks of their own.
    back: () => (outside = false),
    restore() {
      proto.getKey = getKey
      proto.put = put
    },
  }
}

test.each(['in flight', 'before write', 'unawaited', 'return', 'reject'])(
  'a callback that waited elsewhere while a check is due is refused before the check is sent (%s)',
  async (phase) => {
    const p = page(16),
      db = make(),
      o = order(),
      observer = vi.fn()
    const stop = db.observe(observer)
    const writes = phase === 'in flight' || phase === 'unawaited'
    try {
      await db.items.put(record(1))
      await db.items.put(record(2))
      expect(p.checks()).toBe(0)
      observer.mockClear()
      o.issued.length = 0
      await expect(
        db.transaction(['items'], async (tx) => {
          if (writes) tx.items.put(record(3))
          await o.wait()
          if (phase === 'reject') throw Error('foreign rejection')
          if (phase === 'in flight' || phase === 'before write') await tx.items.put(record(4))
          return 1
        }),
      ).rejects.toThrow(/idle.*await tx/)
      o.back()
      // The callback's write went out first. The one request for key 0 asked whether the
      // callback was still with its transaction. Nothing was written.
      expect(o.issued).toEqual(writes ? ['put', 'key'] : ['key'])
      expect(await db.items.count()).toBe(2)
      expect(await db.metadata('revision')).toBe(2)
      expect(observer).not.toHaveBeenCalled()
      // The page gets its answer from the next operation.
      await db.items.update(1, bump)
      expect(p.checks()).toBe(5)
      expect(p.cursor).toHaveBeenCalledWith(1)
    } finally {
      stop()
      o.restore()
      p.restore()
      db.close()
    }
  },
)

test('a transaction with a callback answers a pending check once the callback has settled', async () => {
  const p = page(16),
    db = make(),
    modes = reported(db),
    o = order(),
    error = Error('callback failed')
  try {
    await db.items.put(record(1))
    await db.items.put(record(2))
    o.issued.length = 0
    let seen = -1
    expect(
      await db.transaction(['items'], async (tx) => {
        tx.items.put(record(3))
        await null
        const key = await tx.items.put(record(4))
        seen = p.checks()
        return key
      }),
    ).toBe(4)
    // Both writes had their results before anything was asked. The four requests of the check
    // followed the callback, after the requests that ask whether it is still there.
    expect(seen).toBe(0)
    expect(o.issued.join(' ')).toMatch(/^put put( key){4,6}$/)
    expect(modes).toEqual([])
    let asked = p.checks()
    await db.items.update(1, bump)
    expect(p.checks()).toBe(asked)
    expect(p.cursor).toHaveBeenCalledTimes(1)
    expect(modes).toEqual(['serial'])
    // A read inside a callback does not ask either. It uses the answer the page has.
    p.clock.now += 1e4
    const issued = p.trace('get')
    expect(
      await db.transaction(
        ['items'],
        async (tx) => {
          const rows = await tx.items.getMany([4, 1, 9])
          seen = p.checks()
          return rows.map((row) => row?.id)
        },
        { mode: 'readonly' },
      ),
    ).toEqual([4, 1, undefined])
    expect(seen).toBe(asked)
    expect(issued).toEqual([0, 1, 2])
    expect(p.checks()).toBeGreaterThanOrEqual(asked + 4)
    // A callback that fails sends no check. The next operation does.
    p.clock.now += 1e4
    asked = p.checks()
    await expect(
      db.transaction(['items'], async (tx) => {
        tx.items.put(record(5))
        throw error
      }),
    ).rejects.toBe(error)
    expect(p.checks()).toBeLessThan(asked + 4)
    asked = p.checks()
    await db.items.update(1, bump)
    expect(p.checks()).toBe(asked + 4)
    expect(modes).toEqual(['serial'])
    expect((await db.items.toArray()).map((r) => r.id)).toEqual([1, 2, 3, 4])
    expect(await db.metadata('revision')).toBe(5)
  } finally {
    o.restore()
    p.restore()
    db.close()
  }
})

test('a transaction with a callback chains its requests while a suspicion has no answer', async () => {
  const p = page(),
    db = make(),
    modes = reported(db)
  const busy = () => {
    p.clock.now += 20
  }
  db.hooks.add(busy)
  try {
    // Work between events looks like a slow page until a check says otherwise.
    await db.items.bulkPut([record(1), record(2), record(3)])
    db.hooks.delete(busy)
    expect(p.checks()).toBe(0)
    let seen = -1
    const once = () =>
      db.transaction(['items'], async (tx) => {
        await tx.items.update(1, bump)
        seen = p.checks()
      })
    await once()
    // Chained: an update reads and writes through one cursor. Nothing was asked before it.
    expect(seen).toBe(0)
    expect(p.cursor).toHaveBeenCalledTimes(1)
    // The check followed the callback and cleared the page. The next callback is not chained
    // and only asks whether it is still there.
    const asked = p.checks()
    expect(asked).toBeGreaterThanOrEqual(4)
    await once()
    expect(p.checks()).toBeLessThan(asked + 4)
    expect(p.cursor).toHaveBeenCalledTimes(1)
    expect(modes).toEqual([])
    expect((await db.items.get(1))?.score).toBe(3)
    expect(await db.metadata('revision')).toBe(3)
  } finally {
    p.restore()
    db.close()
  }
})

test.each([
  ['busy', false],
  ['frame-limited', true],
])('a large first batch on a %s page asks before it sends the rest', async (_, limited) => {
  const p = page(limited ? 16 : 0),
    db = make()
  if (!limited)
    db.hooks.add(() => {
      p.clock.now += 20
    })
  const rows = Array.from({ length: 20 }, (_, id) => record(id))
  try {
    const issued = p.trace('put')
    await db.items.bulkPut(rows)
    expect(p.checks()).toBe(4)
    expect(issued.slice(0, 6)).toEqual(Array(6).fill(0))
    expect(issued.slice(6)).toEqual(limited ? rows.slice(6).map((r) => r.id) : Array(14).fill(6))
    expect(await db.items.toArray()).toEqual(rows)
    expect(await db.metadata('revision')).toBe(1)
  } finally {
    p.restore()
    db.close()
  }
})

test('a sparse read settles a pending suspicion before choosing how to read', async () => {
  const p = page(16),
    db = make()
  try {
    await db.items.bulkPut([record(1), record(5), record(9)])
    expect(p.checks()).toBe(0)
    const issued = p.trace('get')
    expect(await db.items.getMany([9, 1, 4])).toEqual([record(9), record(1), undefined])
    expect(p.checks()).toBe(4)
    expect(issued).toEqual([0, 1, 2])
    await expect(db.items.getMany([1, NaN])).rejects.toThrow(/items.*NaN/)
  } finally {
    p.restore()
    db.close()
  }
})

test('an invalid key met after a check still rejects a sparse read', async () => {
  const p = page(),
    db = make()
  const busy = () => {
    p.clock.now += 20
  }
  db.hooks.add(busy)
  try {
    await db.items.bulkPut([record(1), record(2), record(3)])
    db.hooks.delete(busy)
    await expect(db.items.getMany([1, NaN])).rejects.toMatchObject({ name: 'DataError' })
    expect(p.checks()).toBe(4)
    expect(await db.items.getMany([3, 1])).toEqual([record(3), record(1)])
  } finally {
    p.restore()
    db.close()
  }
})

test('serial: true chains requests without a page and serial: false never measures one', async () => {
  const forced = database(crypto.randomUUID(), { version: 1, tables: { items }, serial: true })
  const p = page(16)
  vi.unstubAllGlobals()
  const modes = reported(forced as never)
  const rows = Array.from({ length: 12 }, (_, id) => record(id))
  const never = database(crypto.randomUUID(), { version: 1, tables: { items }, serial: false })
  try {
    const puts = p.trace('put')
    await forced.items.bulkPut(rows)
    expect(puts).toEqual(rows.map((r) => r.id))
    expect(await forced.items.update(3, { score: 30 })).toEqual(record(3, 30))
    expect(p.cursor).toHaveBeenCalledWith(3)
    const gets = p.trace('get')
    expect(await forced.items.getMany([9, 2, 40])).toEqual([record(9), record(2), undefined])
    expect(gets).toEqual([0, 1, 2])
    expect(modes).toEqual(['serial'])
    expect(await forced.metadata('revision')).toBe(2)

    vi.stubGlobal('document', {})
    p.cursor.mockClear()
    puts.length = gets.length = 0
    await never.items.put(record(1))
    await never.items.put(record(2))
    await never.items.bulkPut(rows)
    await never.items.update(1, bump)
    expect(await never.items.getMany([9, 2, 40])).toEqual([record(9), record(2), undefined])
    expect(puts.slice(2, 14)).toEqual(Array(12).fill(puts[2]))
    expect(gets.slice(-3)).toEqual(Array(3).fill(gets.at(-3)))
    expect(p.cursor).not.toHaveBeenCalled()
    expect(p.checks()).toBe(0)
  } finally {
    p.restore()
    forced.close()
    never.close()
  }
})

// Requests 2, 3 and 4 are the timed ones of the first round and 5, 6 and 7 those of the second.
test.each([
  // A late first result or one slow gap says too little. The second round finds a quiet page.
  [[2], false, 7],
  [[3], false, 7],
  [[4], false, 7],
  // Both gaps a frame long: one result per frame, whenever the first one came.
  [[3, 4], true, 4],
  [[2, 3, 4], true, 4],
  // Two results of a frame-limited page arrived together. The second round shows the frames.
  [[3, 6, 7], true, 7],
  [[2, 4, 5, 6, 7], true, 7],
  // Two rounds without an answer leave the page as it was.
  [[3, 6], false, 7],
  [[4, 5], false, 7],
  [[2, 3, 7], false, 7],
])(
  'late check requests %j make the page frame-limited: %s, after %i requests',
  async (requests, limited, asked) => {
    const p = page(),
      db = make()
    const busy = () => {
      p.clock.now += 20
    }
    db.hooks.add(busy)
    try {
      await db.items.bulkPut([record(1), record(2), record(3)])
      db.hooks.delete(busy)
      // A long task comes right before the result of each of these requests.
      for (const request of requests) p.late.set(request, 20)
      await db.items.update(1, bump)
      expect(p.checks()).toBe(asked)
      expect(p.cursor.mock.calls.length).toBe(limited ? 1 : 0)
      expect((await db.items.get(1))?.score).toBe(2)
    } finally {
      p.restore()
      db.close()
    }
  },
)

test('a first check without an answer on a frame-limited page is repeated a second later', async () => {
  const p = page(16),
    db = make()
  try {
    await db.items.put(record(1))
    await db.items.put(record(2))
    // Two of the three timed results arrive together, in the first round and in the second.
    p.late.set(3, -16)
    p.late.set(6, -16)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(7)
    // Slow gaps inside the pause cannot bring the next check forward.
    await db.items.update(1, bump)
    await db.items.update(1, bump)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(7)
    expect(p.cursor).not.toHaveBeenCalled()
    p.clock.now += 1000
    await db.items.update(1, bump)
    expect(p.checks()).toBe(11)
    expect(p.cursor).toHaveBeenCalledWith(1)
    expect((await db.items.get(1))?.score).toBe(6)
  } finally {
    p.restore()
    db.close()
  }
})

test.each([
  ['gives no answer', true],
  ['answers at once every time', false],
])(
  'a page that %s is asked after one, two, four and eight seconds, then every ten',
  async (_, unclear) => {
    const p = page(),
      db = make()
    const busy = () => {
      p.clock.now += 20
    }
    db.hooks.add(busy)
    try {
      await db.items.bulkPut([record(1), record(2), record(3)])
      db.hooks.delete(busy)
      let asked = 0
      for (const pause of [1000, 2000, 4000, 8000, 10000, 10000]) {
        // One gap of every round is a long task away from the other. Only the first check
        // of a page asks twice.
        if (unclear) p.late.set(asked + 3, 20)
        if (unclear && !asked) p.late.set(6, 20)
        await db.items.update(1, bump)
        expect(p.checks()).toBe((asked += unclear && !asked ? 7 : 4))
        p.clock.now += pause - 1
        await db.items.update(1, bump)
        expect(p.checks()).toBe(asked)
        p.clock.now++
      }
      expect(p.cursor).not.toHaveBeenCalled()
      expect((await db.items.get(1))?.score).toBe(13)
    } finally {
      p.restore()
      db.close()
    }
  },
)

test('chaining stops only when a later check finds every result prompt', async () => {
  const p = page(16),
    db = make()
  try {
    await db.items.put(record(1))
    await db.items.put(record(2))
    await db.items.update(1, bump)
    expect(p.cursor).toHaveBeenCalledTimes(1)
    // One gap of the next check is still a frame long. That keeps the answer for ten more seconds.
    p.clock.step = 0
    p.late.set(7, 20)
    p.clock.now += 10000
    await db.items.update(1, bump)
    expect(p.checks()).toBe(8)
    expect(p.cursor).toHaveBeenCalledTimes(2)
    p.clock.now += 9999
    await db.items.update(1, bump)
    expect(p.checks()).toBe(8)
    expect(p.cursor).toHaveBeenCalledTimes(3)
    // So does a first result that arrives late, with no gap after it.
    p.late.set(10, 20)
    p.clock.now++
    await db.items.update(1, bump)
    expect(p.checks()).toBe(12)
    expect(p.cursor).toHaveBeenCalledTimes(4)
    p.clock.now += 10000
    await db.items.update(1, bump)
    expect(p.checks()).toBe(16)
    expect(p.cursor).toHaveBeenCalledTimes(4)
    expect((await db.items.get(1))?.score).toBe(6)
  } finally {
    p.restore()
    db.close()
  }
})

test('the requests of a check that is due are not counted as gaps of the page', async () => {
  const p = page(16),
    db = make()
  try {
    await db.items.bulkPut([1, 3, 5, 7, 9].map((id) => record(id)))
    await db.items.update(1, bump)
    expect(p.cursor).toHaveBeenCalledTimes(1)
    // Chaining stops, which lets the page watch six more gaps. Nothing happens for ten seconds.
    p.clock.step = 0
    p.clock.now += 10000
    await db.items.update(1, bump)
    expect(p.checks()).toBe(8)
    p.clock.now += 10000
    // The check of this read has one slow gap and the read itself another. Counted
    // together they would be the two slow gaps that ask for a check at once.
    p.late.set(11, 20)
    p.trace('get', new Map([[0, 20]]))
    expect((await db.items.getMany([9, 1, 5, 3, 7])).map((r) => r?.id)).toEqual([9, 1, 5, 3, 7])
    expect(p.checks()).toBe(12)
    await db.items.update(1, bump)
    expect(p.checks()).toBe(12)
    expect(p.cursor).toHaveBeenCalledTimes(1)
  } finally {
    p.restore()
    db.close()
  }
})

test('a callback in WebKit reads the revision with its second request, or last on a slow page', async () => {
  vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' })
  const db = make()
  const connection = await db.open()
  const proto = IDBObjectStore.prototype
  const requests: string[] = []
  const spies = (['get', 'put', 'getKey'] as const).map((method) => {
    const native = proto[method]
    return vi.spyOn(proto, method).mockImplementation(function (
      this: IDBObjectStore,
      ...args: unknown[]
    ) {
      const request = Reflect.apply(native, this, args)
      requests.push(this.name === '$quark' ? method + '*' : method)
      return request
    })
  })
  let time = 0,
    gap = 0
  spies.push(vi.spyOn(performance, 'now').mockImplementation(() => (time += gap)) as never)
  const save = async (count: number) => {
    requests.length = 0
    await db.transaction(['items'], async (tx) => {
      for (let id = 1; id <= count; id++) await tx.items.put(record(id))
    })
    return requests.join(' ')
  }
  // Another connection moves the revision, so the next prediction is wrong.
  const elsewhere = (revision: number) =>
    new Promise<void>((resolve) => {
      const tx = connection.transaction('$quark', 'readwrite')
      tx.objectStore('$quark').put(revision, 'revision')
      tx.oncomplete = () => resolve()
    })
  try {
    gap = 1
    expect(await save(1)).toBe('put get* put*')
    expect(await save(3)).toBe('put get* put put put*')
    await elsewhere(10)
    // The revision arrives with the second result. Nothing has to be predicted or corrected.
    expect(await save(3)).toBe('put get* put put put*')
    expect(await db.metadata('revision')).toBe(11)
    await elsewhere(20)
    expect(await save(1)).toBe('put get* put* put*')
    expect(await db.metadata('revision')).toBe(21)
    gap = 20
    expect(await save(1)).toBe('put get* put*')
    expect(await save(3)).toBe('put put put get* put*')
    await elsewhere(30)
    expect(await save(3)).toBe('put put put get* put*')
    expect(await db.metadata('revision')).toBe(31)
  } finally {
    for (const spy of spies) spy.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})
