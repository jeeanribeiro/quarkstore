import { readable, derived, type Readable } from 'svelte/store'
import {
  live,
  mutation,
  type Followable,
  type Live,
  type State,
  type ReadableQuery,
  type StatusSource,
} from '@quarkstore/reactive'

type Snapshot<T> = { data: T; loading: boolean; error?: unknown }
function observe<T>(
  input: Readable<Live<T, T> | undefined>,
  initial: T,
  keepPrevious = false,
): Readable<Snapshot<T>> {
  return derived(
    input,
    (stream, set, update) => {
      if (!stream) return set({ data: initial, loading: false })
      if (typeof window === 'undefined') return set(stream.getServerSnapshot())
      const render = () => {
        const next = stream.getSnapshot()
        if (next.loading && keepPrevious) update((prev) => ({ ...next, data: prev.data }))
        else set(next)
      }
      const stop = stream.listen(render)
      render()
      return stop
    },
    { data: initial, loading: true } as Snapshot<T>,
  )
}
type Input<T> = ReadableQuery<T> | null | undefined | false
export function createQuery<T>(
  query: Input<T> | Readable<Input<T>>,
  options?: { keepPrevious?: boolean },
): Readable<State<T>> {
  const source = query && 'subscribe' in query ? query : readable(query)
  return observe<T[]>(
    derived(source, (q) => (q ? live(q) : undefined)),
    [],
    options?.keepPrevious,
  )
}
export { createQuery as useQuery }

type Result<T> = Live<T> | Followable<T> | null | undefined | false
export function useLive<T>(
  source: Result<T> | Readable<Result<T>>,
  options?: { keepPrevious?: boolean },
) {
  const store: Readable<Result<T>> =
    source && !('getSnapshot' in source) && 'subscribe' in source
      ? source
      : readable(source as Result<T>)
  return observe<T | undefined>(
    derived(store, (value) => (value ? ('follow' in value ? live(value) : value) : undefined)),
    undefined,
    options?.keepPrevious,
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
