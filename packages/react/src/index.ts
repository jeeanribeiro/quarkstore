import { useEffect, useMemo, useRef, useSyncExternalStore, type DependencyList } from 'react'
import {
  live,
  queryKey,
  mutation,
  type Followable,
  type Live,
  type State,
  type ReadableQuery,
  type StatusSource,
} from '@quarkstore/reactive'

function disable<T>(data: T) {
  const idle = { data, loading: false },
    snapshot = () => idle
  return { listen: () => () => {}, getSnapshot: snapshot, getServerSnapshot: snapshot }
}
const noRows = disable([]),
  nothing = disable(undefined)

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
    () => (query ? live(query) : noRows),
    [query && query.db, query && queryKey(query)],
  )
  return useSnapshot<T[]>(stream, options?.keepPrevious)
}

type Options = { keepPrevious?: boolean }
export function useLive<T>(
  factory: () => Live<T>,
  deps: DependencyList,
  options?: Options,
): { data: T | undefined; loading: boolean; error?: unknown }
// A summary identifies itself, so it needs no dependency list.
export function useLive<T>(
  result: Followable<T> | null | undefined | false,
  options?: Options,
): { data: T | undefined; loading: boolean; error?: unknown }
export function useLive<T>(
  source: (() => Live<T>) | Followable<T> | null | undefined | false,
  second?: DependencyList | Options,
  third?: Options,
) {
  const factory = typeof source === 'function'
  const stream = useMemo(
    factory ? source : () => (source ? live(source) : nothing),
    factory ? (second as DependencyList) : [source && source.db, source && queryKey(source)],
  )
  return useSnapshot<T | undefined>(stream, (factory ? third : (second as Options))?.keepPrevious)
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
