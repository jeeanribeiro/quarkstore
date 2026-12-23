import { defineConfig } from 'vitest/config'
import { sources } from './vitest.sources'
export default defineConfig({
  resolve: { alias: sources },
  test: {
    include: ['tests/{db,migrate,reactive,sync,platform*}.test.ts'],
    setupFiles: ['fake-indexeddb/auto'],
    coverage: {
      provider: 'v8',
      thresholds: { branches: 95, lines: 95 },
      reportsDirectory: 'coverage/platform',
      include: ['packages/{db,reactive,react,vue,svelte,devtools,sync}/src/**/*.ts'],
      reporter: ['text', 'json-summary', 'html'],
    },
  },
})
