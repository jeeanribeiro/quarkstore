// Use separate databases to distinguish an abort from a cursor-wrapper issue.
// For each phase the bits are get(t), getAllKeys().includes(t), cursor(t).
const request = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
const finish = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
async function open(name) {
  const r = indexedDB.open(name, 1)
  r.onupgradeneeded = () => r.result.createObjectStore('objects').createIndex('rank', 'rank')
  return request(r)
}
export async function state(db) {
  const store = db.transaction('objects').objectStore('objects')
  const value = request(store.get('t'))
  const keys = request(store.getAllKeys())
  const cursor = new Promise((resolve, reject) => {
    const r = store.openCursor()
    r.onerror = () => reject(r.error)
    r.onsuccess = () => {
      if (!r.result || r.result.key === 't') resolve(Boolean(r.result))
      else r.result.continue()
    }
  })
  return [
    Number((await value) !== undefined),
    Number((await keys).includes('t')),
    Number(await cursor),
  ].join('')
}
export async function probe(name, provider, commit) {
  let db, client
  try {
    db = await open(name)
    const tx = db.transaction('objects', 'readwrite')
    const seed = finish(tx)
    tx.objectStore('objects').put({ rank: 1, bytes: new Uint8Array([7, 2]) }, 'old')
    await seed
    if (provider) client = await provider.openDB(name)
    if (client) {
      const write = client.transaction('objects', 'readwrite')
      await write.store.put('abort', 't')
      write.abort()
      await write.done.catch(() => {})
      await client.get('objects', 't')
    } else {
      const write = db.transaction('objects', 'readwrite')
      const aborted = new Promise((resolve, reject) => {
        write.onabort = resolve
        write.oncomplete = () => reject(Error('unexpected commit'))
      })
      await request(write.objectStore('objects').put('abort', 't'))
      write.abort()
      await aborted
      await request(db.transaction('objects').objectStore('objects').get('t'))
    }
    const first = await state(db)
    if (client) await client.put('objects', { rank: 2 }, 'next')
    else {
      const write = db.transaction('objects', 'readwrite')
      const saved = finish(write)
      write.objectStore('objects').put({ rank: 2 }, 'next')
      if (commit) write.commit?.()
      await saved
    }
    const second = await state(db)
    client?.close()
    db.close()
    db = await open(name)
    return first + '|' + second + '|' + (await state(db))
  } finally {
    client?.close()
    db?.close()
    await request(indexedDB.deleteDatabase(name))
  }
}
