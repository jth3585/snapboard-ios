import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 22_000,
  use: {
    baseURL: 'http://127.0.0.1:3293',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
  webServer: {
    command: 'npx --no-install vite preview --host 127.0.0.1 --port 3293 --strictPort',
    url: 'http://127.0.0.1:3293',
    reuseExistingServer: false,
  },
})
