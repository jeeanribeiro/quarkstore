import { onScopeDispose, watch, shallowRef, toValue, computed, type MaybeRefOrGetter } from 'vue'
import {
  live,
  mutation,
  type Followable,
  type Live,
  type ReadableQuery,
  type StatusSource,
} from '@quarkstore/reactive'

function observe<T>(source: () => Live<T, T> | undefined, initial: T, keepPrevious = false) {
  const state = shallowRef<{ data: T; loading: boolean; error?: unknown }>({
    data: initial,
    loading: true,
  })
  const idle = { data: initial, loading: false }
  if (typeof window === 'undefined') state.value = source()?.getServerSnapshot() ?? idle
  else
    watch(
      source,
      (stream, _, dispose) => {
        if (!stream) {
          state.value = idle
          return
        }
        const update = () => {
          const next = stream.getSnapshot()
          state.value = next.loading && keepPrevious ? { ...next, data: state.value.data } : next
        }
        dispose(stream.listen(update))
        update()
      },
      { immediate: true },
    )
  return {
    data: computed(() => state.value.data),
    loading: computed(() => state.value.loading),
    error: computed(() => state.value.error),
  }
}
export function useQuery<T>(
  query: MaybeRefOrGetter<ReadableQuery<T> | null | undefined | false>,
  options?: { keepPrevious?: boolean },
) {
  return observe<T[]>(
    () => {
      const q = toValue(query)
      return q ? live(q) : undefined
    },
    [],
    options?.keepPrevious,
  )
}
export function useLive<T>(
  source: MaybeRefOrGetter<Live<T> | Followable<T> | null | undefined | false>,
  options?: { keepPrevious?: boolean },
) {
  return observe<T | undefined>(
    () => {
      const value = toValue(source)
      return value ? ('follow' in value ? live(value) : value) : undefined
    },
    undefined,
    options?.keepPrevious,
  )
}

export function useSyncStatus<T>(source: StatusSource<T>) {
  const status = shallowRef<T>(source.getStatus())
  if (typeof window !== 'undefined')
    onScopeDispose(
      source.subscribe((value) => {
        status.value = value
      }),
    )
  return status
}
export function useMutation<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const m = mutation(fn),
    state = useSyncStatus(m)
  return {
    mutate: m.mutate,
    data: computed(() => state.value.data),
    loading: computed(() => state.value.loading),
    error: computed(() => state.value.error),
  }
}
