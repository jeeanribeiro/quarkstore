// What version 2 added or changed, checked on the device against plain JavaScript over the same rows.
import { database, table } from '@quarkstore/db'
import { backup, restore } from '@quarkstore/db/migrate'
import { live } from '@quarkstore/reactive'
import { createSync } from '@quarkstore/sync'
import {
  editBoard,
  fillBoard,
  followMany,
  openBoard,
  readBatches,
  watchBoard,
} from './related-checks.js'

const range = (n, make) => Array.from({ length: n }, (_, i) => make(i))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ids = (rows) => rows.map((row) => row.id)
// Text for any stored value. It tells -0 from 0, holes from undefined and one typed array from another.
function describe(value) {
  if (Object.is(value, -0)) return '-0'
  if (typeof value === 'bigint') return value + 'n'
  if (typeof value === 'string') return JSON.stringify(value)
  if (value === null || typeof value !== 'object') return String(value)
  if (value instanceof Date) return 'Date ' + value.getTime()
  if (value instanceof RegExp) return String(value)
  if (value instanceof Map || value instanceof Set)
    return value.constructor.name + describe(Array.from(value))
  if (ArrayBuffer.isView(value))
    return (
      value.constructor.name +
      '(' +
      new Uint8Array(value.buffer, value.byteOffset, value.byteLength).join() +
      ')'
    )
  const fields = Object.keys(value).map((key) => key + ': ' + describe(value[key]))
  return Array.isArray(value) ? value.length + '[' + fields + ']' : '{' + fields.sort() + '}'
}
function same(name, actual, expected) {
  const [a, b] = [describe(actual), describe(expected)]
  if (a !== b) throw Error(name + ' gave ' + a.slice(0, 160) + ' instead of ' + b.slice(0, 160))
}

async function queries(db) {
  const rows = range(300, (id) => ({
    id,
    kind: 'abc'[id % 3],
    at: (id * 37) % 101,
    title: (id % 2 ? 'Note ' : 'Draft ') + id,
    // Some rows repeat a tag.
    tags: ['t' + (id % 5), 't' + (id % 7)],
    done: id % 4 === 0,
  }))
  await db.notes.bulkPut(rows)
  const newest = (a, b) => b.at - a.at || b.id - a.id
  const plain = (test, order = (a, b) => a.id - b.id) => rows.filter(test).sort(order)
  const c = plain((row) => row.kind === 'c')
  same(
    'anyOf',
    ids(await db.notes.anyOf('kind', ['c', 'a', 'a']).orderBy('at', 'desc').limit(20).toArray()),
    ids(plain((row) => row.kind !== 'b', newest).slice(0, 20)),
  )
  same(
    'startsWith',
    ids(await db.notes.startsWith('title', 'Draft 1').toArray()),
    ids(
      plain(
        (row) => row.title.startsWith('Draft 1'),
        (a, b) => (a.title < b.title ? -1 : 1),
      ),
    ),
  )
  same(
    'array membership',
    ids(await db.notes.anyOf('tags', ['t3', 't1']).orderBy('id').toArray()),
    ids(plain((row) => row.tags.includes('t3') || row.tags.includes('t1'))),
  )
  same(
    'descending keys',
    ids(await db.notes.where({ kind: 'b' }).orderBy('id', 'desc').limit(7).toArray()),
    ids(plain((row) => row.kind === 'b').reverse()).slice(0, 7),
  )
  same(
    'filter',
    ids(
      await db.notes
        .where({ kind: 'a' })
        .orderBy('at', 'desc')
        .filter((row, least) => !row.done && row.at >= least, 50)
        .limit(15)
        .toArray(),
    ),
    ids(plain((row) => row.kind === 'a' && !row.done && row.at >= 50, newest).slice(0, 15)),
  )
  const visited = []
  await db.notes.where({ kind: 'c' }).each((row) => visited.push(row.id))
  same('each', visited, ids(c))
  same(
    'count',
    await db.notes.where({ kind: 'a' }).between('at', 10, 60).count(),
    plain((row) => row.kind === 'a' && row.at >= 10 && row.at <= 60).length,
  )
  const pages = [],
    paged = db.notes.where({ kind: 'a' }).orderBy('at', 'desc').limit(40)
  for (let cursor; ;) {
    const page = await paged.page(cursor)
    pages.push(...ids(page.rows))
    if (!(cursor = page.cursor)) break
  }
  same('pages', pages, ids(plain((row) => row.kind === 'a', newest)))
  const oldest = db.notes.where({ kind: 'c' }).orderBy('at').limit(10)
  same('updateAll', await oldest.updateAll({ title: 'Changed' }), 10)
  same(
    'rows after updateAll',
    ids(await db.notes.where({ title: 'Changed' }).toArray()),
    ids([...c].sort((a, b) => a.at - b.at || a.id - b.id).slice(0, 10)).sort((a, b) => a - b),
  )
  same('deleteAll', await db.notes.where({ kind: 'b' }).limit(5).deleteAll(), 5)
  same('rows after deleteAll', await db.notes.count(), 295)
}

async function callbacks(db) {
  await db.notes.put({ id: 1, kind: 'a', at: 1 })
  let commits = 0
  const stop = db.observe(() => commits++)
  try {
    await db.notes.update(1, () => undefined)
    same(
      'a callback without a result',
      [await db.notes.get(1), commits],
      [{ id: 1, kind: 'a', at: 1 }, 0],
    )
    await db.notes.update(1, { at: 1 })
    same('a patch that repeats the values', commits, 0)
    await db.notes.update(1, { at: 2 })
    same('a patch', [await db.notes.get(1), commits], [{ id: 1, kind: 'a', at: 2 }, 1])
    await db.notes.update(1, () => null)
    same('a callback that returns null', [await db.notes.get(1), commits], [undefined, 2])
  } finally {
    stop()
  }
}

async function transactions(db) {
  const size = async () => [await db.orders.count(), await db.items.count()]
  const id = await db.transaction(['orders', 'items'], async (tx) => {
    const orderId = await tx.orders.add({ total: 10 })
    await tx.items.add({ orderId })
    await tx.orders.update(orderId, { total: 11 })
    return (await tx.items.where({ orderId }).first()).orderId
  })
  same('a result after the commit', await db.orders.get(id), { id, total: 11 })
  const failures = {
    'a caught duplicate': async (tx) => {
      try {
        await tx.items.add({ id: 1, orderId: id })
      } catch {}
    },
    'a timer': () => sleep(200),
    'an error': () => {
      throw Error('callback failed')
    },
  }
  for (const [name, work] of Object.entries(failures)) {
    const failed = await db
      .transaction(['orders', 'items'], async (tx) => {
        await tx.orders.add({ total: 20 })
        await work(tx)
      })
      .then(
        () => false,
        () => true,
      )
    same('a transaction after ' + name, [failed, await size()], [true, [1, 1]])
  }
  // WebKit can keep a transaction open across a fetch. Whatever happens, both rows exist or neither.
  let commits = 0
  for (let i = 0; i < 10; i++) {
    commits += await db
      .transaction(['orders', 'items'], async (tx) => {
        const orderId = await tx.orders.add({ total: 30 })
        await fetch('info', { cache: 'no-store' }).then((response) => response.text())
        await tx.items.add({ orderId })
      })
      .then(
        () => 1,
        () => 0,
      )
    same('a transaction that waited for a fetch', await size(), [1 + commits, 1 + commits])
  }
  return commits + ' of 10 transactions survived a fetch'
}

async function errors(db) {
  const rows = [
    { id: 1, kind: 'a' },
    { id: 2, owner: { run() {} } },
  ]
  const error = await db.notes.bulkPut(rows).catch((error) => error)
  same(
    'a value that cannot be stored: ' + error,
    [error.name, String(error.message).startsWith('notes[1].owner.run ')],
    ['DataCloneError', true],
  )
  same('rows after the failed write', await db.notes.count(), 0)
}

async function reconnections(db) {
  const seen = [],
    view = live(db.notes.where({ kind: 'a' })).subscribe((rows) => seen.push(ids(rows).join()))
  // Closing the handle sends no event, like a browser that lost the connection and did not say so.
  const closed = async (run) => {
    ;(await db.open()).close()
    return run()
  }
  try {
    await closed(() => db.notes.put({ id: 1, kind: 'a' }))
    same('get', await closed(() => db.notes.get(1)), { id: 1, kind: 'a' })
    await closed(() => db.notes.bulkPut([{ id: 2, kind: 'a' }]))
    same('query', ids(await closed(() => db.notes.where({ kind: 'a' }).toArray())), [1, 2])
    const count = await closed(() =>
      db.transaction(['notes'], async (tx) => {
        await tx.notes.put({ ...(await tx.notes.get(1)), id: 3 })
        return tx.notes.count()
      }),
    )
    same('transaction', count, 3)
    for (let i = 0; i < 200 && seen.at(-1) !== '1,2,3'; i++) await sleep(10)
    same('live query', seen.at(-1), '1,2,3')
  } finally {
    view.unsubscribe()
  }
}

async function exactValues(db, copy) {
  const holes = [1, , 3]
  const values = [
    -0,
    [-0, NaN, -Infinity],
    holes,
    Array(3),
    new Date(NaN),
    new Date(5),
    /a+[/]"/giu,
    new Map([[{ id: 1 }, new Set([undefined, null, 1n])]]),
    { nested: [{ deep: [new Uint8Array([1, 2, 3]).subarray(1)] }] },
    new DataView(new ArrayBuffer(2)),
  ]
  if (globalThis.Float16Array) values.push(new Float16Array([0.5, -2]))
  await db.notes.bulkPut(values.map((value, id) => ({ id, value })))
  await restore(copy, backup(db, { chunkSize: 4 }))
  const restored = await copy.notes.toArray()
  same('number of rows', restored.length, values.length)
  for (const { id, value } of restored) same('value ' + id, value, values[id])
}

async function rules(ana, bia, { id, token }) {
  // The server reads the person and their projects from the token. See phones.mjs.
  let projects = 'a'
  const connect = (db, token) =>
    createSync(db, {
      endpoint: new URL('./rules', location.href).href,
      workspace: 'rules-' + id,
      tables: ['notes'],
      automatic: false,
      token,
    })
  const first = connect(ana, () => token + '.ana.a,b'),
    second = connect(bia, () => token + '.bia.' + projects)
  try {
    await ana.notes.bulkPut([
      { id: 1, project: 'a', title: 'One' },
      { id: 2, project: 'b', title: 'Two' },
      { id: 3, project: 'a', title: 'Three', locked: true },
    ])
    await first.start()
    await second.start()
    same('rows within reach', ids(await bia.notes.toArray()), [1, 3])
    await bia.notes.update(3, { title: 'Refused' })
    await bia.notes.update(1, { title: 'Accepted' })
    await second.flush()
    const conflicts = await second.conflicts()
    same(
      'a refused edit',
      conflicts.map((conflict) => [conflict.remote.key, conflict.refused]),
      [[3, 'write']],
    )
    await second.resolve(conflicts[0], 'remote')
    same('the row of the server', (await bia.notes.get(3)).title, 'Three')
    await first.flush()
    same('an accepted edit on the other side', (await ana.notes.get(1)).title, 'Accepted')
    projects = 'b'
    await second.flush()
    same('rows after the access changed', ids(await bia.notes.toArray()), [2])
  } finally {
    first.dispose()
    second.dispose()
  }
}

// Runs every check, also after one that failed. `attempt` receives a name and the work.
export async function checkFeatures(id, token, attempt) {
  const name = 'qs-phone-' + id + '-'
  const notes = table()
    .primaryKey('id')
    .index('kind')
    .index(['kind', 'at'])
    .index('title')
    .index('tags', { multi: true })
  const numbered = () => table().primaryKey('id', { autoIncrement: true })
  // Every check starts with empty databases of its own.
  let opened = 0
  const fresh = async (tables, count, run) => {
    const list = range(count, () => database(name + 'check' + opened++, { version: 1, tables }))
    try {
      return await run(...list)
    } finally {
      for (const db of list) {
        db.close()
        indexedDB.deleteDatabase(db.name)
      }
    }
  }
  await attempt('Queries', () => fresh({ notes }, 1, queries))
  await attempt('Update callbacks', () => fresh({ notes }, 1, callbacks))
  await attempt('Transactions', () =>
    fresh({ orders: numbered(), items: numbered().index('orderId') }, 1, transactions),
  )
  await attempt('Errors name the field', () => fresh({ notes }, 1, errors))
  await attempt('Lost connections', () => fresh({ notes }, 1, reconnections))
  await attempt('Exact values in a backup', () => fresh({ notes }, 2, exactValues))

  const board = openBoard(name + 'board'),
    view = watchBoard(board),
    worker = new Worker('./edit.js')
  const edit = (seed) =>
    new Promise((resolve, reject) => {
      worker.onerror = reject
      worker.onmessage = ({ data }) => (data === 'ok' ? resolve() : reject(Error(data)))
      worker.postMessage({ name: board.name, seed })
    })
  const settled = async (moment) => {
    const difference = await view.difference()
    if (difference) throw Error(moment + ' gave ' + difference.slice(0, 600))
  }
  try {
    await attempt('Related rows and totals', async () => {
      await fillBoard(board)
      await settled('The first result')
    })
    await attempt('Live results after 40 edits', async () => {
      Object.assign(view.reads, { patch: 0, invalidate: 0 })
      for (let seed = 1; seed <= 40; seed++) {
        // Every fourth edit comes from another context, as a message without its rows.
        await (seed % 4 ? editBoard(board, seed) : edit(seed))
        await settled('Edit ' + seed)
      }
      const { patch, invalidate } = view.reads
      if (patch <= invalidate)
        throw Error(patch + ' results changed in memory and ' + invalidate + ' read')
      return patch + ' results changed in memory and ' + invalidate + ' read again'
    })
  } finally {
    worker.terminate()
    view.close()
    indexedDB.deleteDatabase(board.name)
  }
  await attempt('Large results in batches', async () => {
    const { result, expected } = await readBatches(name + 'batches')
    same('batches', result, expected)
  })
  await attempt('500 live queries', async () =>
    same('live queries that fell behind', await followMany(name + 'many', 500), Array(21).fill(0)),
  )
  await attempt('Rules for each row', () =>
    fresh({ notes: table().primaryKey('id') }, 2, (ana, bia) => rules(ana, bia, { id, token })),
  )
}
