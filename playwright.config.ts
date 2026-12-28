import { defineConfig } from '@playwright/test'
const baseURL = 'http://127.0.0.1:39219'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 65000,
  use: {
    baseURL,
    channel: 'chrome',
    viewport: { width: 1380, height: 880 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      process.env.LUMINA_PACKAGED === 'staged'
        ? '.work\\release\\Lumina.exe --no-browser'
        : process.env.LUMINA_PACKAGED
          ? 'Lumina.exe --no-browser'
          : 'python start.py --no-browser',
    env: { LUMINA_DATA: '.work/e2e-' + Date.now(), LUMINA_PORT: '39219' },
    url: baseURL + '/health',
    timeout: 25000,
  },
})
