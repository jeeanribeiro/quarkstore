import { engine, type Options } from './engine.js'
import { make, type Key, type Schema, type Change } from './store.js'
type Listener = (event: Change) => void
export function createSyncedStore<S extends object = Schema>(options: Options = {}) {
  const e = engine(options)
  const channel = new BroadcastChannel(
    JSON.stringify(['quarkstore', options.name ?? 'quarkstore', options.storeName ?? 'kv']),
  )
  const listeners = new Set<{ key: string | null; fn: Listener }>()
  let closed = false,
    pending = 0
  function deliver(event: Change) {
    if (!event || !['set', 'delete', 'clear'].includes(event.type) || !Array.isArray(event.keys)) return
    for (const { key, fn } of [...listeners]) {
      if (key === null || event.type === 'clear' || event.keys.includes(key)) {
        try {
          fn({ ...event, keys: [...event.keys] })
        } catch (error) {
          console.error(error)
        }
      }
    }
  }
  channel.onmessage = ({ data }) => deliver(data)
  // Closing a handle unsubscribes immediately. The sender must outlive all
  // writes it already accepted, including writes in different transactions.
  const store = make<S>(e, async (type, keys, promise) => {
    if (closed) return promise
    pending++
    try {
      const value = await promise
      if (typeof keys === 'string') keys = [keys]
      if (keys.length || type === 'clear') {
        const event = { type, keys }
        channel.postMessage(event)
        if (!closed) deliver(event)
      }
      return value
    } finally {
      if (--pending === 0 && closed) channel.close()
    }
  })
  return {
    ...store,
    watch(key: Key<S> | null, fn: Listener) {
      if (closed) throw new Error('Store closed')
      const subscription = { key, fn }
      listeners.add(subscription)
      return () => {
        listeners.delete(subscription)
      }
    },
    close() {
      if (closed) return
      closed = true
      listeners.clear()
      channel.onmessage = null
      if (!pending) channel.close()
      store.close()
    },
  }
}
