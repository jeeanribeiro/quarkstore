import { onScopeDispose, watch, shallowRef, toValue, computed, type MaybeRefOrGetter } from 'vue'
import { live, mutation, type State, type ReadableQuery, type StatusSource } from '@quarkstore/reactive'
export function useQuery<T>(query: MaybeRefOrGetter<ReadableQuery<T>>) {
  const state = shallowRef<State<T>>({ data: [], loading: true })
  if (typeof window !== 'undefined')
    watch(
      () => toValue(query),
      (value, _, dispose) => {
        const stream = live(value)
        const update = () => {
          state.value = stream.getSnapshot()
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
