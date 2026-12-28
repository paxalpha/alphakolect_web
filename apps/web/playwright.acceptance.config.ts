import { defineConfig, devices } from '@playwright/test';

// Acceptance testing against a running preview (acceptance/README.md). No traces, videos or automatic pictures: a
// trace would keep passwords and codes. The harness takes its own pictures with those painted over.
export default defineConfig({
  testDir: 'acceptance',
  outputDir: 'acceptance-out/playwright',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 45 * 60_000,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3000', trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
