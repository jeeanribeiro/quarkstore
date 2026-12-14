// Executed inside a fresh page. Keep both providers in the same origin so each
// read-back also checks that the other package can open the data.
export async function setupIdb(modules, compact) {
  const count = compact ? 16 : 256
  const draws = modules.map((m) => new m.LocalIndexedDb('test'))
  const queues = modules.map((m) => new m.QueueDb())
  const expiry = modules.map((m) => new m.CacheTimestampsModel('assets'))
  const rows = Array.from({ length: count }, (_, i) => ({
    id: 'shape:' + String(i).padStart(4, '0'),
    typeName: 'shape',
    type: 'geo',
    x: i * 12,
    y: i,
    props: { text: 'x'.repeat(200) },
  }))
  const snapshot = Object.fromEntries(rows.map((row) => [row.id, row]))
  const payload = {
    schema: { serialize: () => ({ schemaVersion: 2, sequences: { a: 1 } }) },
    snapshot,
    sessionId: 's1',
    sessionStateSnapshot: { currentPageId: 'page:1' },
  }
  const subset = rows.slice(0, compact ? 4 : 32)
  const urls = rows.slice(0, compact ? 8 : 64).map((_, i) => '/asset-' + i)
  let revision = 0,
    key = 0
  const check = (ok) => {
    if (!ok) throw Error('Cross-provider verification failed')
  }
  await Promise.all(draws.map((d) => d.pending()))
  await draws[0].storeSnapshot(payload)
  for (const q of queues) await q.getDb()
  for (const m of expiry) await m.getDb()
  await Promise.all(urls.map((url, i) => expiry[0].setTimestamp(url, 100 + i)))
  for (const [i, url] of urls.slice(0, 8).entries())
    await queues[0].addEntry({ id: i + 1, url, queueName: 'offline' })
  const verify = (data) => {
    check(
      data.records.length === count &&
        data.records.every(
          (row, i) =>
            row.id === rows[i].id && row.x === rows[i].x && row.props.text === rows[i].props.text,
        ),
    )
    check(data.sessionStateSnapshot.currentPageId === 'page:1' && data.schema.schemaVersion === 2)
  }
  return {
    snapshot: {
      run(i) {
        rows[0].x = ++revision
        return draws[i].storeSnapshot(payload)
      },
      async verify(i) {
        verify(await draws[1 - i].load({ sessionId: 's1' }))
      },
    },
    change: {
      run(i) {
        const updated = {}
        for (const row of subset) {
          const old = { ...row }
          row.x = ++revision
          updated[row.id] = [old, row]
        }
        return draws[i].storeChanges({ ...payload, changes: { updated, added: {}, removed: {} } })
      },
      async verify(i) {
        verify(await draws[1 - i].load({ sessionId: 's1' }))
      },
    },
    load: {
      run: (i) => draws[i].load({ sessionId: 's1' }),
      verify: (i, data) => verify(data),
    },
    timestamps: {
      run: (i) => Promise.all(urls.map((url) => expiry[i].getTimestamp(url))),
      verify: (i, result) =>
        check(result.length === urls.length && result.every((v, k) => v === 100 + k)),
    },
    queueIndex: {
      run: (i) =>
        Promise.all(
          Array.from({ length: compact ? 8 : 32 }, () => queues[i].getAllEntriesByQueueName('offline')),
        ),
      verify: (i, groups) =>
        check(groups.every((group) => group.length === 8 && group.every((row, j) => row.id === j + 1))),
    },
    queueDelete: {
      async prepare(i) {
        key += 100
        await Promise.all(
          urls.map((url, j) => queues[1 - i].addEntry({ id: key + j, url, queueName: 'delete' })),
        )
        check((await queues[i].getEntryCountByQueueName('delete')) === urls.length)
      },
      run: (i) => Promise.all(urls.map((_, j) => queues[i].deleteEntry(key + j))),
      async verify(i) {
        check(
          (await queues[1 - i].getEntryCountByQueueName('delete')) === 0 &&
            (await queues[1 - i].getEntryCountByQueueName('offline')) === 8,
        )
      },
    },
  }
}
