import { engine, type Options } from './engine.js'
import { make, type Key, type Schema, type Change } from './store.js'
type Listener = (event: Change) => void
export function createSyncedStore<S extends object = Schema>(options: Options = {}) {
  const e = engine(options)
  const channel = new BroadcastChannel(
    JSON.stringify(['quarkstore', options.name ?? 'quarkstore', options.storeName ?? 'kv']),
  )
  const listeners = new Set<{ key: string | null; fn: Listener }>()
  let closed = false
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
  const store = make<S>(e, (event) => {
    if (!closed) {
      channel.postMessage(event)
      deliver(event)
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
      closed = true
      listeners.clear()
      channel.close()
      store.close()
    },
  }
}
