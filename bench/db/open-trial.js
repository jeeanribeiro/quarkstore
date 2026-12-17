import * as current from '@quarkstore/db'

import { nativeOpen } from './native-open.js'
import { nativeClient } from './native-client.js'
import { measureOpen } from './measure-open.js'

const now = () => performance.now()
export async function run(engine, previous, validate) {
  const { database, table } = engine === 'previous' ? previous : current
  const name = 'qs-open-' + Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
  const t0 = now()
  const db =
    engine === 'tracked'
      ? nativeClient(name, true)
      : engine === 'native'
        ? null
        : database(name, {
            version: 1,
            tables: { items: table().primaryKey('id').index('status').index(['status', 'n']) },
          })
  const open = () => (db ? db.open() : nativeOpen(name))
  const setup = now() - t0
  let handle
  const close = () => {
    if (engine === 'tracked') db.disconnect()
    else if (db) db.close()
    else handle?.close()
  }
  try {
    const first = await measureOpen(open)
    handle = first.handle
    const store = handle.transaction('items').objectStore('items')
    if (
      store.keyPath !== 'id' ||
      store.indexNames.length !== 2 ||
      !handle.objectStoreNames.contains('$quark')
    )
      throw Error('Schema mismatch')
    // The descriptor check creates a readonly transaction. Let it settle
    // before the reopen, including on browsers that dispatch close later.
    await new Promise((resolve, reject) => {
      store.transaction.oncomplete = () => resolve()
      store.transaction.onabort = () => reject(store.transaction.error)
    })
    close()
    await Promise.resolve()
    const t1 = now()
    handle = await open()
    const reopened = now()
    const result = {
      engine,
      setup: +setup.toFixed(2),
      ...first.metrics,
      reopen: +(reopened - t1).toFixed(2),
    }
    if (validate) {
      const start = now()
      const tx = validate(handle)
      result.checked = +(reopened - t1 + (now() - start)).toFixed(2)
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
    }
    return result
  } finally {
    close()
    // Database.close() releases a resolved connection in a microtask.
    await Promise.resolve()
    // Do not let a previous origin's deletion compete with the next open.
    // Cleanup happens after both timers have stopped.
    await new Promise((resolve, reject) => {
      const cleanup = indexedDB.deleteDatabase(name)
      // A blocked event can be transient. It does not finish the request.
      const limit = setTimeout(() => reject(Error('Test database still in use')), 15000)
      cleanup.onsuccess = () => {
        clearTimeout(limit)
        resolve()
      }
      cleanup.onerror = () => {
        clearTimeout(limit)
        reject(cleanup.error)
      }
    })
  }
}
