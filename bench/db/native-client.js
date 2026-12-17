import { nativeOpen } from './native-open.js'

// The default control stores only application rows. A second, separate
// control also maintains an atomic revision and publishes a table invalidation.
export function nativeClient(name, tracked = false) {
  let connection, channel
  const sender = tracked ? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-') : ''
  function write(work) {
    return new Promise((resolve, reject) => {
      const tx = connection.transaction(tracked ? ['items', '$quark'] : 'items', 'readwrite')
      let revision
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => {
        if (channel)
          channel.postMessage({ sender, revision, external: true, changes: [{ table: 'items' }] })
        resolve()
      }
      try {
        if (tracked) {
          const meta = tx.objectStore('$quark')
          const prior = meta.get('revision')
          prior.onsuccess = () => {
            revision = (prior.result ?? 0) + 1
            meta.put(revision, 'revision')
          }
        }
        work(tx.objectStore('items'))
      } catch (error) {
        tx.abort()
        reject(error)
      }
    })
  }
  function read(work) {
    return new Promise((resolve, reject) => {
      const tx = connection.transaction('items')
      tx.onabort = () => reject(tx.error)
      work(tx.objectStore('items'), resolve)
    })
  }
  function disconnect() {
    channel?.close()
    connection?.close()
  }
  return {
    disconnect,
    open: async () => {
      connection = await nativeOpen(name)
      if (tracked && typeof BroadcastChannel !== 'undefined')
        channel = new BroadcastChannel('quark:' + name)
      return connection
    },
    reopen: async () => {
      connection.close()
      connection = await nativeOpen(name)
    },
    close: () => {
      disconnect()
      indexedDB.deleteDatabase(name)
    },
    revision: () =>
      new Promise((resolve, reject) => {
        const tx = connection.transaction('$quark')
        tx.onabort = () => reject(tx.error)
        const r = tx.objectStore('$quark').get('revision')
        r.onsuccess = () => resolve(r.result)
      }),
    put: (rows) =>
      write((store) => {
        for (const row of rows) store.put(row)
      }),
    putOne: (row) => write((store) => store.put(row)),
    update: () =>
      write((store) => {
        const req = store.get('0')
        req.onsuccess = () => store.put({ ...req.result, n: req.result.n + 1 })
      }),
    updateFour: () =>
      write((store) => {
        let remaining = 4
        function step() {
          const req = store.get('0')
          req.onsuccess = () => {
            store.put({ ...req.result, n: req.result.n + 1 })
            if (--remaining) step()
          }
        }
        step()
      }),
    get: (key) =>
      read((store, done) => {
        const req = store.get(key)
        req.onsuccess = () => done(req.result)
      }),
    many: (keys) =>
      read((store, done) => {
        const batch = keys.map((key) => store.get(key))
        batch.at(-1).onsuccess = () => done(batch.map((r) => r.result))
      }),
    page: () =>
      read((store, done) => {
        const index = store.index('status+n')
        const query = IDBKeyRange.bound(['open'], ['open\0'], false, true)
        const rows = []
        let cursor
        // Fetch a lookahead row to distinguish the last page, exactly as the DB does.
        if (typeof index.getAllRecords === 'function') {
          const req = index.getAllRecords({ query, direction: 'prev', count: 51 })
          req.onsuccess = () => {
            const batch = req.result
            if (batch.length > 50) cursor = { key: batch[49].key, primaryKey: batch[49].primaryKey }
            done({ rows: batch.slice(0, 50).map((r) => r.value), cursor })
          }
        } else {
          const req = index.openCursor(query, 'prev')
          req.onsuccess = () => {
            const c = req.result
            if (!c || rows.length === 50) return done({ rows, cursor: c ? cursor : undefined })
            rows.push(c.value)
            if (rows.length === 50) cursor = { key: c.key, primaryKey: c.primaryKey }
            c.continue()
          }
        }
      }),
  }
}
