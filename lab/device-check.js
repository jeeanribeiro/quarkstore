// Portable browser smoke test. Its only persistent state is a random test database.
export async function deviceCheck(core, sync) {
  const token = Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16)).join('')
  const name = 'qs-device-' + token
  const db = core.createStore({ name })
  const tx = core.createStore({ name, batching: 'atomic' })
  const a = sync.createSyncedStore({ name }),
    b = sync.createSyncedStore({ name })
  const checks = []
  const check = (condition, id) => {
    if (!condition) throw Error(id)
    checks.push(id)
  }
  const started = performance.now()
  try {
    const keys = Array.from({ length: 100 }, (_, i) => 'file-' + String(i).padStart(4, '0') + '.txt')
    await db.setMany(Array.from({ length: 1000 }, (_, i) => [keys[i % keys.length], i]))
    const values = await db.getMany(keys.filter((_, i) => i % 2 === 0).reverse())
    check(values.length === 50 && values.every((x, i) => x === 998 - i * 2), 'sparse')
    await db.set('bin', new Uint8Array([0, 27, 255]))
    const bin = await tx.get('bin')
    check(bin instanceof Uint8Array && bin.length === 3 && bin[2] === 255, 'binary')
    const bad = await Promise.allSettled([tx.set('x', 1), tx.set('bad', () => {}), tx.set('bad', 2)])
    check(
      bad.every((x) => x.status === 'rejected') && !(await db.has('x')) && !(await db.has('bad')),
      'rollback',
    )
    const isolated = await Promise.allSettled([db.set('ok', 1), db.set('bad', () => {})])
    check(
      isolated[0].status === 'fulfilled' &&
        isolated[1].status === 'rejected' &&
        (await tx.get('ok')) === 1,
      'isolation',
    )
    const counter = await Promise.all(
      Array.from({ length: 60 }, (_, i) => (i % 2 ? tx : db).update('n', (x) => (x ?? 0) + 1)),
    )
    check(
      counter.every((n, i) => n === i + 1),
      'counter',
    )
    const events = []
    b.watch(null, (e) => events.push(...e.keys))
    const work = [a.set('last', 2), a.set('bad', () => {}), a.update('last', (x) => x + 1)]
    a.close()
    const statuses = await Promise.allSettled(work)
    for (let i = 0; i < 100 && events.length < 2; i++) await new Promise((r) => setTimeout(r, 30))
    check(
      statuses.map((s) => s.status).join(',') === 'fulfilled,rejected,fulfilled' &&
        events.join(',') === 'last,last' &&
        (await db.get('last')) === 3,
      'sync-close',
    )
    b.close()
    db.close()
    tx.close()
    const reopened = core.createStore({ name })
    try {
      check(
        (await reopened.get('n')) === 60 &&
          (await reopened.get('last')) === 3 &&
          (await reopened.count()) === 104,
        'reopen',
      )
    } finally {
      reopened.close()
    }
  } finally {
    a.close()
    b.close()
    db.close()
    tx.close()
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  }
  return { checks, ms: Math.round(performance.now() - started) }
}
