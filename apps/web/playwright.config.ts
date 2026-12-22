import { defineConfig, devices } from '@playwright/test';

// The browser talks to the built web app, which forwards /v1 to the built API, a fresh database and a local mail
// catcher: the same shape as the one pilot machine. Started by .github/workflows/web-e2e.yml.
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://localhost:3000', trace: 'retain-on-failure' },
  // Chromium only for the pilot: it accepts the Secure session cookies on http://localhost, which is how one
  // machine is used. Firefox and WebKit return with HTTPS (P13 plan §8.3).
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
