import { bufferToString, stringToBuffer } from './serializer.js'
import type { Driver, Settings, CompatOptions } from './index.js'

export const INDEXEDDB = 'asyncStorage'
const detect = 'local-forage-detect-blob-support'
type Mode = 'readonly' | 'readwrite'
type Task = {
  mode: Mode
  issue: (store: IDBObjectStore, fail: (error: unknown) => void) => () => unknown
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  prepare?: (db: IDBDatabase) => Promise<void>
  group?: boolean
  key?: string
  position?: number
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

function open(state: State, version?: number, remove = false) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(state.name, version)
    request.onblocked = () => state.onBlocked?.(state.name)
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = () => {
      const db = request.result
      const exists = db.objectStoreNames.contains(state.storeName)
      if (remove) {
        if (exists) db.deleteObjectStore(state.storeName)
        else if (db.version === 1) request.transaction!.abort()
      } else if (state.existingOnly) request.transaction!.abort()
      else if (!exists) {
        db.createObjectStore(state.storeName)
        if (!db.objectStoreNames.contains(detect)) db.createObjectStore(detect)
      }
    }
    request.onsuccess = () => {
      const db = request.result
      db.onclose = db.onversionchange = () => retire(db)
      resolve(db)
    }
  })
}

async function connect(state: State) {
  const shared = recent.get(indexedDB)?.deref()
  if (
    shared &&
    owners.has(shared) &&
    shared.name === state.name &&
    shared.version >= state.version &&
    shared.objectStoreNames.contains(state.storeName)
  )
    return acquire(state, shared)
  for (let attempt = 0; attempt < 8; attempt++) {
    const db = await open(state)
    const missing = !db.objectStoreNames.contains(state.storeName)
    const version = Math.max(db.version + Number(missing), state.version)
    if (version === db.version) return acquire(state, db)
    db.close()
    if (state.existingOnly)
      throw new DOMException('Missing store or incompatible version', 'NotFoundError')
    try {
      const upgraded = await open(state, version)
      if (upgraded.objectStoreNames.contains(state.storeName)) return acquire(state, upgraded)
      upgraded.close()
    } catch (error) {
      if ((error as DOMException).name !== 'VersionError') throw error
    }
  }
  throw new Error('Concurrent schema changes')
}

async function drop(current: State, opts: CompatOptions = {}) {
  const name = opts.name ?? current.name
  const storeName = opts.storeName ?? (opts.name === undefined ? current.storeName : undefined)
  if (name === current.name) release(current)
  if (storeName === undefined) {
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onblocked = () => current.onBlocked?.(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
  }
  const target = { ...current, name, storeName }
  for (let attempt = 0; attempt < 8; attempt++) {
    const db = await open(target, undefined, true).catch((e) => {
      if (e.name !== 'AbortError') throw e
    })
    if (!db) return
    db.close()
    if (!db.objectStoreNames.contains(storeName)) return
    try {
      const upgraded = await open(target, db.version + 1, true)
      upgraded.close()
      if (!upgraded.objectStoreNames.contains(storeName)) return
    } catch (e) {
      if ((e as DOMException).name !== 'VersionError') throw e
    }
  }
  throw new Error('Concurrent schema changes')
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

function readRange(
  state: State,
  group: Task[],
  tx: IDBTransaction,
  { keys, range }: NonNullable<ReturnType<typeof planRange>>,
) {
  return new Promise<boolean>((resolve, reject) => {
    const s = tx.objectStore(state.storeName)
    const probe = s.getAllKeys(range, keys.size + 1)
    let values: IDBRequest | undefined
    tx.onabort = () => reject(tx.error ?? new DOMException('Aborted', 'AbortError'))
    probe.onsuccess = () => {
      try {
        const skipped = probe.result.find((key) => !keys.has(key as string))
        if (skipped !== undefined) {
          state.skips = 0
          state.gap = typeof skipped === 'string' && skipped.length <= 128 ? skipped : undefined
          return
        }
        values = s.getAll(range, keys.size)
      } catch (error) {
        reject(error)
        tx.abort()
      }
    }
    tx.oncomplete = () => {
      if (!values) return resolve(false)
      const data = values.result
      // Keep callback resolution in caller order, even for an unordered request.
      const found = probe.result
      for (let i = 0; i < found.length; i++) keys.get(found[i] as string)!.position = i
      for (const task of group) {
        try {
          task.resolve(task.position === undefined ? null : decode(data[task.position]))
        } catch (error) {
          task.reject(error)
        }
      }
      resolve(true)
    }
  })
}

// Submit these before crossing a write or a store deletion barrier.
function splitReads(state: State, group: Task[]) {
  const split: Task[][] = []
  for (let i = 0; i < group.length; i += 2) split.push(group.slice(i, i + 2))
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
    try {
      let db = state.db && owners.has(state.db) ? state.db : await connect(state)
      if (first.prepare) await first.prepare(db)
      const reads = first.key !== undefined && group.length > 2
      const plan = reads && planRange(state, group)
      if (reads && !plan) {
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
      let failure: unknown
      const fail = (error: unknown) => {
        failure = error
        tx.abort()
      }
      tx.onabort = () => {
        const error = failure ?? tx.error ?? new DOMException('Aborted', 'AbortError')
        for (const task of group) task.reject(error)
      }
      try {
        const store = tx.objectStore(state.storeName)
        // Match localForage for a single getItem. No write or second request
        // can fail after this read, so it need not block on the complete event.
        if (first.key !== undefined && group.length === 1) {
          const request = store.get(first.key)
          request.onsuccess = () => {
            try {
              first.resolve(decode(request.result))
            } catch (error) {
              first.reject(error)
            }
          }
          continue
        }
        const finish = group.map((task) => task.issue(store, fail))
        tx.oncomplete = () =>
          group.forEach((task, i) => {
            try {
              task.resolve(finish[i]())
            } catch (e) {
              task.reject(e)
            }
          })
        if (first.mode === 'readwrite') tx.commit?.()
      } catch (e) {
        fail(e)
      }
    } catch (e) {
      for (const task of group) task.reject(e)
    }
  }
  state.running = false
}

function run(
  state: State,
  mode: Mode,
  issue: Task['issue'],
  prepare?: Task['prepare'],
  group = false,
  key?: string,
) {
  return new Promise((resolve, reject) => {
    const task = { mode, issue, resolve, reject, prepare, group, key }
    const last = state.work.at(-1)
    if (group && Array.isArray(last) && last[0].group && last[0].mode === mode) last.push(task)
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
    key = String(key)
    return run(
      this._dbInfo,
      'readonly',
      (s) => {
        const request = s.get(key)
        return () => decode(request.result)
      },
      undefined,
      true,
      key,
    )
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
      prepare,
      !prepare && state.batching === 'atomic',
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
      undefined,
      this._dbInfo.batching === 'atomic',
    )
  },
  clear() {
    return run(this._dbInfo, 'readwrite', (s) => {
      s.clear()
      return done
    })
  },
  length() {
    return run(this._dbInfo, 'readonly', (s) => {
      const r = s.count()
      return () => r.result
    })
  },
  keys() {
    return run(this._dbInfo, 'readonly', (s) => {
      const r = s.getAllKeys()
      return () => r.result
    })
  },
  key(index: number) {
    return run(this._dbInfo, 'readonly', (s, fail) => {
      let key: IDBValidKey | null = null
      if (index >= 0) {
        const r = s.openKeyCursor()
        r.onsuccess = () => {
          try {
            if (index && r.result) {
              r.result.advance(index)
              index = 0
            } else key = r.result?.key ?? null
          } catch (e) {
            fail(e)
          }
        }
      }
      return () => key
    })
  },
  iterate(callback: Function) {
    return run(this._dbInfo, 'readonly', (s, fail) => {
      let n = 0,
        result: unknown
      const r = s.openCursor()
      r.onsuccess = () => {
        try {
          const cursor = r.result
          if (!cursor) return
          result = callback(decode(cursor.value), String(cursor.key), ++n)
          if (result === undefined) cursor.continue()
        } catch (e) {
          fail(e)
        }
      }
      return () => result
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
