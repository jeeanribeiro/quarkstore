export interface Options {
  name?: string
  storeName?: string
  /** Adjacent single-key calls of the same mode share rollback only when enabled. */
  batching?: 'independent' | 'atomic'
  onBlocked?: (name: string) => void
}
type DB = IDBDatabase
type Slot = { db?: DB; tail: Promise<void>; refs: number; last?: Group[] }
const standardPool = new Map<string, Slot>()
const buckets = new WeakMap<IDBFactory, Map<string, Slot>>()
function connections(factory?: IDBFactory) {
  if (!factory) return standardPool
  let pool = buckets.get(factory)
  if (!pool) buckets.set(factory, (pool = new Map()))
  return pool
}
type Action = (store: IDBObjectStore, fail: (error: unknown) => void) => () => unknown
type Put = readonly [string, unknown]
type Plan = { gap?: string; skips: number }
type Prepare = (db: DB) => Promise<void>
type Job = {
  readKey?: string
  prepare?: Prepare
  action: Action | Put
  resolve: (v: any) => void
  reject: (e: unknown) => void
}
export type Mode = 'readonly' | 'readwrite'
type Group = { mode: Mode; jobs: Job[] }
type Setup = (db: DB, store: IDBObjectStore) => void
type Settings = Options & {
  factory?: IDBFactory
  version?: number
  setup?: Setup
  existingOnly?: boolean
  cache?: boolean
}

function forget(slot: Slot) {
  slot.db?.close()
  slot.db = undefined
}

// Opening and schema changes are serialized. Transaction completion is deliberately
// outside this chain so IndexedDB can schedule unrelated reads concurrently.
function open(slot: Slot, options: Settings, version?: number, remove = false) {
  const { name = 'quarkstore', storeName = 'kv', onBlocked, setup, existingOnly } = options
  return new Promise<DB>((resolve, reject) => {
    const request = (options.factory ?? indexedDB).open(name, version)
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

// The same sentinel is returned only by writes that will enqueue no more requests.
export const written = () => {}
export const scanThreshold = 32
export function valid(k: string) {
  if (typeof k !== 'string') throw new TypeError('Expected a string key')
  return k
}

// A hint may only select individual gets. It can never authorize a range read.
// This also works when a different tab has changed the contents of the range.
export function readBatch(s: IDBObjectStore, keys: string[], fail: (e: unknown) => void, plan: Plan) {
  const n = keys.length
  function points() {
    const requests = new Array<IDBRequest>(n)
    for (let i = 0; i < n; i++) requests[i] = s.get(valid(keys[i]))
    return () => {
      const rows = new Array(n)
      for (let i = 0; i < n; i++) rows[i] = requests[i].result
      return rows
    }
  }
  if (n < scanThreshold) return points()
  // Fixed-width sequence IDs with widely spaced endpoints are unlikely to
  // form a full range. This estimate only influences the cost of a miss.
  const first = valid(keys[0]),
    last = valid(keys[n - 1])
  if (first.length <= 128 && first.length === last.length) {
    // Allow an identical text suffix (e.g. "file-0012.jpg").
    const id = /\d+(?=\D*$)/.exec(first)
    if (id) {
      const end = id.index + id[0].length
      if (
        last.startsWith(first.slice(0, id.index)) &&
        last.endsWith(first.slice(end)) &&
        Math.abs(+last.slice(id.index, end) - +id[0]) >= n * 1.5
      )
        return points()
    }
  }
  const gap = plan.gap
  if (
    gap !== undefined &&
    plan.skips < 31 &&
    ((first < gap && gap < last) || (last < gap && gap < first)) &&
    !keys.includes(gap)
  ) {
    plan.skips++
    return points()
  }
  const positions = new Map<string, number>()
  let min = keys[0],
    max = min
  for (let i = 0; i < n; i++) {
    const k = valid(keys[i])
    // Separate requests retain independent structured clones for duplicates.
    if (positions.has(k)) return points()
    positions.set(k, i)
    if (k < min) min = k
    if (k > max) max = k
  }
  if (gap !== undefined && min < gap && gap < max && !positions.has(gap)) {
    // Periodically reconsider the range if a writer removed the skipped key.
    if (++plan.skips < 32) return points()
    plan.gap = undefined
  }
  const range = IDBKeyRange.bound(min, max)
  const probe = s.getAllKeys(range, n + 1)
  let result: () => unknown[]
  probe.onsuccess = () => {
    try {
      const found = probe.result as string[]
      const skipped = found.find((k) => !positions.has(k))
      if (skipped !== undefined) {
        if (skipped.length <= 128) {
          plan.gap = skipped
          plan.skips = 0
        }
        result = points()
        return
      }
      const values = s.getAll(range, n)
      result = () => {
        const rows = values.result
        if (found.length === n && found.every((key, i) => key === keys[i])) return rows
        const ordered = new Array(n).fill(undefined)
        for (let i = 0; i < rows.length; i++) ordered[positions.get(found[i])!] = rows[i]
        return ordered
      }
    } catch (error) {
      fail(error)
    }
  }
  return () => result()
}

// Snapshot keys and references in two flat arrays, detecting strictly increasing
// keys in the same pass. Validation stays inside the transaction.
export function batch(pairs: readonly Put[]) {
  const n = pairs.length,
    keys = new Array<string>(n),
    values = new Array<unknown>(n)
  let ordered = true
  for (let i = 0; i < n; i++) {
    const k = (keys[i] = pairs[i][0])
    values[i] = pairs[i][1]
    if (ordered && (typeof k !== 'string' || (i && k <= keys[i - 1]))) ordered = false
  }
  return {
    keys,
    put(s: IDBObjectStore) {
      if (ordered) {
        for (let i = 0; i < n; i++) s.put(values[i], keys[i])
        return written
      }
      // Don't skip values with possible clone errors, getters or indexed constraints.
      let last: Map<string, number> | undefined
      if (!s.indexNames.length && s.keyPath === null) {
        last = new Map()
        for (let i = 0; i < n; i++) last.set(keys[i], i)
      }
      for (let i = 0; i < n; i++) {
        const k = valid(keys[i]),
          v = values[i]
        if (
          last &&
          last.get(k) !== i &&
          (v === null ||
            v === undefined ||
            typeof v === 'number' ||
            typeof v === 'boolean' ||
            (typeof v === 'string' && v.length <= 65536))
        )
          continue
        s.put(v, k)
      }
      return written
    },
  }
}

function issue(db: DB, storeName: string, { jobs, mode }: Group, plan: Plan) {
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
    const start = ({ action }: Job) => {
      if (typeof action === 'function') return action(store, fail)
      store.put(action[1], valid(action[0]))
      return written
    }
    if (jobs.length === 1) {
      const job = jobs[0]
      const result = start(job)
      if (result === written) {
        tx.oncomplete = () => job.resolve(undefined)
        tx.commit?.()
        return
      }
      tx.oncomplete = () => {
        try {
          job.resolve(result())
        } catch (e) {
          job.reject(e)
        }
      }
      return
    }
    if (mode === 'readwrite' && jobs.every((job) => typeof job.action !== 'function')) {
      batch(jobs.map((job) => job.action as Put)).put(store)
      tx.oncomplete = () => {
        for (const job of jobs) job.resolve(undefined)
      }
      tx.commit?.()
      return
    }
    if (
      mode === 'readonly' &&
      jobs.length >= scanThreshold &&
      jobs.every((job) => typeof job.readKey === 'string')
    ) {
      const read = readBatch(
        store,
        jobs.map((job) => job.readKey!),
        fail,
        plan,
      )
      tx.oncomplete = () => {
        try {
          const values = read()
          jobs.forEach((job, i) => job.resolve(values[i]))
        } catch (error) {
          reject(error)
        }
      }
      return
    }
    const results = jobs.map(start)
    tx.oncomplete = () => {
      jobs.forEach((job, i) => {
        try {
          job.resolve(results[i]())
        } catch (e) {
          job.reject(e)
        }
      })
    }
    if (results.every((r) => r === written)) tx.commit?.()
  } catch (e) {
    fail(e)
  }
}

export function engine(input: Settings) {
  const o = { ...input }
  const pool = connections(o.factory)
  const plan: Plan = { skips: 0 }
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
        // A warm slot can be used directly until a schema change retires it.
        const db =
          ref.db && ref.db.version >= (o.version || 1) && ref.db.objectStoreNames.contains(storeName)
            ? ref.db
            : await ensure(ref, o)
        for (const g of work) {
          try {
            for (const job of g.jobs) if (job.prepare) await job.prepare(db)
            issue(db, storeName, g, plan)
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
  function submit<T>(
    mode: Mode,
    action: Action | Put,
    atomic = false,
    prepare?: Prepare,
    readKey?: string,
  ): Promise<T> {
    if (closed) return Promise.reject(new Error('Store closed'))
    return new Promise((resolve, reject) => {
      const ref = acquire()
      if (!groups.length || ref.last !== groups) enqueue(ref)
      const group = groups[groups.length - 1]
      const job = { action, resolve, reject, prepare, readKey }
      if (atomic && o.batching === 'atomic' && group?.mode === mode) group.jobs.push(job)
      else groups.push({ mode, jobs: [job] })
      // Explicit batches and updates are barriers, even with auto-batching on.
      if (!atomic) groups = []
    })
  }
  return {
    submit,
    plan,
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

export function drop(
  name: string,
  storeName?: string,
  blocked?: (name: string) => void,
  factory?: IDBFactory,
) {
  const pool = connections(factory)
  if (name.startsWith('quarkstore-cache:'))
    return Promise.reject(new TypeError('Reserved cache database'))
  const ref = pool.get(name) ?? ({ tail: Promise.resolve(), refs: 0 } as Slot)
  pool.set(name, ref)
  ref.last = undefined
  ref.refs++
  const task = ref.tail.then(async () => {
    forget(ref)
    if (storeName !== undefined) {
      const o = { name, storeName, onBlocked: blocked, factory }
      const db = await open(ref, o, undefined, true)
      if (db.objectStoreNames.contains(storeName)) {
        forget(ref)
        await open(ref, o, db.version + 1, true)
      }
      forget(ref)
    } else {
      await new Promise<void>((resolve, reject) => {
        const r = (factory ?? indexedDB).deleteDatabase(name)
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
