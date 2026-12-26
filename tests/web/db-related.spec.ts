import { test, expect, type Page } from '@playwright/test'
import { build } from 'esbuild'

// The phone page runs the same cases on real devices.
const bundled = build({
  entryPoints: ['bench/db/related-checks.js'],
  format: 'iife',
  globalName: 'Checks',
  bundle: true,
  write: false,
  tsconfigRaw: {},
})
async function open(page: Page) {
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: (await bundled).outputFiles[0].text })
}
async function board(page: Page, name: string) {
  await open(page)
  await page.evaluate((name) => {
    const { openBoard, watchBoard } = (window as any).Checks
    const db = openBoard(name)
    Object.assign(window, { db, board: watchBoard(db) })
  }, name)
}

test('related rows and totals follow the edits of this tab and of another one', async ({
  page,
  context,
}) => {
  const name = 'related-' + crypto.randomUUID(),
    other = await context.newPage()
  await board(page, name)
  await page.evaluate(() => (window as any).Checks.fillBoard((window as any).db))
  await board(other, name)
  const same = async () => {
    for (const tab of [page, other])
      expect(await tab.evaluate(() => (window as any).board.difference())).toBe('')
  }
  await same()
  await page.evaluate(() => Object.assign((window as any).board.reads, { patch: 0, invalidate: 0 }))
  for (let seed = 1; seed <= 24; seed++) {
    // Most edits happen here. Those of the other tab arrive as a message without their rows.
    await (seed % 4 ? page : other).evaluate(
      (seed) => (window as any).Checks.editBoard((window as any).db, seed),
      seed,
    )
    await same()
  }
  const reads = await page.evaluate(() => (window as any).board.reads)
  // The edits of this tab did not read the lists again.
  expect(reads.patch).toBeGreaterThan(reads.invalidate)
  for (const tab of [other, page]) await tab.evaluate(() => (window as any).board.close())
  await page.evaluate((name) => void indexedDB.deleteDatabase(name), name)
})

test('large results arrive complete in batches, whatever repeats in an index', async ({ page }) => {
  await open(page)
  const { result, expected } = await page.evaluate(() =>
    (window as any).Checks.readBatches('batches-' + crypto.randomUUID()),
  )
  expect(result).toEqual(expected)
})

test('thousands of live queries on one page all keep following', async ({ page, browserName }) => {
  await open(page)
  // WebKit on Windows answers one IndexedDB request per frame.
  const count = browserName === 'webkit' ? 200 : 3000
  const behind = await page.evaluate(
    (count) => (window as any).Checks.followMany('many-' + crypto.randomUUID(), count),
    count,
  )
  expect(behind).toEqual(Array(21).fill(0))
})
