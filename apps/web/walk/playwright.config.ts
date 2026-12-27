import { defineConfig, devices } from '@playwright/test';

// P14's walk through the web app as each kind of person, for looking at, not for passing: it takes screenshots and
// notes what the pages say. Separate from e2e/ so the normal run never picks it up.
export default defineConfig({
  testDir: '.',
  workers: 1,
  retries: 0,
  timeout: 20 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.WALK_ORIGIN ?? 'http://localhost:3000',
    // Only ever the CI job's own certificate on localhost.
    ignoreHTTPSErrors: true,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
