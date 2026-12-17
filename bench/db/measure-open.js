// Test-only observer. Restore the prototype in the same stack that calls open.
// Register before and after the library's synchronous upgrade handler.
export async function measureOpen(open) {
  const now = () => performance.now()
  const original = IDBFactory.prototype.open
  let start, issued, upgrade, created, complete, success, request, pending
  IDBFactory.prototype.open = function (...args) {
    start = now()
    request = original.apply(this, args)
    issued = now()
    request.addEventListener('upgradeneeded', () => {
      upgrade = now()
      request.transaction.addEventListener('complete', () => {
        complete = now()
      })
    })
    request.addEventListener('success', () => {
      success = now()
    })
    return request
  }
  const t = now()
  try {
    pending = open()
    request?.addEventListener('upgradeneeded', () => {
      created = now()
    })
  } finally {
    IDBFactory.prototype.open = original
  }
  const handle = await pending
  const ready = now()
  if (![start, issued, upgrade, created, complete, success].every(Number.isFinite)) {
    handle.close()
    throw Error('Expected a new database and a complete upgrade')
  }
  const values = {
    call: issued - start,
    dispatch: upgrade - issued,
    schema: created - upgrade,
    commit: complete - created,
    success: success - complete,
    wrapper: start - t + ready - success,
    open: ready - t,
  }
  return {
    handle,
    metrics: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Math.round(v * 100) / 100])),
  }
}
