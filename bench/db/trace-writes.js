import * as current from '@quarkstore/db'
import { client } from './phone-timings.js'
import { nativeClient } from './native-client.js'

// This is a separate diagnostic pass. Never attach observers to the main
// timing run, shared database handles, or IndexedDB prototypes.
async function trace(handle, work) {
  const transaction = handle.transaction
  let started,
    issued,
    first,
    last,
    completed,
    requests = 0
  Object.defineProperty(handle, 'transaction', {
    configurable: true,
    value(...args) {
      if (started !== undefined) throw Error('Expected a single transaction')
      started = performance.now()
      const tx = transaction.apply(this, args)
      issued = performance.now()
      tx.addEventListener(
        'success',
        () => {
          last = performance.now()
          first ??= last
          requests++
        },
        true,
      )
      tx.addEventListener(
        'complete',
        () => {
          completed = performance.now()
        },
        true,
      )
      return tx
    },
  })
  try {
    const begin = performance.now()
    await work()
    const end = performance.now()
    if (!requests || completed === undefined) throw Error('Commit trace incomplete')
    // Cumulative stamps from the same origin avoid rounding the phases separately.
    return [
      requests,
      ...[started, issued, first, last, completed, end].map((v) => +(v - begin).toFixed(3)),
    ]
  } finally {
    delete handle.transaction
  }
}

export async function traceWrites(id, previous) {
  const name = 'qs-trace-' + id
  const providers = [
    ['quark', () => client(current, name)],
    ['native', () => nativeClient(name)],
    ['tracked', () => nativeClient(name, true)],
    ['previous', () => client(previous, name)],
  ].map(([label, make]) => [label, make(), make()])
  const samples = {},
    handles = []
  const row = (n) => ({ id: '1', status: 'open', n })
  let n = 0
  try {
    for (const [label, db, peer] of providers) {
      handles.push([await db.open(), await peer.open()])
      samples[label] = { put: [], update: [], updateFour: [], mixedUpdate: [], mixedPut: [] }
    }
    await providers[0][1].put([{ id: '0', status: 'open', n: 0 }, row(n)])
    for (let pass = 0; pass < 204; pass++) {
      for (let i = 0; i < 4; i++) {
        const k = (pass + i) % 4
        const [label, db, peer] = providers[k]
        const record = async (op, work, connection = 0) => {
          const data = await trace(handles[k][connection], work)
          if (pass >= 4) samples[label][op].push(data)
        }
        // Align the revision outside the trace after each provider handoff.
        await db.putOne(row(++n))
        for (const op of pass % 2 ? ['put', 'update'] : ['update', 'put']) {
          const next = op === 'put' ? row(++n) : null
          await record(op, next ? () => db.putOne(next) : () => db.update())
        }
        // Extra pairs target the rare stalls in individual puts and updates.
        if (pass >= 44) continue
        await record('updateFour', () => db.updateFour())
        // Match the handoff in the uninstrumented mixed workload. Use the
        // peer for the increment and return to the first writer for the put.
        await record('mixedUpdate', () => peer.update(), 1)
        const value = row(++n)
        await record('mixedPut', () => db.putOne(value))
      }
    }
    const db = providers[0][1]
    const count = (await db.get('0')).n,
      revision = await db.revision()
    // The first 44 passes run all operations. Another 160 run the alignment
    // put, single put and increment. Only three providers write revisions.
    if (count !== 4 * (44 * 6 + 160) || revision !== 1 + 3 * (44 * 6 + 160 * 3))
      throw Error('Commit trace counters mismatch')
    for (const [, first, second] of providers) {
      for (const connection of [first, second]) {
        if (
          (await connection.get('1')).n !== n ||
          (await connection.get('0')).n !== count ||
          (await connection.revision()) !== revision
        )
          throw Error('Commit trace state mismatch')
      }
    }
    return { samples, revision, count }
  } finally {
    for (const [, db, peer] of providers) {
      db.close()
      peer.close()
    }
  }
}
