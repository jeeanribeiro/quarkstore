export function instrument<T extends object>(target: T) {
  function fresh() {
    return { calls: 0, errors: 0, totalMs: 0, maxMs: 0 }
  }
  let metrics = fresh()
  const store = new Proxy(target, {
    get(obj, prop, receiver) {
      const fn = Reflect.get(obj, prop, receiver)
      if (typeof fn !== 'function' || prop === 'close' || prop === 'watch') return fn
      return (...args: unknown[]) => {
        const start = performance.now(),
          m = metrics
        m.calls++
        function finish() {
          const elapsed = performance.now() - start
          m.totalMs += elapsed
          m.maxMs = Math.max(m.maxMs, elapsed)
        }
        try {
          const value = fn.apply(obj, args)
          if (value instanceof Promise)
            return value.then(
              (v) => {
                finish()
                return v
              },
              (err) => {
                finish()
                m.errors++
                throw err
              },
            )
          finish()
          return value
        } catch (err) {
          finish()
          m.errors++
          throw err
        }
      }
    },
  })
  return {
    store,
    stats: () => ({ ...metrics }),
    reset() {
      metrics = fresh()
    },
    estimate: async () => globalThis.navigator?.storage?.estimate?.(),
  }
}
