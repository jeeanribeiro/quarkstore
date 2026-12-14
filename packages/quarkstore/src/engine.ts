export interface Options {
  name?: string
  storeName?: string
  /** Adjacent single-key calls of the same mode share rollback only when enabled. */
  batching?: 'independent' | 'atomic'
  onBlocked?: (name: string) => void
}
type DB = IDBDatabase
type Slot = { db?: DB; tail: Promise<void>; refs: number; last?: Group[] }
const pool = new Map<string, Slot>()
type Action = (store: IDBObjectStore, fail: (error: unknown) => void) => () => unknown
type Prepare = (db: DB) => Promise<void>
type Job = {
  prepare?: Prepare
  action: Action
  resolve: (v: any) => void
  reject: (e: unknown) => void
}
export type Mode = 'readonly' | 'readwrite'
type Group = { mode: Mode; jobs: Job[] }
type Setup = (db: DB, store: IDBObjectStore) => void
type Settings = Options & { version?: number; setup?: Setup; existingOnly?: boolean; cache?: boolean }

function forget(slot: Slot) {
  slot.db?.close()
  slot.db = undefined
}

// Opening and schema changes are serialized. Transaction completion is deliberately
// outside this chain so IndexedDB can schedule unrelated reads concurrently.
function open(slot: Slot, options: Settings, version?: number, remove = false) {
  const { name = 'quarkstore', storeName = 'kv', onBlocked, setup, existingOnly } = options
  return new Promise<DB>((resolve, reject) => {
    const request = indexedDB.open(name, version)
    request.onblocked = () => onBlocked?.(name)
    request.onupgradeneeded = () => {
      const db = request.result
      if (remove) {
        if (db.objectStoreNames.contains(storeName)) db.deleteObjectStore(storeName)
      } else if (existingOnly) request.transaction!.abort()
      else if (!db.objectStoreNames.contains(storeName)) {
        const store = db.createObjectStore(storeName)
        setup?.(db, store)
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = (slot.db = request.result)
      db.onversionchange = db.onclose = () => {
        if (slot.db === db) forget(slot)
      }
      resolve(db)
    }
  })
}

async function ensure(slot: Slot, o: Settings) {
  const store = o.storeName ?? 'kv'
  for (let i = 0; i < 4; i++) {
    const db = slot.db ?? (await open(slot, o))
    const missing = !db.objectStoreNames.contains(store)
    if (missing && o.existingOnly) throw new DOMException('Missing store', 'NotFoundError')
    const version = Math.max(db.version + Number(missing), o.version || 1)
    if (version === db.version) return db
    forget(slot)
    try {
      await open(slot, o, version)
    } catch (e) {
      if ((e as DOMException)?.name !== 'VersionError') throw e
    }
  }
  throw new Error('Concurrent schema changes')
}

function issue(db: DB, storeName: string, { jobs, mode }: Group) {
  let tx: IDBTransaction | undefined, failure: unknown
  const reject = (e: unknown) => {
    for (const job of jobs) job.reject(e)
  }
  const fail = (e: unknown) => {
    failure = e
    if (tx) tx.abort()
    else reject(e)
  }
  try {
    tx = db.transaction(storeName, mode)
    tx.onabort = () => reject(failure ?? tx?.error ?? new DOMException('Aborted', 'AbortError'))
    const store = tx.objectStore(storeName)
    const results = jobs.map((job) => job.action(store, fail))
    tx.oncomplete = () => {
      jobs.forEach((job, i) => {
        try {
          job.resolve(results[i]())
        } catch (e) {
          job.reject(e)
        }
      })
    }
  } catch (e) {
    fail(e)
  }
}

export function engine(input: Settings) {
  const o = { ...input }
  const { name = 'quarkstore', storeName = 'kv' } = o
  let closed = false
  let slot: Slot | undefined
  if (!o.cache && name.startsWith('quarkstore-cache:')) throw new TypeError('Reserved cache database')
  let groups: Group[] = []
  function acquire() {
    if (!slot) {
      slot = pool.get(name) ?? { tail: Promise.resolve(), refs: 0 }
      slot.refs++
      pool.set(name, slot)
    }
    return slot
  }
  function enqueue(ref: Slot) {
    const work: Group[] = (ref.last = groups = [])
    queueMicrotask(() => {
      if (groups === work) groups = []
    })
    ref.tail = ref.tail
      .then(async () => {
        const db = await ensure(ref, o)
        for (const g of work) {
          try {
            for (const job of g.jobs) if (job.prepare) await job.prepare(db)
            issue(db, storeName, g)
          } catch (err) {
            for (const j of g.jobs) j.reject(err)
          }
        }
        if (ref.last === work) ref.last = undefined
      })
      .catch((error) => {
        if (ref.last === work) ref.last = undefined
        for (const g of work) for (const j of g.jobs) j.reject(error)
      })
  }
  function submit<T>(mode: Mode, action: Action, atomic = false, prepare?: Prepare): Promise<T> {
    if (closed) return Promise.reject(new Error('Store closed'))
    return new Promise((resolve, reject) => {
      const ref = acquire()
      if (!groups.length || ref.last !== groups) enqueue(ref)
      const group = groups[groups.length - 1]
      const job = { action, resolve, reject, prepare }
      if (atomic && o.batching === 'atomic' && group?.mode === mode) group.jobs.push(job)
      else groups.push({ mode, jobs: [job] })
      // Explicit batches and updates are barriers, even with auto-batching on.
      if (!atomic) groups = []
    })
  }
  return {
    submit,
    close() {
      if (closed) return
      closed = true
      const ref = slot
      if (ref)
        ref.tail = ref.tail.then(() => {
          if (--ref.refs === 0) {
            forget(ref)
            pool.delete(name)
          }
        })
    },
  }
}

export function drop(name: string, storeName?: string, blocked?: (name: string) => void) {
  if (name.startsWith('quarkstore-cache:'))
    return Promise.reject(new TypeError('Reserved cache database'))
  const ref = pool.get(name) ?? ({ tail: Promise.resolve(), refs: 0 } as Slot)
  pool.set(name, ref)
  ref.last = undefined
  ref.refs++
  const task = ref.tail.then(async () => {
    forget(ref)
    if (storeName !== undefined) {
      const o = { name, storeName, onBlocked: blocked }
      const db = await open(ref, o, undefined, true)
      if (db.objectStoreNames.contains(storeName)) {
        forget(ref)
        await open(ref, o, db.version + 1, true)
      }
      forget(ref)
    } else {
      await new Promise<void>((resolve, reject) => {
        const r = indexedDB.deleteDatabase(name)
        r.onblocked = () => blocked?.(name)
        r.onerror = () => reject(r.error)
        r.onsuccess = () => resolve()
      })
    }
  })
  ref.tail = task
    .catch(() => {})
    .then(() => {
      if (!--ref.refs && pool.get(name) === ref) {
        forget(ref)
        pool.delete(name)
      }
    })
  return task
}
