// Keep the same wrapper for each handle and method. A cursor request, in
// contrast, produces a different promise on every advance.
const views = new WeakMap()
const originals = new WeakMap()
const completion = new WeakMap()
export const unwrap = (view) => originals.get(view)

const listen = (obj, name, fn) => obj.addEventListener(name, fn)
const abort = (tx) => tx.error || new DOMException('AbortError', 'AbortError')

// Keep listeners independent of IDB's on* properties. Cursor requests can
// be reused, so unregister both handlers as soon as either fires.
// A transaction exposes one shared done promise. A cursor can issue many.
function request(raw, transaction) {
  const success = transaction ? 'complete' : 'success'
  const result = new Promise((resolve, reject) => {
    function finish(e) {
      raw.removeEventListener(success, finish)
      raw.removeEventListener('error', finish)
      if (transaction) raw.removeEventListener('abort', finish)
      if (e.type === success) resolve(transaction ? undefined : wrap(raw.result))
      else reject(transaction ? abort(raw) : raw.error)
    }
    listen(raw, success, finish)
    listen(raw, 'error', finish)
    if (transaction) listen(raw, 'abort', finish)
  })
  if (transaction) {
    result.catch(() => {})
    completion.set(raw, result)
  } else originals.set(result, raw)
  return result
}

const moves = ['advance', 'continue', 'continuePrimaryKey']
const steps = Object.create(null)
const pending = new WeakMap()
const iteration = {
  get(obj, key) {
    if (!moves.includes(key)) return obj[key]
    return (
      steps[key] ||
      (steps[key] = function (...args) {
        pending.set(this, wrap(unwrap(this))[key](...args))
      })
    )
  },
}
async function* iterate(...args) {
  // Assign the cursor before suspending the generator for the first time.
  let cursor = this
  if (!(cursor instanceof IDBCursor)) cursor = await cursor.openCursor(...args)
  if (!cursor) return
  const view = new Proxy(cursor, iteration)
  originals.set(view, unwrap(cursor))
  // Keep the result of each request as the loop state. Advancing a cursor
  // reuses its native request, but resolves a new promise for each step.
  while (cursor) {
    yield view
    cursor = await (pending.get(view) || cursor.continue())
    pending.delete(view)
  }
}

// A shortcut owns one transaction and exposes no mutable handle to its caller.
// Avoid constructing transaction and store proxies in this common path.
const shortcuts = Object.create(null)
function extra(raw, key) {
  if (key === Symbol.asyncIterator || key === 'iterate') {
    if (
      raw instanceof IDBIndex ||
      raw instanceof IDBObjectStore ||
      (key === Symbol.asyncIterator && raw instanceof IDBCursor)
    )
      return iterate
  }
  if (!(raw instanceof IDBDatabase) || typeof key !== 'string' || key in raw) return
  let fn = shortcuts[key]
  if (fn) return fn
  const op = key.replace(/FromIndex$/, '')
  const indexed = op !== key
  const write = ['put', 'add', 'delete', 'clear'].includes(op)
  if (
    (!write && !['get', 'getKey', 'getAll', 'getAllKeys', 'count'].includes(op)) ||
    !(op in (indexed ? IDBIndex : IDBObjectStore).prototype)
  )
    return
  return (shortcuts[key] = function (name, ...args) {
    return new Promise((resolve, reject) => {
      const tx = unwrap(this).transaction(name, write ? 'readwrite' : 'readonly')
      const store = tx.objectStore(name)
      const source = indexed ? store.index(args.shift()) : store
      const req = source[op](...args)
      req.onerror = () => reject(req.error)
      tx.onabort = () => reject(abort(tx))
      if (write) {
        tx.oncomplete = () => resolve(req.result)
        tx.commit?.()
      } else req.onsuccess = () => resolve(req.result)
    })
  })
}

const handler = {
  get(raw, key) {
    if (raw instanceof IDBTransaction) {
      if (key === 'done') return completion.get(raw)
      if (key === 'store') {
        const names = raw.objectStoreNames
        return names.length === 1 ? wrap(raw.objectStore(names[0])) : undefined
      }
    }
    // Native store and index operations need no database shortcut lookup.
    if (raw instanceof IDBDatabase || key === Symbol.asyncIterator || key === 'iterate')
      return extra(raw, key) || wrap(raw[key])
    return wrap(raw[key])
  },
  has(raw, key) {
    return (
      key in raw ||
      (raw instanceof IDBTransaction && (key === 'done' || key === 'store')) ||
      !!extra(raw, key)
    )
  },
  set(raw, key, value) {
    raw[key] = value
    return true
  },
}

export function wrap(raw) {
  if (raw == null || (typeof raw !== 'object' && typeof raw !== 'function')) return raw
  if (raw instanceof IDBRequest) return request(raw)
  const known = views.get(raw)
  if (known) return known
  let view
  if (typeof raw === 'function') {
    const advancing = moves.some((k) => raw === IDBCursor.prototype[k])
    view = function (...args) {
      const target = unwrap(this)
      const value = raw.apply(target, args)
      return advancing ? request(target.request) : wrap(value)
    }
  } else {
    if (raw instanceof IDBTransaction) request(raw, true)
    else if (!(
      raw instanceof IDBDatabase ||
      raw instanceof IDBObjectStore ||
      raw instanceof IDBIndex ||
      raw instanceof IDBCursor
    ))
      return raw
    view = new Proxy(raw, handler)
  }
  views.set(raw, view)
  originals.set(view, raw)
  return view
}

export function openDB(name, version, { upgrade, blocked, blocking, terminated } = {}) {
  const req = indexedDB.open(name, version)
  if (upgrade)
    listen(req, 'upgradeneeded', (e) =>
      upgrade(wrap(req.result), e.oldVersion, e.newVersion, wrap(req.transaction), e),
    )
  if (blocked) listen(req, 'blocked', (e) => blocked(e.oldVersion, e.newVersion, e))
  if (blocking || terminated)
    listen(req, 'success', () => {
      if (blocking) listen(req.result, 'versionchange', (e) => blocking(e.oldVersion, e.newVersion, e))
      if (terminated) listen(req.result, 'close', () => terminated())
    })
  return request(req)
}
export function deleteDB(name, { blocked } = {}) {
  const req = indexedDB.deleteDatabase(name)
  if (blocked) listen(req, 'blocked', (e) => blocked(e.oldVersion, e))
  return request(req)
}
