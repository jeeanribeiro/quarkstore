import { check as databases } from './phone.js'
import { createStore } from '@quarkstore/core'
import lf from '@quarkstore/localforage'
import previous from 'localforage'
import * as compact from '@quarkstore/idb-keyval/compact'
import * as kv from '@quarkstore/idb-keyval'
import { createBatchWriter, setManySettled, getManyDense } from '@quarkstore/idb-keyval/batch'
import * as original from 'idb-keyval'
import Dexie, { liveQuery } from '@quarkstore/dexie'
import { exportDB, importInto } from '@quarkstore/dexie/export-import'
import { portableBlobs, probeNativeBlobs } from '@quarkstore/dexie/portable-blobs'

const rejected = (promise) =>
  promise.then(
    () => false,
    () => true,
  )
const drop = (name) => kv.promisifyRequest(indexedDB.deleteDatabase(name))

// Each invocation owns only its freshly named test databases.
export async function check(observed) {
  const prefix = 'qs-check-' + Date.now() + '-' + Math.random()
  const checks = []
  function assert(test, label) {
    if (!test) throw Error(label)
    checks.push(label)
    observed.step = label
  }
  observed.step = 'core-open'
  const options = { name: prefix + '-core' }
  let db = createStore(options)
  try {
    const writes = await Promise.allSettled([
      db.set('one', 1),
      db.set('invalid', () => {}),
      db.set('two', 2),
    ])
    assert(writes.map((x) => x.status).join() === 'fulfilled,rejected,fulfilled', 'core-independent')
    assert(
      (await rejected(
        db.setMany([
          ['one', 0],
          ['invalid', () => {}],
        ]),
      )) && (await db.get('one')) === 1,
      'core-rollback',
    )
    await Promise.all(Array.from({ length: 8 }, () => db.update('one', (x) => x + 1)))
    assert((await db.get('one')) === 9, 'core-update')
    await db.set('bytes', new Uint8Array([4, 7]))
    db.close()
    db = createStore(options)
    const [two, bytes, missing, one] = await db.getMany(['two', 'bytes', 'invalid', 'one'])
    assert(two === 2 && bytes[1] === 7 && missing === undefined && one === 9, 'core-reopen')
  } finally {
    db.close()
    await drop(options.name)
  }

  observed.step = 'localforage-open'
  const opts = { name: prefix + '-lf', storeName: 'posts', driver: previous.INDEXEDDB }
  const old = previous.createInstance(opts)
  const next = lf.createInstance({ ...opts, existingOnly: true })
  try {
    await old.setItem('draft', { text: 'alpha' })
    assert((await next.getItem('draft')).text === 'alpha', 'lf-read')
    let called = 0
    await next.setItem('bytes', new Uint8Array([3, 8]), (err, bytes) => {
      if (!err && bytes[1] === 8) called++
    })
    assert(called === 1 && (await old.getItem('bytes'))[0] === 3, 'lf-callback')
    await next.setItem('blob', new Blob(['persist']))
    assert((await old.getItem('blob')).size === 7, 'lf-blob')
    next.close()
    assert((await old.length()) === 3 && (await old.getItem('absent')) === null, 'lf-rollback')
  } finally {
    next.close()
    await old.dropInstance({ name: opts.name })
  }
  const local = lf.createInstance({ name: prefix + '-local', driver: lf.LOCALSTORAGE })
  try {
    await local.setItem('bin', new Uint8Array([4, 6]))
    assert((await local.getItem('bin'))[1] === 6, 'lf-localstorage')
  } finally {
    await local.removeItem('bin')
    local.close()
  }

  observed.step = 'keyval-open'
  const name = prefix + '-kv'
  const use = kv.createStore(name, 'kv')
  try {
    const keys = [1, '1', ['n', 2], new Date(123), new Uint8Array([1, 2])]
    await original.setMany(
      keys.map((k, i) => [k, { i }]),
      use,
    )
    const rows = await kv.getMany([...keys, 1, 'none'], use)
    assert(rows.map((r) => r?.i).join() === '0,1,2,3,4,0,' && rows[0] !== rows[5], 'kv-types')
    assert(
      (await rejected(
        kv.setMany(
          [
            [1, 9],
            ['bad', () => {}],
          ],
          use,
        ),
      )) && (await original.get(1, use)).i === 0,
      'kv-rollback',
    )
    await Promise.all(Array.from({ length: 10 }, () => kv.update('n', (x) => (x || 0) + 1, use)))
    assert((await original.get('n', use)) === 10, 'kv-update')
    const request = indexedDB.open(name, 2)
    const upgraded = await kv.promisifyRequest(request)
    upgraded.close()
    assert((await kv.entries(use)).length === 6 && (await kv.get('n', use)) === 10, 'kv-upgrade')
    await kv.delMany([1, '1'], use)
    assert((await original.keys(use)).length === 4, 'kv-reopen')
    const ids = Array.from({ length: 48 }, (_, i) => 'file-' + i)
    await kv.set(ids[23], 'old', use)
    const results = await setManySettled(
      ids.map((id, i) => [id, i === 23 ? () => 0 : i]),
      use,
    )
    const files = await getManyDense(ids, use)
    assert(
      results.every((x, i) => x.status === (i === 23 ? 'rejected' : 'fulfilled')) &&
        files.every((x, i) => x === (i === 23 ? 'old' : i)),
      'kv-settled',
    )
    const small = compact.createStore(name, 'kv')
    await compact.setMany(
      [
        [1, { a: 1 }],
        ['1', { a: 2 }],
      ],
      small,
    )
    const values = await original.getMany(['1', 1], use)
    await original.set('small', 4, use)
    const copies = await compact.getMany(['small', 1, 1], small)
    assert(
      !(
        values[0]?.a !== 2 ||
        values[1]?.a !== 1 ||
        copies[0] !== 4 ||
        copies[1] === copies[2] ||
        !(await rejected(
          compact.setMany(
            [
              ['small', 9],
              ['bad', () => 0],
            ],
            small,
          ),
        )) ||
        (await compact.get('small', small)) !== 4
      ),
      'kv-compact',
    )
    observed.compact = 'pass'
    const dbUpgrade = indexedDB.open(name, 3)
    dbUpgrade.onupgradeneeded = () =>
      dbUpgrade.transaction.objectStore('kv').createIndex('byCode', 'code', { unique: true })
    const opened = await kv.promisifyRequest(dbUpgrade)
    opened.close()
    const writer = createBatchWriter(
      name,
      'kv',
      () => new Worker(location.pathname.replace(/\/$/, '') + '/batch-worker.js'),
    )
    try {
      const committed = await writer.write([
        ['w1', { code: 41 }],
        ['w2', { code: 42 }],
      ])
      const conflict = await writer
        .write([
          ['w1', { code: 44 }],
          ['w2', { code: 44 }],
        ])
        .then(
          () => '',
          (e) => e.name,
        )
      const values = await original.getMany(['w1', 'w2'], small)
      observed.worker = conflict
      assert(
        committed.every((r) => r.status === 'fulfilled') &&
          conflict === 'ConstraintError' &&
          values[0]?.code === 41 &&
          values[1]?.code === 42,
        'kv-worker',
      )
    } finally {
      writer.close()
    }
    observed.nativeBlobs = String(await probeNativeBlobs())
  } finally {
    await drop(name)
  }

  const handles = []
  try {
    for (const maxConnections of [10, 10, 10, 10, 10, 3, 3]) {
      const handle = new Dexie(prefix + '-connections', { maxConnections })
      handles.push(handle)
      handle.version(1).stores({ rows: 'id' })
      await handle.open()
      if (Dexie.connections.length > maxConnections) throw Error('max-connections')
    }
    assert(
      Dexie.connections.length === 3 && Dexie.connections.every((item, i) => item === handles[i + 4]),
      'max-connections',
    )
  } finally {
    handles.forEach((h) => h.close())
    await Dexie.delete(prefix + '-connections')
  }
  const make = (suffix) => {
    const transferDB = new Dexie(prefix + suffix, { addons: [portableBlobs] })
    transferDB.version(1).stores({ rows: 'id' })
    return transferDB
  }
  const transferDB = make('-portable')
  const copy = make('-import')
  try {
    let calls = 0
    const early = liveQuery(() => ++calls).subscribe({ start: (s) => s.unsubscribe() })
    const failure = await new Promise((resolve) => {
      const subscription = liveQuery(() => {
        throw Error('expected')
      }).subscribe({
        error(error) {
          subscription.unsubscribe()
          resolve(error.message)
        },
      })
    })
    assert(early.closed && calls === 0 && failure === 'expected', 'live-cancel')
    const text = 'Data \u2603 \u{1F4BE}'.repeat(2500)
    const rows = transferDB.table('rows')
    await rows.put({ id: 1, text, blob: new Blob(['abc'], { type: 'text/plain' }) })
    await transferDB
      .transaction('rw', rows, async () => {
        await rows.add({ id: 2, blob: new Blob(['discard']) })
        await rows.add({ id: 1 })
      })
      .catch((error) => {
        if (error.name !== 'ConstraintError') throw error
      })
    assert((await rows.count()) === 1, 'portable-rollback')
    await copy.open()
    await importInto(copy, await exportDB(transferDB), { acceptNameDiff: true, chunkSizeBytes: 127 })
    copy.close()
    await copy.open()
    const item = await copy.table('rows').get(1)
    assert(item.text === text, 'unicode-import')
    assert(item.blob.type === 'text/plain' && (await item.blob.text()) === 'abc', 'portable-blob')
  } finally {
    await Promise.all([transferDB.delete(), copy.delete()])
  }
  return checks.concat(await databases(observed))
}
