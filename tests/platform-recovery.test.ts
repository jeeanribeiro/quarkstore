import { afterEach, expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { backup, restore } from '../packages/db/src/migrate'
import { live, mutation } from '../packages/reactive/src/index'

type Row = { id: number; n?: number; value?: unknown }
const make = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: { rows: table<Row>().primaryKey('id').index('n') },
  })
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))
// Collect what the library reports as uncaught. A browser shows it in the error event.
function uncaught() {
  const errors: string[] = [],
    native = queueMicrotask
  vi.stubGlobal('queueMicrotask', (fn: () => void) =>
    native(() => {
      try {
        fn()
      } catch (e) {
        errors.push(String(e))
      }
    }),
  )
  return errors
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('every kind of operation opens the database again after its handle was closed', async () => {
  const db = make()
  await db.rows.bulkPut([
    { id: 1, n: 1 },
    { id: 2, n: 1 },
  ])
  const revision = await db.metadata('revision')
  const operations: Record<string, () => PromiseLike<unknown>> = {
    get: () => db.rows.get(1),
    getMany: () => db.rows.getMany([2, 1]),
    query: () => db.rows.where({ n: 1 }).count(),
    metadata: () => db.metadata('revision'),
    readonly: () => db.transaction(['rows'], (tx) => tx.rows.get(2), { mode: 'readonly' }),
    put: () => db.rows.put({ id: 3 }),
    update: () => db.rows.update(3, { n: 3 }),
    transaction: () =>
      db.transaction(['rows'], async (tx) => {
        await tx.rows.put({ id: 4 })
        return tx.rows.count()
      }),
  }
  const results: Record<string, unknown> = {}
  for (const [name, run] of Object.entries(operations)) {
    ;(await db.open()).close()
    results[name] = await run()
  }
  expect(results).toEqual({
    get: { id: 1, n: 1 },
    getMany: [
      { id: 2, n: 1 },
      { id: 1, n: 1 },
    ],
    query: 2,
    metadata: revision,
    readonly: { id: 2, n: 1 },
    put: 3,
    update: { id: 3, n: 3 },
    transaction: 4,
  })
  db.close()
})

test('operations that meet the same closed handle share one new connection', async () => {
  const db = make()
  await db.rows.put({ id: 1 })
  const open = vi.spyOn(indexedDB, 'open')
  ;(await db.open()).close()
  const events: number[] = []
  db.observe((commit) => events.push(commit.revision))
  const work = [
    db.rows.get(1),
    db.rows.put({ id: 2 }),
    db.rows.get(2),
    db.transaction(['rows'], async (tx) => tx.rows.count()),
  ]
  expect(await Promise.all(work)).toEqual([{ id: 1 }, 2, { id: 2 }, 2])
  expect(open).toHaveBeenCalledTimes(1)
  // The callback ran once and only the write committed a change.
  expect(events).toEqual([2])
  db.close()
})

test('a database that keeps refusing transactions fails after one new connection', async () => {
  const db = make()
  await db.rows.put({ id: 1 })
  const native = IDBDatabase.prototype.transaction
  const refused = new DOMException('The connection is closing', 'InvalidStateError')
  const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
    throw refused
  })
  const open = vi.spyOn(indexedDB, 'open')
  let settled: unknown
  await expect(db.rows.get(1)).rejects.toBe(refused)
  await expect(
    db.transaction(['rows'], async (tx) => {
      await tx.rows.get(1).catch((e) => (settled = e))
    }),
  ).rejects.toBe(refused)
  await settle()
  expect(settled).toBe(refused)
  // The reopened handle checks the schema with a transaction of its own and fails there.
  expect(open).toHaveBeenCalledTimes(3)
  spy.mockImplementation(native)
  expect(await db.rows.get(1)).toEqual({ id: 1 })
  db.close()
})

test('requests awaited in a callback settle when its transaction cannot start', async () => {
  const db = make()
  const seen: string[] = []
  await expect(
    db.transaction(['rows', 'missing' as 'rows'], async (tx) => {
      try {
        await tx.rows.get(1)
      } catch (e) {
        seen.push((e as Error).name)
      } finally {
        seen.push('finally')
      }
    }),
  ).rejects.toMatchObject({ name: 'NotFoundError' })
  await settle()
  expect(seen).toEqual(['NotFoundError', 'finally'])
  db.close()
})

test('a listener that throws is reported and stops neither the others nor other contexts', async () => {
  const errors = uncaught(),
    db = make(),
    peer = database(db.name, db.options),
    channel = new BroadcastChannel('quark:' + db.name)
  const seen: string[] = []
  const elsewhere = new Promise((resolve) => (channel.onmessage = resolve))
  db.diagnostics.add(({ type }) => {
    if (type === 'commit') throw Error('diagnostics')
  })
  db.observe(() => {
    throw Error('first')
  })
  db.observe(() => seen.push('second'))
  peer.observe(() => seen.push('peer'))
  try {
    expect(await db.rows.put({ id: 1 })).toBe(1)
    await elsewhere
    expect(seen).toEqual(['second', 'peer'])
    expect(errors).toEqual(['Error: diagnostics', 'Error: first'])
  } finally {
    channel.close()
    db.close()
    peer.close()
  }
})

test('live subscribers and mutation observers do not share what one of them throws', async () => {
  const errors = uncaught(),
    db = make()
  await db.rows.put({ id: 1, n: 1 })
  const query = db.rows.where({ n: 1 })
  // An observer can keep its state on itself, like an RxJS subject.
  const observer = {
    seen: [] as unknown[],
    next(rows: Row[]) {
      this.seen.push(rows.length)
    },
    error(e: unknown) {
      this.seen.push(e)
    },
  }
  const bad = live(query).subscribe(() => {
    throw Error('subscriber')
  })
  const good = live(query).subscribe(observer)
  await vi.waitFor(() => expect(observer.seen).toEqual([1]))
  await db.rows.put({ id: 2, n: 1 })
  await vi.waitFor(() => expect(observer.seen).toEqual([1, 2]))
  // The current result reaches a late subscriber at once. It still gets its handle back.
  live(query)
    .subscribe(() => {
      throw Error('late')
    })
    .unsubscribe()
  bad.unsubscribe()
  good.unsubscribe()
  await null
  expect(errors).toEqual(['Error: subscriber', 'Error: subscriber', 'Error: late'])

  errors.length = 0
  const save = mutation(async (id: number) => db.rows.put({ id }))
  const states: unknown[] = []
  save.subscribe(() => {
    throw Error('observer')
  })
  save.subscribe((state) => states.push(state))
  expect(await save.mutate(3)).toBe(3)
  expect(states).toEqual([{ loading: false }, { loading: true }, { data: 3, loading: false }])
  expect(errors).toEqual(Array(3).fill('Error: observer'))
  db.close()
})

test('a live query without an error handler reports its error once', async () => {
  const errors = uncaught(),
    db = make(),
    seen: unknown[] = []
  // This field has no index, so the query cannot run.
  const query = db.rows.where({ value: 1 } as never)
  const silent = live(query).subscribe(() => {}),
    handled = live(query).subscribe({ next: () => {}, error: (e) => seen.push(String(e)) })
  await vi.waitFor(() => expect(seen).toHaveLength(1))
  await db.rows.put({ id: 1 })
  await db.rows.put({ id: 2 })
  await settle(50)
  expect(seen).toEqual([expect.stringContaining('add index value')])
  expect(errors).toEqual(seen)
  silent.unsubscribe()
  handled.unsubscribe()
  db.close()
})

test('a live query reads again after the browser dropped its read', async () => {
  // Without BroadcastChannel a query checks for missed commits every second.
  vi.stubGlobal('BroadcastChannel', undefined)
  const db = make()
  await db.rows.put({ id: 1 })
  const lost = new DOMException('Connection to Indexed Database server lost', 'UnknownError')
  const seen: unknown[] = []
  const read = vi.spyOn(db.rows, 'toArray').mockRejectedValueOnce(lost)
  const stop = live(db.rows).subscribe({
    next: (rows) => seen.push(rows),
    error: (e) => seen.push(e),
  })
  await vi.waitFor(() => expect(seen).toEqual([lost]))
  await vi.waitFor(() => expect(seen).toEqual([lost, [{ id: 1 }]]), 3000)
  expect(read).toHaveBeenCalledTimes(2)
  stop.unsubscribe()
  db.close()
})

// Without BroadcastChannel a query looks for missed commits at an interval. Shorten it so that a
// read takes longer than that.
function slowReads(db: ReturnType<typeof make>) {
  const every = setInterval,
    toArray = db.rows.toArray.bind(db.rows)
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('setInterval', (fn: () => void) => every(fn, 20))
  return vi.spyOn(db.rows, 'toArray').mockImplementation(async (signal) => {
    const rows = await toArray(signal)
    await settle(100)
    signal?.throwIfAborted()
    return rows
  })
}

test('a query recovers from an error even if its reads take longer than the next check', async () => {
  const db = make(),
    seen: unknown[] = []
  await db.rows.put({ id: 1 })
  const read = slowReads(db).mockRejectedValueOnce(Error('lost'))
  const stop = live(db.rows).subscribe({
    next: (rows) => seen.push(rows),
    error: (e) => seen.push(String(e)),
  })
  await vi.waitFor(() => expect(seen).toEqual(['Error: lost', [{ id: 1 }]]), 2000)
  expect(read).toHaveBeenCalledTimes(2)
  stop.unsubscribe()
  db.close()
})

test('a query without BroadcastChannel keeps showing results while another tab keeps writing', async () => {
  const db = make(),
    seen: unknown[] = []
  await db.rows.put({ id: 1, n: 0 })
  slowReads(db)
  const handle = await db.open()
  // A commit of another tab changes the stored revision and nothing else tells this one.
  const write = (n: number) =>
    new Promise((resolve) => {
      const tx = handle.transaction(['rows', '$quark'], 'readwrite')
      tx.objectStore('rows').put({ id: 1, n })
      tx.objectStore('$quark').put(1 + n, 'revision')
      tx.oncomplete = resolve
    })
  const stop = live(db.rows).subscribe({ next: (rows) => seen.push(rows) })
  const start = performance.now()
  let n = 0
  while (seen.length < 2 && performance.now() - start < 1500) {
    await write(++n)
    await settle(10)
  }
  expect(seen.length).toBe(2)
  await vi.waitFor(() => expect(seen.at(-1)).toEqual([{ id: 1, n }]), 2000)
  stop.unsubscribe()
  db.close()
})

test('a backup keeps every supported value exactly and names a row it cannot keep', async () => {
  const source = make(),
    copy = make()
  const sparse = [1, , 3] as unknown[]
  const values: unknown[] = [
    -0,
    [-0, NaN, -Infinity],
    sparse,
    Object.assign(['a'], { index: 2 }),
    // One hole and one named property have the length of a dense array.
    Object.assign([, 'b'] as unknown[], { index: 1 }),
    Array(3),
    [],
    new Date(NaN),
    new Date(5),
    /a+[/]"/giu,
    new Map([[{ id: 1 }, new Set([undefined, null, 1n])]]),
    { nested: [{ deep: [new Uint8Array([1, 2, 3]).subarray(1)] }] },
    new DataView(new ArrayBuffer(2)),
  ]
  const Half = (globalThis as { Float16Array?: Float32ArrayConstructor }).Float16Array
  if (Half) values.push(new Half([0.5, -2]))
  await source.rows.bulkPut(values.map((value, id) => ({ id, value })))
  await restore(copy, backup(source, { chunkSize: 4 }))
  const [before, after] = await Promise.all([source.rows.toArray(), copy.rows.toArray()])
  expect(after).toHaveLength(values.length)
  after.forEach((row, i) => {
    const { value } = row as { value: any },
      expected = before[i].value as any
    if (ArrayBuffer.isView(expected) || expected instanceof Date) {
      expect(value.constructor).toBe(expected.constructor)
      expect(value).toEqual(expected)
    } else expect(value).toStrictEqual(expected)
    if (Array.isArray(expected)) expect(Object.keys(value)).toEqual(Object.keys(expected))
  })

  await source.rows.put({ id: 99, value: [{ cause: new TypeError('kept in a row') }] })
  const failure = await restore(make(), backup(source)).catch((e) => e)
  expect(failure.message).toBe('rows 99: Unsupported export type TypeError')
  source.close()
  copy.close()
})
