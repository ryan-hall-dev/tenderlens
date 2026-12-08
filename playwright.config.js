// @ts-check
import { defineConfig, devices } from "playwright/test";

// Trace, video, screenshots and storage state stay off: some runs use a real model key
// on the local Worker, and artefacts must never capture request headers or settings.
//
// `npm run test:e2e` starts everything it needs (plan task 4.1): the scripted model router
// (8790), the real Worker via wrangler dev (8787, upstream = router, dummy key) and the five
// built sites (8080–8084). The "conformance" project also runs conformance.html in the
// browser (tests/conformance). reuseExistingServer is false so a busy port fails fast instead of
// silently testing someone else's server.
const SERVER_START_TIMEOUT_MILLISECONDS = 180_000;
const gracefulShutdown = /** @type {const} */ ({ signal: "SIGTERM", timeout: 10_000 });

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.mjs",
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "list",
  use: {
    trace: "off",
    video: "off",
    screenshot: "off",
    storageState: undefined,
    acceptDownloads: true,
  },
  webServer: [
    {
      command: "node tests/mock-router/scripted-router.mjs --port 8790",
      url: "http://127.0.0.1:8790/v1/models",
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MILLISECONDS,
      gracefulShutdown,
    },
    {
      command: "node tests/e2e/support/start-worker.mjs",
      url: "http://127.0.0.1:8787/usage",
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MILLISECONDS,
      gracefulShutdown,
    },
    {
      command: "npm run build:local && node scripts/serve-all.mjs local",
      url: "http://127.0.0.1:8084/agent-manifest.json",
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MILLISECONDS,
      gracefulShutdown,
    },
  ],
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // conformance.html in the browser (also run by check:conformance, with its own config).
      name: "conformance",
      testDir: "tests/conformance",
      testMatch: "conformance-page.spec.mjs",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
