import { defineConfig, devices } from "@playwright/test";

// E2E smoke tests — Chromium only (full-matrix browser runs are a CI/harness
// concern, not a smoke gate). Server: reuse a running dev server on :3100
// (seeded demo DB required: `npm run db:seed` first).
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    command: "npx next dev -p 3100",
    url: "http://127.0.0.1:3100/api/v1/public/health",
    reuseExistingServer: true,
    timeout: 240_000,
  },
});
