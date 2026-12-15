import { test, expect, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live, mutation, optimistic } from '../packages/reactive/src/index'
test('committed top 50 stays full, shared subscriptions and stale reads', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { tasks: table<{ id: number; status: string }>().primaryKey('id').index('status') },
  })
  await db.tasks.bulkPut(Array.from({ length: 60 }, (_, id) => ({ id, status: 'open' })))
  const q = db.tasks.where({ status: 'open' }).limit(50),
    query = live(q)
  const spy = vi.spyOn(q, 'toArray')
  const lengths: number[] = []
  const sub = query.subscribe((rows) => lengths.push(rows.length))
  const twin = live(db.tasks.where({ status: 'open' }).limit(50)).subscribe(() => {})
  await vi.waitFor(() => expect(lengths).toEqual([50]))
  await db.tasks.put({ id: 100, status: 'closed' })
  expect(spy).toHaveBeenCalledTimes(1)
  await db.tasks.update(1, (row) => ({ ...row, status: 'closed' }))
  await vi.waitFor(() => expect(lengths).toEqual([50, 50]))
  expect(query.getSnapshot().data.at(-1)?.id).toBe(50)
  await db.tasks.add({ id: -1, status: 'open' })
  expect(query.getSnapshot().data[0].id).toBe(-1)
  expect(spy).toHaveBeenCalledTimes(2)
  const stale = query.refresh()
  await query.refresh()
  await stale
  expect(lengths).toEqual([50, 50, 50, 50])
  sub.unsubscribe()
  twin.unsubscribe()
  expect(query.getSnapshot().loading).toBe(true)
  db.close()
})
test('mutations and explicit optimistic rollback', async () => {
  let mark = 0
  const m = mutation(async (x: number) => {
    if (x < 0) throw Error('no')
    return x
  })
  const stop = m.subscribe(() => {})
  expect(await m.mutate(3)).toBe(3)
  await expect(
    optimistic(
      () => {
        mark = 1
        return () => {
          mark = 0
        }
      },
      () => m.mutate(-1),
    ),
  ).rejects.toThrow('no')
  expect(mark).toBe(0)
  expect(m.getStatus().error).toBeDefined()
  stop()
})
