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

// Another page upgraded the database first. Look at what it contains now. There is no limit to
// these rounds because each of them is progress in that page.
function lost(e: unknown): undefined {
  if ((e as DOMException)?.name !== 'VersionError') throw e
}

async function ensure(slot: Slot, o: Settings) {
  const store = o.storeName ?? 'kv'
  for (;;) {
    const db = slot.db ?? (await open(slot, o))
    const missing = !db.objectStoreNames.contains(store)
    if (missing && o.existingOnly) throw new DOMException('Missing store', 'NotFoundError')
    const version = Math.max(db.version + Number(missing), o.version || 1)
    if (version === db.version) return db
    forget(slot)
    await open(slot, o, version).catch(lost)
  }
}

// Return this only after a single write that enqueues no more requests. Its transaction commits
// early. Firefox would keep the other rows of a committed batch when one of them fails, for
// example without enough space, so a batch returns another function.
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
  const points = () => {
    const requests = keys.map((key) => s.get(valid(key)))
    return () => requests.map((request) => request.result)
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
  const wanted = new Set<string>()
  let min = keys[0],
    max = min
  for (let i = 0; i < n; i++) {
    const k = valid(keys[i])
    // Separate requests retain independent structured clones for duplicates.
    if (wanted.has(k)) return points()
    wanted.add(k)
    if (k < min) min = k
    if (k > max) max = k
  }
  if (gap !== undefined && min < gap && gap < max && !wanted.has(gap)) {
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
      const skipped = found.find((k) => !wanted.has(k))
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
        const byKey = new Map(found.map((key, i) => [key, rows[i]]))
        return keys.map((key) => byKey.get(key))
      }
    } catch (error) {
      fail(error)
    }
  }
  return () => result()
}

// WebKit stores the Blobs of a value before it sends the request, and in a private window it
// refuses them. With another request on its way the transaction then never ends, and the store
// stays blocked until the page is loaded again. Workers are not affected.
function holdsBlob(value: any) {
  const seen = new Set([value])
  for (const item of seen) {
    if (item instanceof Blob) return true
    if (item && typeof item === 'object' && !ArrayBuffer.isView(item))
      for (const part of item instanceof Map || item instanceof Set ? item : Object.values(item))
        if (part && typeof part === 'object') seen.add(part)
  }
  return false
}

type Fail = (error: unknown) => void
// Send requests in order. A value with a Blob waits until no other request is on its way. The
// browser itself holds back whatever follows a Blob.
function inOrder(store: IDBObjectStore, values: unknown[], send: (i: number) => void, fail: Fail) {
  const guard = values.length > 1 && globalThis.navigator?.vendor?.startsWith('Apple')
  let i = 0
  const next = (alone: unknown) => {
    try {
      while (i < values.length) {
        const file = guard && holdsBlob(values[i])
        if (file && !alone) {
          store.getKey(0).onsuccess = next
          return
        }
        send(i++)
        alone = file
      }
    } catch (error) {
      fail(error)
    }
  }
  next(true)
}

// Snapshot keys and references in two flat arrays. Validation stays inside the transaction.
export function batch(pairs: readonly Put[]) {
  const keys = pairs.map((pair) => pair[0]),
    values = pairs.map((pair) => pair[1])
  const ordered = keys.every((key, i) => typeof key === 'string' && (!i || key > keys[i - 1]))
  return {
    keys,
    put(s: IDBObjectStore, fail: Fail) {
      // Don't skip values with possible clone errors, getters or indexed constraints.
      const last =
        !ordered && !s.indexNames.length && s.keyPath === null
          ? new Map(keys.map((key, i) => [key, i]))
          : undefined
      inOrder(
        s,
        values,
        (i) => {
          const k = valid(keys[i]),
            v = values[i]
          if (
            !last ||
            last.get(k) === i ||
            !(
              v === null ||
              v === undefined ||
              typeof v === 'number' ||
              typeof v === 'boolean' ||
              (typeof v === 'string' && v.length <= 65536)
            )
          )
            s.put(v, k)
        },
        fail,
      )
      return keys.length > 1 ? () => {} : written
    },
  }
}

// The caller rejects every job if this throws.
function issue(db: DB, storeName: string, { jobs, mode }: Group, plan: Plan) {
  const tx = db.transaction(storeName, mode)
  const store = tx.objectStore(storeName)
  let failure: unknown, finish: () => void
  const fail = (e: unknown) => {
    failure ??= e
    tx.abort()
  }
  const reject = () => {
    for (const job of jobs) job.reject(failure ?? tx.error ?? new DOMException('Aborted', 'AbortError'))
  }
  tx.onabort = reject
  tx.onerror = ({ target }) => {
    failure ??= tx.error ?? (target as IDBRequest).error
  }
  tx.oncomplete = () => {
    try {
      // After commit() WebKit completes even if it refused the only value.
      if (!failure) return finish()
    } catch (e) {
      failure = e
    }
    reject()
  }
  if (jobs.length > 1 && jobs.every((job) => typeof job.action !== 'function')) {
    batch(jobs.map((job) => job.action as Put)).put(store, fail)
    finish = () => {
      for (const job of jobs) job.resolve(undefined)
    }
  } else if (jobs.length >= scanThreshold && jobs.every((job) => typeof job.readKey === 'string')) {
    const read = readBatch(
      store,
      jobs.map((job) => job.readKey!),
      fail,
      plan,
    )
    finish = () => {
      const values = read()
      jobs.forEach((job, i) => job.resolve(values[i]))
    }
  } else {
    const results: (() => unknown)[] = []
    inOrder(
      store,
      jobs.map(({ action }) => typeof action !== 'function' && action[1]),
      (i) => {
        const { action } = jobs[i]
        if (typeof action === 'function') results[i] = action(store, fail)
        else {
          store.put(action[1], valid(action[0]))
          results[i] = written
        }
      },
      fail,
    )
    finish = () =>
      jobs.forEach((job, i) => {
        try {
          job.resolve(results[i]())
        } catch (e) {
          job.reject(e)
        }
      })
    if (jobs.length === 1 && results[0] === written && !failure) tx.commit?.()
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
      for (let version: number | undefined; ;) {
        const db = await open(ref, o, version, true).catch(lost)
        forget(ref)
        if (db && !db.objectStoreNames.contains(storeName)) break
        version = db && db.version + 1
      }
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
