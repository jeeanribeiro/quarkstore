import { expect, test } from 'vitest'
import { simulate } from './tanstack-model'

// TANSTACK_SEEDS=100-400 runs other seeds.
const [first, last] = process.env.TANSTACK_SEEDS?.split('-').map(Number) ?? [1, 10]
test.each(Array.from({ length: last - first + 1 }, (_, i) => first + i))(
  'live queries show the rows of the table after random changes, seed %i',
  async (seed) => {
    expect(await simulate(seed, 50)).toBeGreaterThan(0)
  },
  40_000,
)
