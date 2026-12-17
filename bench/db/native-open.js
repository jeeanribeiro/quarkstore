export function nativeOpen(name) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name, 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('$quark')
      const items = r.result.createObjectStore('items', { keyPath: 'id', autoIncrement: false })
      items.createIndex('status', 'status', { unique: false })
      items.createIndex('status+n', ['status', 'n'], { unique: false })
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
