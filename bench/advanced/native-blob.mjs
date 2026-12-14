// Independent native IndexedDB control for the export-format fixture.
import { args, engines, run, save } from './tools.mjs'
const profile = args.includes('--profile')
const out = {}
for (const name of engines) {
  out[name] = await run(
    name,
    {},
    async (page, version) => ({
      version,
      ...(await page.evaluate(async () => {
        const wait = (req) =>
          new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result)
            req.onerror = () => reject(req.error)
          })
        const req = indexedDB.open('native-check', 1)
        req.onupgradeneeded = () => req.result.createObjectStore('outbound')
        const db = await wait(req)
        try {
          const tx = db.transaction('outbound', 'readwrite')
          const store = tx.objectStore('outbound')
          const key = new Date(1)
          const record = {
            date: key,
            blob: new Blob(['something']),
            binary: new Uint8Array([1, 2, 3]),
            text: 'foo',
            bool: false,
          }
          await Promise.all([
            wait(store.add(record, key)),
            wait(store.add({ foo: 'bar' }, 2)),
            wait(store.add({ bar: 'foo' }, '3')),
          ])
          const saved = await wait(db.transaction('outbound').objectStore('outbound').get(key))
          return { roundTrip: (await saved.blob.text()) === 'something' }
        } catch (e) {
          return { roundTrip: false, error: e.name, message: e.message }
        } finally {
          db.close()
        }
      })),
    }),
    profile,
  )
}
console.log(out)
save(
  'native-blob' + (engines.length === 3 ? '' : '-' + engines.join('-')) + (profile ? '-profile' : ''),
  out,
)
