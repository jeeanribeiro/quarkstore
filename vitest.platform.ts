import { defineConfig } from 'vitest/config'
import { sources } from './vitest.sources'
export default defineConfig({
  resolve: { alias: sources },
  test: {
    include: ['tests/{db,migrate,reactive,sync,platform*}.test.ts'],
    setupFiles: ['fake-indexeddb/auto'],
    // A slow machine needs more than the default of 5 s for the longest tests. One that runs out of
    // time keeps going and disturbs the clock of the next.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      thresholds: { branches: 95, lines: 95 },
      reportsDirectory: 'coverage/platform',
      include: ['packages/{db,reactive,react,vue,svelte,devtools,sync,tanstack-db}/src/**/*.ts'],
      reporter: ['text', 'json-summary', 'html'],
    },
  },
})
