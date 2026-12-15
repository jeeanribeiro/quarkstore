import { useMemo, useSyncExternalStore } from 'react'
import { live, queryKey, mutation, type ReadableQuery, type StatusSource } from '@quarkstore/reactive'
export function useQuery<T>(query: ReadableQuery<T>) {
  const stream = useMemo(() => live(query), [query.db, queryKey(query)])
  return useSyncExternalStore(stream.listen, stream.getSnapshot, stream.getServerSnapshot)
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
