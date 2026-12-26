import { defineConfig } from '@playwright/test'
// Windows can reserve a range of ports that includes the default one.
const port = process.env.WEB_PORT || '4188'
const baseURL = 'http://127.0.0.1:' + port + (process.env.QUARKSTORE_BASE || '/')
export default defineConfig({
  testDir: 'tests/web',
  timeout: 45000,
  workers: 2,
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: {
    command: 'node scripts/serve.mjs ' + port,
    url: baseURL,
    reuseExistingServer: false,
  },
  projects: ['chromium', 'firefox', 'webkit'].map((browserName) => ({
    name: browserName,
    use: { browserName: browserName as 'chromium' | 'firefox' | 'webkit' },
  })),
})
