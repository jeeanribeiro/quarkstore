import { useEffect, useMemo, useRef, useSyncExternalStore, type DependencyList } from 'react'
import {
  live,
  queryKey,
  mutation,
  type Live,
  type State,
  type ReadableQuery,
  type StatusSource,
} from '@quarkstore/reactive'

const idle = { data: [], loading: false }
const snapshot = () => idle
const disabled = { listen: () => () => {}, getSnapshot: snapshot, getServerSnapshot: snapshot }

function useSnapshot<T>(
  stream: Pick<Live<unknown, T>, 'listen' | 'getSnapshot' | 'getServerSnapshot'>,
  keepPrevious = false,
) {
  const state = useSyncExternalStore(stream.listen, stream.getSnapshot, stream.getServerSnapshot)
  const previous = useRef(state.data)
  // Only a committed render can become the previous result.
  useEffect(() => {
    if (!state.loading) previous.current = state.data
  }, [state])
  return keepPrevious && state.loading ? { ...state, data: previous.current } : state
}

export function useQuery<T>(
  query: ReadableQuery<T> | null | undefined | false,
  options?: { keepPrevious?: boolean },
): State<T> {
  const stream = useMemo(
    () => (query ? live(query) : disabled),
    [query && query.db, query && queryKey(query)],
  )
  return useSnapshot<T[]>(stream, options?.keepPrevious)
}

export function useLive<T>(
  factory: () => Live<T>,
  deps: DependencyList,
  options?: { keepPrevious?: boolean },
) {
  const stream = useMemo(factory, deps)
  return useSnapshot<T | undefined>(stream, options?.keepPrevious)
}

export function useSyncStatus<T>(source: StatusSource<T>) {
  return useSyncExternalStore(source.subscribe, source.getStatus, source.getStatus)
}
export function useMutation<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const ref = useMemo(() => ({ fn }), [])
  ref.fn = fn
  const m = useMemo(() => mutation((...args: A) => ref.fn(...args)), [ref])
  return { ...useSyncStatus(m), mutate: m.mutate }
}
