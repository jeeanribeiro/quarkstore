import { readable, derived, type Readable } from 'svelte/store'
import { live, mutation, type State, type ReadableQuery, type StatusSource } from '@quarkstore/reactive'
export function createQuery<T>(
  query: ReadableQuery<T> | Readable<ReadableQuery<T>>,
): Readable<State<T>> {
  const input = 'subscribe' in query ? query : readable(query)
  return derived(
    input,
    (q, set) => {
      const stream = live(q)
      const update = () => set(stream.getSnapshot())
      if (typeof window === 'undefined') {
        set(stream.getServerSnapshot())
        return
      }
      const stop = stream.listen(update)
      update()
      return stop
    },
    { data: [], loading: true } as State<T>,
  )
}
export function createSyncStatus<T>(source: StatusSource<T>) {
  return readable(source.getStatus(), (set) =>
    typeof window !== 'undefined' ? source.subscribe(set) : undefined,
  )
}
export function createMutation<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const m = mutation(fn)
  return { ...createSyncStatus(m), mutate: m.mutate }
}
