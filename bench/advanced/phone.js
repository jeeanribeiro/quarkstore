import { probe, state } from './abort-probe.js'
import * as original from 'idb'
import * as next from '@quarkstore/idb'
import Dexie, { liveQuery } from '@quarkstore/dexie'
import Stock from 'dexie'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { useLiveQuery } from 'hooks-fixture'

export async function check(observed = {}) {
  const checks = []
  observed.step = 'open'
  const assert = (ok, name) => {
    if (!ok) throw Error(name)
    checks.push(name)
    observed.step = name
  }
  const name = 'qs-device-' + Date.now() + '-' + Math.random()
  let db, prior, stock, modern, root
  try {
    prior = await original.openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore('objects').createIndex('rank', 'rank')
      },
    })
    await prior.put('objects', { rank: 1, bytes: new Uint8Array([7, 2]) }, 'old')
    db = await next.openDB(name)
    assert((await db.getFromIndex('objects', 'rank', 1)).bytes[0] === 7, 'idb-index')
    const tx = db.transaction('objects', 'readwrite')
    await tx.store.put('abort', 't')
    tx.abort()
    assert(
      (await tx.done.then(
        () => false,
        (e) => e.name === 'AbortError',
      )) && (await db.get('objects', 't')) === undefined,
      'idb-abort',
    )
    await db.put('objects', { rank: 2 }, 'next')
    async function iterate(provider) {
      const keys = []
      for await (const cursor of provider.transaction('objects').store) keys.push(cursor.key)
      return keys.join(',')
    }
    observed.native = await new Promise((resolve, reject) => {
      const keys = []
      const req = next.unwrap(db).transaction('objects').objectStore('objects').openCursor()
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        if (!req.result) return resolve(keys.join(','))
        keys.push(req.result.key)
        req.result.continue()
      }
    })
    for (const [label, provider] of [
      ['original', prior],
      ['preview', db],
    ]) {
      try {
        observed[label] = await iterate(provider)
      } catch (e) {
        observed[label] = String(e.message).slice(0, 80)
      }
    }
    const cursorOk =
      observed.preview === 'next,old' &&
      observed.original === observed.preview &&
      observed.native === observed.preview
    observed.afterWrite = await state(next.unwrap(db))
    checks.push('idb-cursor')
    observed.step = 'idb-cursor'
    db.close()
    assert((await prior.get('objects', 'next')).rank === 2, 'idb-rollback')
    prior.close()
    db = await next.openDB(name)
    observed.afterReopen = await state(next.unwrap(db))
    db.close()
    for (const [label, provider, early] of [
      ['raw', null, false],
      ['commit', null, true],
      ['idb', original, false],
      ['qs', next, false],
    ]) {
      observed[label] = await probe(name + '-' + label, provider, early)
    }
    stock = new Stock(name + '-d')
    stock.version(1).stores({ rows: 'id,rank' })
    const ids = Array.from({ length: 80 }, (_, i) => i)
    await stock.table('rows').bulkPut(ids.map((id) => ({ id, rank: id })))
    stock.close()
    modern = new Dexie(name + '-d')
    modern.version(1).stores({ rows: 'id,rank' })
    const t = modern.table('rows')
    for (const step of [1, 4]) {
      const wanted = ids.filter((id) => id % step === 0)
      const found = await t
        .where('id')
        .anyOf([...wanted].reverse().concat(100, 0))
        .toArray()
      assert(String(found.map((row) => row.id)) === String(wanted), 'keys-' + step)
    }
    let aborted = false
    await modern
      .transaction('rw', t, async () => {
        await t.update(0, { rank: 99 })
        throw Error('cancel')
      })
      .catch((e) => {
        aborted = e.message === 'cancel'
      })
    assert(aborted && (await t.get(0)).rank === 0, 'dexie-abort')
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    function Counter() {
      const row = useLiveQuery(() => t.get(0), [])
      return React.createElement('span', null, row?.rank ?? 'pending')
    }
    const wait = async (val) => {
      const end = Date.now() + 10000
      while (el.textContent !== String(val)) {
        if (Date.now() > end) throw Error('hooks-timeout')
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
    }
    root.render(React.createElement(Counter))
    await wait(0)
    await t.update(0, { rank: 12 })
    await wait(12)
    assert(true, 'react-hook')
    root.unmount()
    root = null
    el.remove()
    const emissions = await new Promise((resolve, reject) => {
      const seen = []
      const sub = liveQuery(() => t.where('id').anyOf(ids).toArray()).subscribe({
        next(rows) {
          const value = rows[0].rank
          seen.push(value)
          if (seen.length === 1) t.update(0, { rank: 25 }).catch(reject)
          if (value === 25) {
            sub.unsubscribe()
            resolve(seen)
          }
        },
        error: reject,
      })
    })
    assert(String([...new Set(emissions)]) === '12,25', 'live-query')
    modern.close()
    await stock.open()
    assert((await stock.table('rows').get(0)).rank === 25, 'dexie-rollback')
    if (!cursorOk) throw Error('idb-cursor')
    if (
      observed.afterWrite !== '000' ||
      observed.afterReopen !== '000' ||
      ['raw', 'commit', 'idb', 'qs'].some((k) => observed[k] !== '000|000|000')
    )
      throw Error('abort-visibility')
    return checks
  } finally {
    root?.unmount()
    db?.close()
    prior?.close()
    stock?.close()
    modern?.close()
    await original.deleteDB(name)
    await Dexie.delete(name + '-d')
  }
}
