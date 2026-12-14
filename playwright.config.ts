import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/web',
  timeout: 45000,
  workers: 2,
  use: { baseURL: 'http://127.0.0.1:4188', trace: 'retain-on-failure' },
  webServer: {
    command: 'node scripts/serve.mjs 4188',
    url: 'http://127.0.0.1:4188/',
    reuseExistingServer: false,
  },
  projects: ['chromium', 'firefox', 'webkit'].map((browserName) => ({
    name: browserName,
    use: { browserName: browserName as 'chromium' | 'firefox' | 'webkit' },
  })),
})
