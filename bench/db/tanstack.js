// The same rows and the same live queries through the collections of TanStack DB that use IndexedDB.
import { database, table } from '@quarkstore/db'
import { quarkStoreCollectionOptions } from '@quarkstore/tanstack-db'
import {
  BTreeIndex,
  count,
  createCollection,
  createIndexedDB,
  createLiveQueryCollection,
  eq,
  indexedDBCollectionOptions,
} from '@tanstack/db'
import { dexieCollectionOptions } from 'tanstack-dexie-db-collection'

const PAGE = 50,
  // No task of the table is newer.
  NEWEST = 1_000_003
const task = (id) => ({
  id,
  project: 'p' + (id % 40),
  status: id % 4 ? 'open' : 'done',
  // Different for every task.
  updated: (id * 7919) % NEWEST,
  title: 'Task ' + id,
  body: 'x'.repeat(120),
})
const getKey = (row) => row.id
// TanStack DB can keep indexes in memory for the fields that its queries use. By default it has none.
const official = (indexes) => ({
  async open(name) {
    const db = await createIndexedDB({ name, version: 1, stores: ['tasks'] })
    const collection = createCollection(
      indexedDBCollectionOptions({ db, name: 'tasks', getKey, ...indexes }),
    )
    return {
      collection,
      drop: (keys) => collection.delete(keys).when('settled'),
      close: () => db.close(),
    }
  },
  store(tx, row) {
    tx.objectStore('tasks').put(row, row.id)
    tx.objectStore('_versions').put({ versionKey: crypto.randomUUID() }, ['tasks', row.id])
  },
})
const providers = {
  quark: {
    open(name) {
      const db = database(name, {
        version: 1,
        tables: {
          tasks: table().primaryKey('id').index(['status', 'updated']).index(['project', 'updated']),
        },
      })
      return {
        collection: createCollection(quarkStoreCollectionOptions({ table: db.tasks })),
        drop: (keys) => db.tasks.bulkDelete(keys),
        close: () => db.close(),
      }
    },
    store: (tx, row) => tx.objectStore('tasks').put(row),
  },
  official: official(),
  indexed: official({ autoIndex: 'eager', defaultIndexType: BTreeIndex }),
  dexie: {
    open(name) {
      const collection = createCollection(
        dexieCollectionOptions({ id: 'tasks', dbName: name, tableName: 'tasks', getKey }),
      )
      return {
        collection,
        drop: (keys) => collection.delete(keys).when('settled'),
        close: () => collection.utils.getTable().db.close(),
      }
    },
    store: (tx, row) =>
      tx.objectStore('tasks').put({ ...row, _createdAt: row.id + 1, _updatedAt: row.id + 1 }),
  },
}

const now = () => performance.now()
const pause = () => new Promise((resolve) => setTimeout(resolve, 20))
const connect = (name) =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
const ended = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })

// The library creates its own layout. The other tasks then go straight to IndexedDB in the same form.
export async function seed(provider, name, size) {
  const { open, store } = providers[provider],
    { collection, close } = await open(name)
  await collection.preload()
  await collection.insert(task(0)).when('settled')
  await collection.cleanup()
  await close()
  const db = await connect(name)
  for (let id = 0; id < size;) {
    const tx = db.transaction([...db.objectStoreNames], 'readwrite')
    for (const end = Math.min(size, id + 5000); id < end; id++) store(tx, task(id))
    await ended(tx)
  }
  db.close()
}

let app, newest
const ids = (live) => live.toArray.map((row) => row.id)
const watch = (query) => {
  const live = createLiveQueryCollection({ query, startSync: true })
  live.subscribeChanges(() => {})
  return live
}
const page = (field, value) => (q) =>
  q
    .from({ t: app.collection })
    .where(({ t }) => eq(t[field], value))
    .orderBy(({ t }) => t.updated, 'desc')
    .limit(PAGE)
const byStatus = (q) =>
  q
    .from({ t: app.collection })
    .groupBy(({ t }) => t.status)
    .select(({ t }) => ({ status: t.status, tasks: count(t.id) }))
async function timed(work) {
  await pause()
  const start = now()
  await work()
  return Math.max(0.001, now() - start)
}
// Waits until no tab reads the table. The Dexie collection reads all of it again after its first load
// and after every write, and the next operation must not pay for that. A transaction that can write
// gets its turn after the reads that began before it.
export async function rest() {
  const db = await connect(app.name)
  for (let waited = Infinity; waited > 10;) {
    await pause()
    const start = now(),
      tx = db.transaction('tasks', 'readwrite')
    tx.objectStore('tasks').getKey(0)
    await ended(tx)
    waited = now() - start
  }
  db.close()
}
async function counted() {
  const live = watch(byStatus)
  await live.preload()
  const total = Object.fromEntries(live.toArray.map(({ status, tasks }) => [status, tasks]))
  return { live, total }
}

// From nothing to the first page on the screen.
export async function open(provider, name) {
  const ms = await timed(async () => {
    app = { name, ...(await providers[provider].open(name)) }
    newest = watch(page('status', 'open'))
    await newest.preload()
  })
  return { ms, ids: ids(newest), held: app.collection.size }
}
export async function openCount(provider, name) {
  let total
  const ms = await timed(async () => {
    app = { name, ...(await providers[provider].open(name)) }
    ;({ total } = await counted())
  })
  return { ms, total }
}
async function filter(project) {
  let live
  const ms = await timed(async () => {
      live = watch(page('project', 'p' + project))
      await live.preload()
    }),
    shown = ids(live)
  await live.cleanup()
  return { ms, ids: shown }
}
// Until the list shows this title at this position.
const seen = (index, title) =>
  new Promise((resolve) => {
    const check = () => {
      if (newest.toArray[index]?.title !== title) return
      subscription?.unsubscribe()
      resolve()
    }
    const subscription = newest.subscribeChanges(check)
    check()
  })
// The time until the write is confirmed, and the time until the first task of the list is the saved
// one. Without its optimistic state a collection can show the task of before until it has read again.
async function saved(title, write) {
  let ms
  const shown = await timed(async () => {
    const start = now()
    await write().when('settled')
    ms = now() - start
    await seen(0, title)
  })
  await rest()
  return { ms, shown }
}
// Each operation returns its duration and what the live query shows then.
export const work = {
  async next() {
    const ms = await timed(() => newest.utils.setWindow({ offset: PAGE, limit: PAGE })),
      shown = ids(newest)
    await newest.utils.setWindow({ offset: 0, limit: PAGE })
    return { ms, ids: shown }
  },
  // The tasks of one project, and then those of another one.
  filter,
  filterAgain: filter,
  async update(round) {
    const [{ id }] = newest.toArray,
      title = 'Changed ' + round
    const times = await saved(title, () =>
      app.collection.update(id, (draft) => void (draft.title = title)),
    )
    return { ...times, ids: ids(newest) }
  },
  async insert(round) {
    const row = { ...task(NEWEST + round), updated: NEWEST, status: 'open' }
    const times = await saved(row.title, () => app.collection.insert(row))
    await app.collection.delete(row.id).when('settled')
    await rest()
    return { ...times, ids: ids(newest) }
  },
  async insert1000(round) {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      ...task(2 * NEWEST + round + i),
      status: 'later',
    }))
    const ms = await timed(() => app.collection.insert(rows).when('settled'))
    await rest()
    await app.drop(rows.map(getKey))
    await rest()
    return { ms, ids: ids(newest) }
  },
  async count() {
    let live, total
    const ms = await timed(async () => ({ live, total } = await counted()))
    await live.cleanup()
    return { ms, total }
  },
}
// One tab changes the first task of the list. The other one answers with a change to the second.
const change = (index, title) =>
  app.collection.update(newest.toArray[index].id, (draft) => void (draft.title = title)).when('settled')
export async function answer(turn) {
  await seen(0, 'Question ' + turn)
  await change(1, 'Answer ' + turn)
  await rest()
}
// Half of a round trip: from the call that writes to the live query of the other tab.
export async function ask(turn) {
  const ms = await timed(async () => {
    const answered = seen(1, 'Answer ' + turn)
    await change(0, 'Question ' + turn)
    await answered
  })
  await rest()
  return { ms: ms / 2, ids: ids(newest) }
}
