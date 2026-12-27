import { onTestFinished, vi } from 'vitest'

const holdsFile = (value: any, seen = new Set()): boolean => {
  if (value instanceof Blob) return true
  if (!value || typeof value !== 'object' || seen.has(value)) return false
  seen.add(value)
  const items = value instanceof Map ? [...value].flat() : Object.values(value)
  return [...items, ...(value instanceof Set ? value : [])].some((item) => holdsFile(item, seen))
}

/**
 * Until the test ends, IndexedDB treats a Blob like a private window of WebKit. The browser
 * refuses it after put() has returned and aborts the transaction. After an early commit() the
 * transaction completes without the value. Behind another request on its way, a refused Blob
 * blocks the table until the page is loaded again. Here that is an error with a clear message.
 */
export function privateWindow({ vendor = 'Apple Computer, Inc.' } = {}) {
  vi.stubGlobal('navigator', { vendor })
  const refused: unknown[] = []
  const files = new WeakSet<IDBRequest>()
  const spies = [
    [IDBObjectStore.prototype, 'put'],
    [IDBObjectStore.prototype, 'add'],
    [IDBCursor.prototype, 'update'],
  ].map(([target, name]) => {
    const native = (target as any)[name as string]
    return vi.spyOn(target as any, name as any).mockImplementation(function (
      this: any,
      ...args: any[]
    ) {
      const [value] = args
      if (!holdsFile(value)) return native.apply(this, args)
      const store = this instanceof IDBCursor ? this.source : this
      const tx = store.transaction
      // The browser itself holds back whatever follows a Blob.
      const before = tx._requests.at(-1)
      if (before && !files.has(before.request))
        throw Error('The browser would never end this transaction')
      const request: IDBRequest = tx._execRequestAsync({
        source: store,
        operation() {
          refused.push(value)
          throw new DOMException('Error preparing Blob/File data', 'UnknownError')
        },
      })
      files.add(request)
      const committed = () => tx._state === 'committing'
      request.addEventListener('error', (event) => committed() && event.preventDefault())
      return request
    })
  })
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore()
    vi.unstubAllGlobals()
  })
  return refused
}
