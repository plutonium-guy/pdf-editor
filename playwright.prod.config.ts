import { defineConfig, devices } from '@playwright/test';

/** Runs prod.spec.ts against the production build (vite preview). */
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: /prod\.spec\.ts/,
  timeout: 30_000,
  reporter: 'list',
  use: { baseURL: 'http://localhost:5322', ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npx vite preview --port 5322 --strictPort', url: 'http://localhost:5322', reuseExistingServer: false },
});
