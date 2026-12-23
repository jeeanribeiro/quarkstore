import { expect, test } from 'vitest'
import { database, table } from '../packages/db/src/index'

type Item = { id: number; n: number; done: boolean }
const items = table<Item>().primaryKey('id')
const error = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e) => e.message as string,
  )
// Declares the tables again, as an app does after its code changed.
const reopen = async (name: string, version: number, tables: any, options = {}) => {
  const db = database(name, { version, tables, ...options })
  try {
    return await error(db.open())
  } finally {
    db.close()
  }
}

test('every schema error names the difference and the change that solves it', async () => {
  const name = 'workspace-' + crypto.randomUUID()
  expect(await reopen(name, 1, { items: items.index('n') })).toBe('no error')
  // A table or an index that was added without a new version.
  expect(await reopen(name, 1, { items: items.index('n'), tags: items })).toBe(
    `Missing table tags in ${name}. Set version: 2 or higher`,
  )
  expect(await reopen(name, 1, { items: items.index('n').index('done' as never) })).toBe(
    `Missing index items.done in ${name}. Set version: 2 or higher`,
  )
  // Something that was removed or changed. Its data only goes away on request.
  expect(await reopen(name, 1, { items })).toBe(
    "Index items.n exists but is not declared. Set version: 2 or higher and add drop: ['items.n'] to remove it",
  )
  expect(await reopen(name, 2, { items })).toBe(
    "Index items.n exists but is not declared. Add drop: ['items.n'] to remove it",
  )
  expect(await reopen(name, 1, { items: items.index('n', { unique: true }) })).toBe(
    "The options of index items.n changed. Set version: 2 or higher and add drop: ['items.n'] to rebuild it",
  )
  expect(await reopen(name, 2, { tags: items })).toBe(
    "Table items exists but is not declared. Add drop: ['items'] to delete it with its rows",
  )
  const other = { items: table<Item>().primaryKey('n') }
  expect(await reopen(name, 1, other)).toBe(
    "The primary key of items changed. Set version: 2 or higher and add drop: ['items'] to recreate the table without its rows",
  )
  expect(await reopen(name, 2, other)).toBe(
    "The primary key of items changed. Add drop: ['items'] to recreate the table without its rows",
  )
  // None of the attempts changed the stored data, and following the advice works.
  expect(await reopen(name, 1, { items: items.index('n') })).toBe('no error')
  expect(await reopen(name, 2, { items: items.index('n'), tags: items })).toBe('no error')
  expect(await reopen(name, 3, { items, tags: items }, { drop: ['items.n'] })).toBe('no error')
})

test('a database that other code created says so', async () => {
  const name = 'theirs-' + crypto.randomUUID()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 4)
    request.onupgradeneeded = () => request.result.createObjectStore('items', { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result.close())
    request.onerror = () => reject(request.error)
  })
  expect(await reopen(name, 4, { items })).toBe(
    `Missing metadata. Other code created the database ${name}. Set version: 5 or higher`,
  )
  expect(await reopen(name, 5, { items })).toBe('no error')
})

test('invalid keys and callbacks explain what to use instead', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: items.index('n') },
    migrations: { 1: (async () => {}) as never },
  })
  expect(await error(db.open())).toBe('Use a synchronous callback. Await nothing inside it')
  const open = database(crypto.randomUUID(), { version: 1, tables: { items: items.index('n') } })
  const all = open.items as any
  try {
    expect(
      await error(
        open.items
          .scan()
          .where({ done: true } as never)
          .toArray(),
      ),
    ).toBe('items.done: invalid boolean. IndexedDB cannot index booleans. Use 0 and 1 or a string')
    expect(await error(all.where({ n: undefined }).toArray())).toBe('items.n: invalid undefined')
    expect(await error(all.where({ done: 1 }).toArray())).toBe('Call scan() or add index done')
    expect(await error(open.items.put({ id: 1, n: () => 1 } as never))).toContain(
      'items.n cannot be stored. Use plain data instead of functions or reactive proxies.',
    )
    // Firefox and Safari only say that the data does not meet the requirements.
    expect(await error(open.items.put({ n: 1 } as never))).toBe('items.id: invalid undefined')
    expect(await error(open.items.bulkPut([{ id: 5, n: 1, done: true }, { id: null } as never]))).toBe(
      'items.id: invalid null',
    )
    expect(await open.items.count()).toBe(0)
    await open.items.put({ id: 1, n: 1, done: false })
    expect(await error(open.items.update(1, (() => ({ n: 2 })) as never))).toBe(
      'The callback returned a row without id. Return the whole row, such as { ...row, changed: true }',
    )
    expect(await error(all.where({ n: 1 }).updateAll(() => ({ n: 2 })))).toContain('without id')
    expect(await error(all.update(1, (row: Item) => ({ ...row, id: 2 })))).toBe(
      'Cannot change primary key',
    )
    expect(await open.items.get(1)).toEqual({ id: 1, n: 1, done: false })
    expect(await error(open.items.update(1, (async (row: Item) => row) as never))).toBe(
      'Use a synchronous callback. Await nothing inside it',
    )
  } finally {
    open.close()
  }
})
