// This script runs in a dedicated worker owned by a single batch writer.
import { createStore } from './src/index.ts'
import { setManySettled } from './src/batch.ts'
let store
self.onmessageerror = () => {
  throw new Error('Failed to receive file batch')
}
self.onmessage = async ({ data: { id, dbName, storeName, entries } }) => {
  try {
    store ??= createStore(dbName, storeName)
    const results = await setManySettled(entries, store)
    self.postMessage({ id, results })
  } catch (error) {
    self.postMessage({
      id,
      error: { name: error?.name || 'Error', message: String(error?.message ?? error) },
    })
  }
}
