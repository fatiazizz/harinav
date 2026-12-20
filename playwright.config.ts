import { defineConfig, devices } from '@playwright/test';

// End-to-end journeys in a real browser against the running app (`npm run dev`).
// They use the LIVE Google APIs (a few paid calls per run), so they are run on
// purpose with `npm run e2e`, not in CI.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: 'http://localhost:5173',
    ...devices['Desktop Chrome'],
    // Fixed test position (St. John's, NL): a location override, not a simulator (DEC-08).
    geolocation: { latitude: 47.5734, longitude: -52.7329, accuracy: 20 },
    permissions: ['geolocation'],
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
