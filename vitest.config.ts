import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['tests/*.test.ts'],
    setupFiles: ['fake-indexeddb/auto'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['packages/{db,reactive,react,vue,svelte,devtools,sync}/src/**/*.ts'],
      thresholds: { lines: 95, branches: 95 },
    },
  },
})
