import { defineConfig } from '@playwright/test'
const baseURL = 'http://127.0.0.1:4188' + (process.env.QUARKSTORE_BASE || '/')
export default defineConfig({
  testDir: 'tests/web',
  timeout: 45000,
  workers: 2,
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: {
    command: 'node scripts/serve.mjs 4188',
    url: baseURL,
    reuseExistingServer: false,
  },
  projects: ['chromium', 'firefox', 'webkit'].map((browserName) => ({
    name: browserName,
    use: { browserName: browserName as 'chromium' | 'firefox' | 'webkit' },
  })),
})
