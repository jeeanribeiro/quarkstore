import { expect, test, vi } from 'vitest'
import { database, table, type Commit } from '../packages/db/src/index'

const orders = table<{ id: number; total: number }>()
  .primaryKey('id', { autoIncrement: true })
  .index('total', { unique: true })
const items = table<{ id: number; orderId: number; sku: string }>()
  .primaryKey('id', { autoIncrement: true })
  .index('orderId')
  .index('sku')
const make = () => database(crypto.randomUUID(), { version: 1, tables: { orders, items } })

test('await generated keys, reads, query chains and writes on one native transaction', async () => {
  const db = make()
  const events: Commit[] = [],
    hooks: IDBTransaction[] = []
  db.hooks.add((tx, change) => {
    hooks.push(tx)
    tx.objectStore('$quark').put(change.table, ['log', hooks.length])
  })
  const stop = db.observe((c) => events.push(c))
  try {
    const result = await db.transaction(['orders', 'items'], async (tx) => {
      const orderId = await tx.orders.add({ total: 10 })
      const pending = tx.items.add({ orderId, sku: 'a' })
      expect(await tx.items.get(1)).toEqual({ id: 1, orderId, sku: 'a' })
      expect(await pending).toBe(1)
      expect(await pending).toBe(1)
      expect(
        await tx.items.bulkPut([
          { orderId, sku: 'b' },
          { orderId, sku: 'c' },
        ]),
      ).toBeUndefined()
      const q = tx.items.where({ orderId }).between('id', 1, 3).orderBy('id', 'desc').limit(2)
      expect(q.explain().index).toBe('orderId')
      expect((await q.first())?.sku).toBe('c')
      expect((await q.page()).rows).toEqual(await q.toArray())
      expect(await q.count()).toBe(2)
      expect(await tx.items.startsWith('sku', 'a').scan().count()).toBe(1)
      expect(await tx.items.anyOf('sku', ['a', 'b']).updateAll({ sku: 'd' })).toBe(2)
      expect(await tx.items.where({ sku: 'd' }).deleteAll()).toBe(2)
      expect(await tx.items.has(1)).toBe(false)
      expect(await tx.items.getMany([])).toEqual([])
      expect((await tx.items.getMany([3, 1, 3])).map((r) => r?.id)).toEqual([3, undefined, 3])
      expect(await tx.items.bulkDelete([3])).toBeUndefined()
      expect(await tx.items.clear()).toBeUndefined()
      expect(await tx.orders.update(orderId, { total: 12 })).toEqual({ id: 1, total: 12 })
      expect(
        await tx.orders.update(orderId, (r) => {
          r.total = 99
          return undefined
        }),
      ).toEqual({ id: 1, total: 12 })
      expect(await tx.orders.delete(orderId)).toBeUndefined()
      expect(await tx.orders.put({ id: orderId, total: 5 })).toBe(orderId)
      expect(events).toEqual([])
      return orderId
    })
    expect(result).toBe(1)
    expect(new Set(hooks).size).toBe(1)
    expect(events).toHaveLength(1)
    expect(events[0].revision).toBe(1)
    expect(events[0].changes).toHaveLength(13)
    expect(await db.metadata(['log', 13])).toBe('orders')
  } finally {
    stop()
    db.close()
  }
})

test('sync results and direct thenables settle after commit, with no idle request', async () => {
  const db = make()
  const probe = vi.spyOn(IDBObjectStore.prototype, 'getKey')
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  try {
    let late!: () => PromiseLike<number>, saved!: () => Promise<unknown>
    const number = db.transaction(['orders'], (tx) => {
      late = () => tx.orders.add({ total: 42 })
      saved = () => tx.orders.limit(5).toArray()
      tx.orders.add({ total: 1 })
      tx.orders.add({ total: 2 })
      return 7
    })
    await expect(late()).rejects.toThrow(/ended/)
    expect(await number).toBe(7)
    expect(await db.transaction(['orders'], (tx) => tx.orders.add({ total: 3 }))).toBe(3)
    expect(probe).not.toHaveBeenCalled()
    expect(get.mock.calls.map(([k]) => k)).toEqual(['revision', 'revision'])
    await expect(saved()).rejects.toThrow(/ended/)
    expect(await db.transaction(['orders'], (tx) => tx.orders.update(1, () => undefined))).toEqual({
      id: 1,
      total: 1,
    })
    expect(await db.transaction(['orders'], (tx) => tx.orders.get(2))).toEqual({ id: 2, total: 2 })
    expect(await db.transaction(['orders'], (tx) => tx.orders.bulkPut([]))).toBeUndefined()
    expect(await db.transaction(['orders'], () => Promise.resolve('constant'))).toBe('constant')
    expect(
      await db.transaction(['orders'], async (tx) => {
        const ids = await Promise.all([tx.orders.add({ total: 4 }), tx.orders.add({ total: 5 })])
        return ids
      }),
    ).toEqual([4, 5])
  } finally {
    get.mockRestore()
    probe.mockRestore()
    db.close()
  }
})

test('callback failure, caught request failure and idle waits roll back all scoped work', async () => {
  const db = make(),
    error = Error('callback failed'),
    listener = vi.fn()
  const stop = db.observe(listener)
  try {
    await expect(
      db.transaction(['orders'], async (tx) => {
        await tx.orders.add({ total: 1 })
        throw error
      }),
    ).rejects.toBe(error)
    await expect(
      db.transaction(['orders'], async () => {
        throw error
      }),
    ).rejects.toBe(error)
    const caught = vi.fn()
    await expect(
      db.transaction(['orders'], async (tx) => {
        await tx.orders.add({ total: 1 })
        try {
          await tx.orders.add({ total: 1 })
        } catch (e) {
          caught(e)
          throw error
        }
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    await vi.waitFor(() =>
      expect(caught).toHaveBeenCalledWith(expect.objectContaining({ name: 'ConstraintError' })),
    )
    await expect(
      db.transaction(['orders'], async (tx) => {
        await tx.orders.add({ total: 1 })
        await new Promise((resolve) => setTimeout(resolve, 50))
        await tx.orders.add({ total: 2 })
      }),
    ).rejects.toThrow(/idle.*await tx/)
    expect(await db.orders.count()).toBe(0)
    expect(listener).not.toHaveBeenCalled()
    expect(await db.metadata('revision')).toBeUndefined()
    await expect(
      db.transaction(['orders'], async (tx) => {
        await tx.orders.add({ total: 1 })
        await db.orders.put({ total: 2 })
      }),
    ).rejects.toThrow(/outside/)
    expect(await db.orders.toArray()).toEqual([{ id: 1, total: 2 }])
  } finally {
    stop()
    db.close()
  }
})

test('a readonly snapshot spans tables, excludes writers and never advances the clock', async () => {
  const db = make()
  await db.orders.put({ total: 1 })
  let other!: Promise<number>, late!: () => Promise<boolean>
  const native = vi.spyOn(IDBDatabase.prototype, 'transaction')
  try {
    const result = await db.transaction(
      ['orders', 'items'],
      async (tx) => {
        expect(tx.orders).toHaveProperty('add', undefined)
        expect(tx.items.limit(1)).toHaveProperty('deleteAll', undefined)
        late = () => tx.orders.has(1)
        const row = await tx.orders.get(1)
        other = db.items.put({ sku: 'x', orderId: 1 })
        return [row, await tx.items.count()]
      },
      { mode: 'readonly' },
    )
    expect(result).toEqual([{ id: 1, total: 1 }, 0])
    expect(native.mock.calls[0]).toEqual([['orders', 'items']])
    await other
    await expect(late()).rejects.toThrow(/ended/)
    expect(await db.metadata('revision')).toBe(2)
  } finally {
    native.mockRestore()
    db.close()
  }
})

test('internal connection and notification state never shadows public tables', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      channel: orders,
      connection: orders,
      pending: orders,
      listeners: orders,
      receive: orders,
      broadcast: orders,
    },
  })
  const events = vi.fn(),
    stop = db.observe(events)
  try {
    for (const store of [
      db.channel,
      db.connection,
      db.pending,
      db.listeners,
      db.receive,
      db.broadcast,
    ]) {
      await store.put({ total: 1 })
      expect(await store.count()).toBe(1)
    }
    expect(events).toHaveBeenCalledTimes(6)
    db.close()
    expect(await db.connection.get(1)).toEqual({ id: 1, total: 1 })
  } finally {
    stop()
    db.close()
  }
})

if (false) {
  const db = make()
  const direct: Promise<number> = db.transaction(['orders'], (tx) => tx.orders.add({ total: 4 }))
  const result: Promise<number> = db.transaction(['orders'], async (tx) => {
    // @ts-expect-error only tables in scope
    tx.items.get(2)
    const id: number = await tx.orders.add({ total: 1 })
    // @ts-expect-error update patches exclude the primary key
    tx.orders.update(id, { id })
    // @ts-expect-error a write returns a thenable, not a native promise
    const full: Promise<number> = tx.orders.limit(2).deleteAll()
    void full
    return id
  })
  void [direct, result]
  db.transaction(
    ['orders'],
    (tx) => {
      // @ts-expect-error readonly table
      tx.orders.add({ total: 1 })
      // @ts-expect-error readonly query
      tx.orders.where({ id: 1 }).limit(1).updateAll({ total: 1 })
      return tx.orders.get(1)
    },
    { mode: 'readonly' },
  )
  // @ts-expect-error reserved public name
  database('bad', { version: 1, tables: { transaction: orders } })
}

test('implicit, detached and deferred writes retain results and clone isolation', async () => {
  const db = make()
  const events: Commit[] = []
  const stop = db.observe((c) => events.push(c))
  try {
    expect(await db.transaction(['orders'], ({ orders: { add } }) => add({ total: 10 }))).toBe(1)
    await db.transaction(['orders'], async (tx) => {
      const row = await tx.orders.update(1, { total: 20 })
      row!.total = 99
      expect(await tx.orders.get(1)).toEqual({ id: 1, total: 20 })
    })
    expect(events[1].changes[0].value).toEqual({ id: 1, total: 20 })
    await expect(
      db.transaction(['orders'], async (tx) => {
        await tx.orders.add({ total: 30 })
        throw null
      }),
    ).rejects.toBeNull()
    expect(await db.orders.count()).toBe(1)
  } finally {
    stop()
    db.close()
  }
})

test('saved write results survive a synchronous callback without observers', async () => {
  const db = make()
  try {
    let unchanged!: PromiseLike<{ id: number; total: number } | undefined>
    let first!: PromiseLike<number>, during!: PromiseLike<number>
    await db.transaction(['orders'], (tx) => {
      first = tx.orders.add({ total: 1 })
      unchanged = tx.orders.update(1, (row) => {
        row.total = 2
        during = first.then((key) => key)
        return undefined
      })
    })
    expect(await during).toBe(1)
    expect(await unchanged).toEqual({ id: 1, total: 1 })

    let duplicate!: PromiseLike<number>
    await expect(
      db.transaction(['orders'], (tx) => {
        duplicate = tx.orders.add({ total: 1 })
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    await expect(duplicate).rejects.toMatchObject({ name: 'ConstraintError' })
  } finally {
    db.close()
  }
})

test.each(['after write', 'in flight', 'before write', 'return', 'readonly', 'reject'])(
  'an inactive native transaction aborts even if the idle read is still pending (%s)',
  async (phase) => {
    const db = make()
    await db.open()
    // fake-indexeddb keeps a transaction active between events. Simulate the
    // browser's inactive state until its next request event, without racing a timer.
    let outside = false
    const other = async () => {
      for (let i = 0; i < 8; i++) await null
      outside = true
    }
    const proto = IDBObjectStore.prototype
    const spies = (['getKey', 'get', 'put'] as const).map((method) => {
      const call = proto[method]
      return vi.spyOn(proto, method).mockImplementation(function (
        this: IDBObjectStore,
        ...args: unknown[]
      ) {
        if (outside) throw new DOMException('Inactive', 'TransactionInactiveError')
        const request: IDBRequest = Reflect.apply(call, this, args)
        request.addEventListener('success', () => {
          outside = false
        })
        return request
      })
    })
    const observer = vi.fn()
    const stop = db.observe(observer)
    try {
      const result =
        phase === 'readonly'
          ? db.transaction(
              ['orders'],
              async (tx) => {
                const row = await tx.orders.get(1)
                await other()
                return row
              },
              { mode: 'readonly' },
            )
          : db.transaction(['orders'], async (tx) => {
              if (phase === 'in flight') tx.orders.put({ total: 1 })
              else if (phase !== 'before write') await tx.orders.put({ total: 1 })
              await other()
              if (phase === 'reject') throw Error('foreign rejection')
              if (phase !== 'return') await tx.orders.put({ total: 2 })
              return 1
            })
      await expect(result).rejects.toThrow(/idle.*await tx/)
      outside = false
      expect(await db.orders.count()).toBe(0)
      expect(await db.metadata('revision')).toBeUndefined()
      expect(observer).not.toHaveBeenCalled()
    } finally {
      stop()
      for (const spy of spies) spy.mockRestore()
      db.close()
    }
  },
)

test('each awaited write starts in its issuing microtask without an intervening request', async () => {
  const db = make()
  await db.open()
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  const guard = vi.spyOn(IDBObjectStore.prototype, 'getKey')
  try {
    await db.transaction(['orders'], async (tx) => {
      await tx.orders.put({ total: 0 })
      for (let total = 1; total <= 10; total++) {
        const pending = tx.orders.put({ total })
        expect(put).toHaveBeenCalledTimes(total + 1)
        expect(guard).not.toHaveBeenCalled()
        await pending
      }
    })
    expect(await db.orders.count()).toBe(11)
  } finally {
    put.mockRestore()
    guard.mockRestore()
    db.close()
  }
})

test('a callback costs no request of its own unless it keeps the transaction waiting', async () => {
  for (const serial of [undefined, true]) {
    const db = database(crypto.randomUUID(), { version: 1, tables: { orders, items }, serial })
    await db.open()
    const guard = vi.spyOn(IDBObjectStore.prototype, 'getKey')
    // NaN only asks whether the transaction is active. IndexedDB throws before it sends anything.
    const requests = () => guard.mock.calls.filter(([key]) => !Number.isNaN(key)).length
    try {
      type Scope = Parameters<Parameters<typeof db.transaction<'orders' | 'items'>>[1]>[0]
      const save = async (tx: Scope, total: number) => {
        const orderId = await tx.orders.add({ total })
        await tx.items.add({ orderId, sku: 'a' })
        return orderId
      }
      const ids = await db.transaction(['orders', 'items'], async (tx) => {
        const first = await save(tx, 1)
        const [second, row, count] = await Promise.all([
          save(tx, 2),
          tx.orders.get(first),
          tx.items.where({ orderId: first }).count(),
        ])
        expect([row?.total, count]).toEqual([1, 1])
        await tx.orders.update(second, { total: 3 })
        return [first, second]
      })
      expect(ids).toEqual([1, 2])
      const read = (tx: Pick<Scope, 'orders'>) => tx.orders.toArray()
      expect(
        await db.transaction(['orders'], async (tx) => (await read(tx as never)).map((r) => r.total), {
          mode: 'readonly',
        }),
      ).toEqual([1, 3])
      expect(requests()).toBe(0)
      await db.transaction(['orders'], async (tx) => {
        await tx.orders.put({ total: 4 })
        for (let i = 0; i < 50; i++) await null
        await tx.orders.put({ total: 5 })
      })
      expect(requests()).toBe(1)
      expect(await db.metadata('revision')).toBe(2)
    } finally {
      guard.mockRestore()
      db.close()
    }
  }
})

test('microtask waits, helpers, parallel results and a burst of queued writes stay atomic', async () => {
  const db = make()
  const ready = Promise.resolve(5)
  await db.open()
  const guard = vi.spyOn(IDBObjectStore.prototype, 'getKey')
  try {
    const result = await db.transaction(['orders'], async (tx) => {
      const helper = async (scope: typeof tx) => {
        const key = await scope.orders.add({ total: 1 })
        await scope.orders.update(key, { total: 2 })
        return await scope.orders.get(key)
      }
      expect(await helper(tx)).toEqual({ id: 1, total: 2 })
      for (let i = 0; i < 25; i++) await null
      const all = await Promise.all([tx.orders.put({ total: 3 }), tx.orders.get(1), Promise.resolve(5)])
      expect(await ready).toBe(5)
      await tx.orders.get(2)
      const before = guard.mock.calls.length
      for (let i = 0; i < 100; i++) tx.orders.put({ total: i + 4 })
      await null
      expect(guard.mock.calls.length - before).toBeLessThanOrEqual(1)
      return all
    })
    expect(result).toEqual([2, { id: 1, total: 2 }, 5])
    expect(await db.orders.count()).toBe(102)
    expect(await db.metadata('revision')).toBe(1)
  } finally {
    guard.mockRestore()
    db.close()
  }
})
