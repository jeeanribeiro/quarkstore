import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['tests/*.test.ts'],
    setupFiles: ['fake-indexeddb/auto'],
    coverage: {
      provider: 'v8',
      include: ['packages/quarkstore/src/**/*.ts'],
      thresholds: { lines: 95, branches: 90 },
    },
  },
})
