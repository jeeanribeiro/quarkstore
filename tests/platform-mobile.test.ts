import { expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'

const items = table<{ id: number; n: number }>().primaryKey('id').index('n', { unique: true })
const make = (name: string = crypto.randomUUID()) => database(name, { version: 1, tables: { items } })

test('alternating local writers share a sender, keep one message per commit and release it', async () => {
  const a = make(),
    b = make(a.name),
    unrelated = make()
  const sent: any[] = []
  const active = new Set<Channel>()
  let opened = 0
  class Channel {
    closed = false
    constructor(readonly name: string) {
      opened++
      active.add(this)
    }
    postMessage(data: unknown) {
      if (this.closed) throw Error('Closed sender')
      sent.push(structuredClone(data))
    }
    close() {
      this.closed = true
      active.delete(this)
    }
  }
  vi.stubGlobal('BroadcastChannel', Channel)
  try {
    await a.items.put({ id: 0, n: 0 })
    for (let n = 1; n <= 16; n++) {
      await b.items.update(0, (r) => ({ ...r, n: r.n + 1 }))
      await a.items.put({ id: 1, n: 100 + n })
    }
    expect(opened).toBe(1)
    expect(sent.map((v) => v.revision)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1))
    for (const v of sent) expect(v.changes).toEqual([{ table: 'items' }])
    a.close()
    await b.items.put({ id: 3, n: 303 })
    await unrelated.items.put({ id: 3, n: 304 })
    await a.items.put({ id: 4, n: 404 })
    await b.items.put({ id: 5, n: 505 })
    expect(sent.slice(-4).map((e) => e.revision)).toEqual([34, 1, 35, 36])
    expect(await b.items.get(0)).toEqual({ id: 0, n: 16 })
    expect(await b.metadata('revision')).toBe(36)
  } finally {
    a.close()
    b.close()
    unrelated.close()
    vi.unstubAllGlobals()
  }
  expect(active.size).toBe(0)
})

test('same-version reopen validates application indexes without locking the revision store', async () => {
  const db = make()
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
  try {
    await db.items.put({ id: 1, n: 9 })
    db.close()
    transaction.mockClear()
    await db.open()
    expect(transaction.mock.calls.map(([s]) => s)).toEqual([['items']])
    expect(await db.items.get(1)).toEqual({ id: 1, n: 9 })
    expect(await db.metadata('revision')).toBe(1)
  } finally {
    transaction.mockRestore()
    db.close()
  }
})

test('delayed dispatch reuses one native read for a chain but checks every write', async () => {
  vi.stubGlobal('document', {})
  let now = 0
  const db = make()
  const timer = vi.spyOn(performance, 'now').mockImplementation(() => (now += 14))
  const cursors = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    await db.items.put({ id: 0, n: 0 })
    await db.items.put({ id: 1, n: 7 })
    await db.transaction(['items'], (t) => {
      for (let i = 0; i < 4; i++) t.items.update(0, (r) => ({ ...r, n: r.n + 1 }))
    })
    expect(cursors).toHaveBeenCalledTimes(1)
    const later = vi.fn()
    await expect(
      db.transaction(['items'], (t) => {
        t.items.update(0, (r) => ({ ...r, n: 5 }))
        t.items.update(0, (r) => ({ ...r, n: 7 }))
        t.items.update(0, later)
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(later).not.toHaveBeenCalled()
    expect(await db.items.get(0)).toEqual({ id: 0, n: 4 })
    expect(await db.metadata('revision')).toBe(3)
  } finally {
    cursors.mockRestore()
    timer.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})

test('after another writer advances the stored revision, avoid repeating a stale tentative put', async () => {
  const db = make()
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put')
  try {
    await db.items.put({ id: 0, n: 0 })
    const handle = await db.open()
    const advance = (v: number) =>
      handle.transaction('$quark', 'readwrite').objectStore('$quark').put(v, 'revision')
    advance(19)
    await db.items.put({ id: 0, n: 1 })
    advance(29)
    spy.mockClear()
    await db.items.put({ id: 0, n: 2 })
    expect(spy.mock.calls.filter(([, k]) => k === 'revision')).toEqual([[30, 'revision']])
    expect(await db.metadata('revision')).toBe(30)
  } finally {
    spy.mockRestore()
    db.close()
  }
})

test('reopen lets the native scope check all names and still rejects replaced tables', async () => {
  const original = make()
  await original.items.put({ id: 1, n: 6 })
  original.close()
  const invalid = database(original.name, { version: 1, tables: { renamed: items } })
  const scope = vi.spyOn(IDBDatabase.prototype, 'transaction')
  try {
    await expect(invalid.open()).rejects.toThrow('Missing table')
    expect(scope.mock.calls.map(([names]) => names)).toEqual([['renamed']])
    expect(await original.items.get(1)).toEqual({ id: 1, n: 6 })
  } finally {
    scope.mockRestore()
    invalid.close()
    original.close()
  }
})

test('removing an index alongside additions requires consent and preserves previous rows', async () => {
  const old = make()
  await old.items.put({ id: 1, n: 1 })
  old.close()
  const tables = { items: table<{ id: number; n: number }>().primaryKey('id').index(['n', 'id']) }
  const denied = database(old.name, { version: 2, tables })
  await expect(denied.open()).rejects.toThrow(
    "Index items.n exists but is not declared. Add drop: ['items.n'] to remove it",
  )
  expect(await old.items.get(1)).toEqual({ id: 1, n: 1 })
  old.close()
  const allowed = database(old.name, { version: 2, tables, drop: ['items.n'] })
  try {
    const db = await allowed.open()
    expect(Array.from(db.transaction('items').objectStore('items').indexNames)).toEqual(['n+id'])
    allowed.close()
    expect(await allowed.items.get(1)).toEqual({ id: 1, n: 1 })
  } finally {
    allowed.close()
  }
})

test('channel prefixes in database names do not alias peers or leak data across contexts', async () => {
  const a = make(),
    b = make('quark:' + a.name),
    peer = make(a.name)
  const local = vi.fn(),
    unrelated = vi.fn()
  const off = peer.observe(local),
    other = b.observe(unrelated)
  try {
    await a.items.put({ id: 1, n: 1 })
    await a.items.update(1, (r) => ({ ...r, n: 2 }))
    expect(local.mock.calls.map(([v]) => v.revision)).toEqual([1, 2])
    expect(unrelated).not.toHaveBeenCalled()
    await b.items.put({ id: 1, n: 9 })
    expect(unrelated).toHaveBeenCalledTimes(1)
    expect(local).toHaveBeenCalledTimes(2)
  } finally {
    off()
    other()
    a.close()
    b.close()
    peer.close()
  }
})
