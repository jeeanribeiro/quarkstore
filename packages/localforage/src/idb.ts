import { bufferToString, stringToBuffer } from './serializer.js'
import type { Driver, Settings, CompatOptions } from './index.js'

export const INDEXEDDB = 'asyncStorage'
const detect = 'local-forage-detect-blob-support'
type Mode = 'readonly' | 'readwrite'
/** A write returns what the task resolves to after the commit. A read calls `resolve` itself. */
type Issue = (
  store: IDBObjectStore,
  fail: (error: unknown) => void,
  resolve: (value: unknown) => void,
) => (() => unknown) | void
type Task = {
  mode: Mode
  issue?: Issue
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  prepare?: (db: IDBDatabase) => Promise<void>
  group?: boolean
  /** Set for a point read, which has no other request. */
  key?: string
  value?: unknown
}
interface State extends Settings {
  db?: IDBDatabase
  blobs?: boolean
  work: (Task[] | { remove: CompatOptions; resolve: () => void; reject: (error: unknown) => void })[]
  running?: boolean
  gap?: string
  skips?: number
}

// Adjacent instances often address different stores in one database. A weak
// hint avoids a global registry of every name ever opened by this application.
const recent = new WeakMap<IDBFactory, WeakRef<IDBDatabase>>()
const owners = new WeakMap<IDBDatabase, number>()

function acquire(state: State, db: IDBDatabase) {
  owners.set(db, (owners.get(db) ?? 0) + 1)
  if (typeof WeakRef !== 'undefined') recent.set(indexedDB, new WeakRef(db))
  return (state.db = db)
}

function retire(db: IDBDatabase) {
  owners.delete(db)
  db.close()
}

export function release(state?: State) {
  if (!state?.db) return
  const db = state.db
  state.db = undefined
  const count = owners.get(db)
  if (count === 1) retire(db)
  else if (count) owners.set(db, count - 1)
}

interface Waiter {
  state: State
  /** Delete the store of this state instead of connecting to it. */
  remove?: boolean
  removed?: boolean
  resolve: (db?: IDBDatabase) => void
  reject: (error: unknown) => void
}

// Instances of one database that need a connection or a schema change wait together and share
// one upgrade. Separate upgrades would invalidate the version numbers of each other.
const queues = new Map<string, Waiter[]>()

function wait(state: State, remove?: boolean) {
  return new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const waiter = { state, remove, resolve, reject }
    const queue = queues.get(state.name)
    if (queue) queue.push(waiter)
    else {
      const started = [waiter]
      queues.set(state.name, started)
      void serve(state.name, started)
    }
  })
}

function open(name: string, queue: Waiter[], version?: number) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, version)
    request.onblocked = () => {
      for (const { state } of queue) state.onBlocked?.(name)
    }
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result
      const has = (store: string) => db.objectStoreNames.contains(store)
      // Removals go first. An instance that waits for the same store gets an empty one.
      for (const waiter of queue)
        if (waiter.remove && !waiter.removed) {
          waiter.removed = true
          if (has(waiter.state.storeName)) db.deleteObjectStore(waiter.state.storeName)
        }
      for (const { state, remove } of queue)
        if (!remove && !state.existingOnly && !has(state.storeName)) {
          db.createObjectStore(state.storeName)
          if (!has(detect)) db.createObjectStore(detect)
        }
      // A probe or a removal does not leave a new database behind.
      if (!oldVersion && !db.objectStoreNames.length) request.transaction!.abort()
    }
    request.onsuccess = () => {
      const db = request.result
      db.onclose = db.onversionchange = () => retire(db)
      resolve(db)
    }
  })
}

async function serve(name: string, queue: Waiter[]) {
  let version: number | undefined
  while (queue.length) {
    const requested = version
    version = undefined
    try {
      const db = await open(name, queue, requested)
      const pending = ({ state, remove, removed }: Waiter) =>
        !removed && db.objectStoreNames.contains(state.storeName) === !!remove
      const next = Math.max(
        db.version + Number(queue.some((w) => (w.remove || !w.state.existingOnly) && pending(w))),
        ...queue.map(({ state, remove }) => (remove || state.existingOnly ? 1 : state.version)),
      )
      // Nobody receives a connection that the upgrade for another instance would close.
      if (next > db.version) {
        db.close()
        version = next
        continue
      }
      for (const waiter of queue) {
        if (waiter.remove) waiter.resolve()
        else if (pending(waiter) || waiter.state.version > db.version)
          waiter.reject(new DOMException('Missing store or incompatible version', 'NotFoundError'))
        else waiter.resolve(acquire(waiter.state, db))
      }
      queue.length = 0
      if (!owners.has(db)) db.close()
    } catch (error) {
      // An implementation of IndexedDB other than the native one can fail without an error.
      const reason = (error as DOMException | undefined)?.name
      // Another page upgraded the database first. There is no limit to these rounds because
      // each of them is progress elsewhere, and giving up would send records to another driver.
      if (reason === 'VersionError') continue
      const absent = reason === 'AbortError' && requested === undefined
      for (const waiter of queue.splice(0))
        if (waiter.remove && absent) waiter.resolve()
        else waiter.reject(error)
    }
  }
  queues.delete(name)
}

function connect(state: State) {
  const shared = recent.get(indexedDB)?.deref()
  return shared &&
    owners.has(shared) &&
    shared.name === state.name &&
    shared.version >= state.version &&
    shared.objectStoreNames.contains(state.storeName)
    ? acquire(state, shared)
    : (wait(state) as Promise<IDBDatabase>)
}

async function drop(current: State, opts: CompatOptions = {}) {
  const name = opts.name ?? current.name
  const storeName = opts.storeName ?? (opts.name === undefined ? current.storeName : undefined)
  if (name === current.name) release(current)
  if (storeName !== undefined) await wait({ ...current, name, storeName }, true)
  else
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onblocked = () => current.onBlocked?.(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
}

function supportsBlob(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(detect)) return false
  return new Promise<boolean>((resolve) => {
    const tx = db.transaction(detect, 'readwrite')
    let ok = false
    // Never leave a probe record behind, even on success.
    tx.onabort = () => resolve(ok)
    try {
      tx.objectStore(detect).put(new Blob(['check']), 'key').onsuccess = () => {
        ok = true
        tx.abort()
      }
    } catch {
      tx.abort()
    }
  })
}

function decode(value: any) {
  if (value?.__local_forage_encoded_blob && typeof value.data === 'string')
    return new Blob([stringToBuffer(value.data)], { type: value.type })
  return value ?? null
}

const webkit = () => !!globalThis.navigator?.vendor?.startsWith('Apple')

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

// Many point requests in a single transaction can serialize across IPC. Read
// values as a range only after verifying every key inside the same snapshot.
// A sparse range or a duplicate needs independent point reads (separate clones).
function planRange(state: State, group: Task[]) {
  if (group.length < 8) return
  const keys = new Map<string, Task>()
  let low = group[0].key!,
    high = low
  for (const task of group) {
    const { key } = task
    if (keys.has(key!)) return
    keys.set(key!, task)
    if (key! < low) low = key!
    if (key! > high) high = key!
  }
  const gap = state.gap
  // This hint may only disable a probe. It can never authorize a range read.
  if (gap !== undefined && gap > low && gap < high && !keys.has(gap)) {
    // Re-probe occasionally. Another tab may have deleted the unrelated key.
    state.skips = (state.skips ?? 0) + 1
    if (state.skips < 32) return
    state.gap = undefined
  }
  return { keys, range: IDBKeyRange.bound(low, high) }
}

// A readonly transaction cannot undo anything, so no read waits for it to complete.
function settle(task: Task, value: unknown) {
  try {
    task.resolve(decode(value))
  } catch (error) {
    task.reject(error)
  }
}

/** Resolve to false if the reads have to be repeated one by one. */
function readRange(
  state: State,
  group: Task[],
  tx: IDBTransaction,
  { keys, range }: NonNullable<ReturnType<typeof planRange>>,
) {
  return new Promise<boolean>((resolve, reject) => {
    const s = tx.objectStore(state.storeName)
    const probe = s.getAllKeys(range, keys.size + 1)
    tx.onabort = () => reject(tx.error ?? new DOMException('Aborted', 'AbortError'))
    // One record that the browser cannot read must not fail the others.
    tx.onerror = (event) => {
      event.preventDefault()
      resolve(false)
    }
    probe.onsuccess = () => {
      try {
        const found = probe.result
        const skipped = found.find((key) => !keys.has(key as string))
        if (skipped !== undefined) {
          state.skips = 0
          state.gap = typeof skipped === 'string' && skipped.length <= 128 ? skipped : undefined
          return resolve(false)
        }
        const values = s.getAll(range, keys.size)
        values.onsuccess = () => {
          const position = new Map(found.map((key, i) => [key, i]))
          // Keep callback resolution in caller order, even for an unordered request.
          for (const task of group) settle(task, values.result[position.get(task.key!)!])
          resolve(true)
        }
      } catch (error) {
        reject(error)
        tx.abort()
      }
    }
  })
}

// Submit these before crossing a write or a store deletion barrier. Four reads in a transaction
// are close to the best size in both Chromium and Firefox. WebKit for Windows hands out one
// result of a transaction per frame, so WebKit gets separate transactions as in localForage.
function splitReads(state: State, group: Task[]) {
  const split: Task[][] = []
  const size = webkit() ? 1 : 4
  for (let i = 0; i < group.length; i += size) split.push(group.slice(i, i + size))
  state.work = [...split, ...state.work]
}

// Schedule transactions in submission order. A closed handle can only be retried
// before transaction creation, so an already accepted write is never replayed.
async function drain(state: State) {
  while (state.work.length) {
    const group = state.work.shift()!
    // Store deletion is an ordering barrier, including while preparing a Blob.
    if (!Array.isArray(group)) {
      try {
        await drop(state, group.remove)
        group.resolve()
      } catch (error) {
        group.reject(error)
      }
      continue
    }
    const first = group[0]
    const reads = first.key !== undefined
    try {
      let db = state.db && owners.has(state.db) ? state.db : await connect(state)
      if (first.prepare) await first.prepare(db)
      const plan = reads && planRange(state, group)
      if (reads && !plan && group.length > 1 && (group.length > 4 || webkit())) {
        splitReads(state, group)
        continue
      }
      let tx: IDBTransaction
      try {
        tx = db.transaction(state.storeName, first.mode)
      } catch (error) {
        if (!['InvalidStateError', 'NotFoundError'].includes((error as DOMException).name)) throw error
        retire(db)
        db = await connect(state)
        tx = db.transaction(state.storeName, first.mode)
      }
      if (plan) {
        if (!(await readRange(state, group, tx, plan))) splitReads(state, group)
        continue
      }
      if (reads) {
        const store = tx.objectStore(state.storeName)
        for (const task of group) {
          const request = store.get(task.key!)
          request.onsuccess = () => settle(task, request.result)
          // Each read fails alone, as with a transaction of its own.
          request.onerror = (event) => {
            event.preventDefault()
            task.reject(tx.error ?? request.error)
          }
        }
        continue
      }
      let failure: unknown
      const fail = (error: unknown) => {
        failure ??= error
        tx.abort()
      }
      const reject = () => {
        const error = failure ?? tx.error ?? new DOMException('Aborted', 'AbortError')
        for (const task of group) task.reject(error)
      }
      tx.onabort = reject
      try {
        const store = tx.objectStore(state.storeName)
        if (first.mode === 'readonly') {
          first.issue!(store, fail, first.resolve)
          continue
        }
        const finish: (() => unknown)[] = []
        tx.onerror = ({ target }) => {
          failure ??= tx.error ?? (target as IDBRequest).error
        }
        tx.oncomplete = () => {
          // After commit() WebKit completes even if it refused the only value.
          if (failure) return reject()
          group.forEach((task, i) => {
            try {
              task.resolve(finish[i]())
            } catch (e) {
              task.reject(e)
            }
          })
        }
        // A value with a Blob waits until no other request is on its way. The browser itself
        // holds back whatever follows a Blob.
        const guard = group.length > 1 && webkit()
        const send = (alone: boolean) => {
          while (finish.length < group.length) {
            const task = group[finish.length]
            const file = guard && holdsBlob(task.value)
            if (file && !alone) {
              store.getKey(0).onsuccess = () => {
                try {
                  send(true)
                } catch (error) {
                  fail(error)
                }
              }
              return
            }
            finish.push(task.issue!(store, fail, task.resolve)!)
            alone = file
          }
        }
        send(true)
        // Firefox keeps the other writes of a committed group when one of them fails, for
        // example without enough space. Only a single write can do without the rollback.
        if (group.length === 1) tx.commit?.()
      } catch (e) {
        fail(e)
      }
    } catch (e) {
      for (const task of group) task.reject(e)
    }
  }
  state.running = false
}

function run(state: State, mode: Mode, issue?: Issue, options: Partial<Task> = {}) {
  return new Promise((resolve, reject) => {
    const task: Task = { ...options, mode, issue, resolve, reject }
    const last = state.work.at(-1)
    if (task.group && Array.isArray(last) && last[0].group && last[0].mode === mode) last.push(task)
    else state.work.push([task])
    schedule(state)
  })
}

function schedule(state: State) {
  if (!state.running) {
    state.running = true
    queueMicrotask(() => drain(state))
  }
}
const done = () => {}
export const idb: Driver = {
  _driver: INDEXEDDB,
  async _initStorage(options) {
    const state: State = { ...options, work: [] }
    this._dbInfo = state
    await connect(state)
    if (this._dbInfo !== state) {
      release(state)
      throw new DOMException('Driver closed during initialization', 'AbortError')
    }
  },
  getItem(key: string) {
    return run(this._dbInfo, 'readonly', undefined, { group: true, key: String(key) })
  },
  setItem(key: string, value: any) {
    const state: State = this._dbInfo
    let stored = value ?? undefined
    const prepare =
      typeof Blob !== 'undefined' && value instanceof Blob
        ? async (db: IDBDatabase) => {
            state.blobs ??= await supportsBlob(db)
            if (!state.blobs)
              stored = {
                __local_forage_encoded_blob: true,
                data: bufferToString(await value.arrayBuffer()),
                type: value.type,
              }
          }
        : undefined
    return run(
      state,
      'readwrite',
      (s) => {
        s.put(stored, String(key))
        return () => value ?? null
      },
      { prepare, value, group: !prepare && state.batching === 'atomic' },
    )
  },
  removeItem(key: string) {
    return run(
      this._dbInfo,
      'readwrite',
      (s) => {
        s.delete(String(key))
        return done
      },
      { group: this._dbInfo.batching === 'atomic' },
    )
  },
  clear() {
    return run(this._dbInfo, 'readwrite', (s) => {
      s.clear()
      return done
    })
  },
  length() {
    return run(this._dbInfo, 'readonly', (s, _, resolve) => {
      const r = s.count()
      r.onsuccess = () => resolve(r.result)
    })
  },
  keys() {
    return run(this._dbInfo, 'readonly', (s, _, resolve) => {
      const r = s.getAllKeys()
      r.onsuccess = () => resolve(r.result)
    })
  },
  key(index: number) {
    return run(this._dbInfo, 'readonly', (s, fail, resolve) => {
      if (!(index >= 0)) return resolve(null)
      const r = s.openKeyCursor()
      r.onsuccess = () => {
        try {
          if (index && r.result) {
            r.result.advance(index)
            index = 0
          } else resolve(r.result?.key ?? null)
        } catch (e) {
          fail(e)
        }
      }
    })
  },
  iterate(callback: Function) {
    return run(this._dbInfo, 'readonly', (s, fail, resolve) => {
      let n = 0
      const r = s.openCursor()
      r.onsuccess = () => {
        try {
          const cursor = r.result
          if (!cursor) return resolve(undefined)
          const result = callback(decode(cursor.value), String(cursor.key), ++n)
          if (result === undefined) cursor.continue()
          else resolve(result)
        } catch (e) {
          fail(e)
        }
      }
    })
  },
  dropInstance(options: CompatOptions = {}) {
    const state: State = this._dbInfo
    return new Promise<void>((resolve, reject) => {
      state.work.push({ remove: options, resolve, reject })
      schedule(state)
    })
  },
}
