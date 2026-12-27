import { defineConfig } from 'vitest/config'
import { sources } from './vitest.sources'
export default defineConfig({
  resolve: { alias: sources },
  test: {
    include: ['tests/*.test.ts'],
    setupFiles: ['fake-indexeddb/auto'],
    // A slow machine needs more than the default of 5 s for the longest tests. One that runs out of
    // time keeps going and disturbs the clock of the next.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['packages/{db,reactive,react,vue,svelte,devtools,sync,tanstack-db}/src/**/*.ts'],
      thresholds: { lines: 95, branches: 95 },
    },
  },
})
