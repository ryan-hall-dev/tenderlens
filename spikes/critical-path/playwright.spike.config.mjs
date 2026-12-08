// @ts-check
// Playwright config for the critical-path spike (separate from the project's tests/e2e).
//
//   npx playwright test --config spikes/critical-path/playwright.spike.config.mjs
//   SPIKE_UPSTREAM=otari npx playwright test --config spikes/critical-path/playwright.spike.config.mjs --grep @real-model
//   SPIKE_BROWSER_CHANNEL=chromium ... runs full Chromium (new headless) instead of headless-shell.
//
// Starts the scripted router (8790), the Worker stub (8787) and the five spike sites
// (8080-8084, via the project's own serve-all with --dist-directory). Trace, video,
// screenshots and storage state stay off: real-model runs must never capture headers.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "playwright/test";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SPIKE_UPSTREAM = process.env.SPIKE_UPSTREAM ?? "mock";
if (!["mock", "otari"].includes(SPIKE_UPSTREAM)) throw new Error(`SPIKE_UPSTREAM must be mock or otari, got ${SPIKE_UPSTREAM}.`);

export default defineConfig({
  testDir: "tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 240000,
  use: { trace: "off", video: "off", screenshot: "off", acceptDownloads: true },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], ...(process.env.SPIKE_BROWSER_CHANNEL ? { channel: process.env.SPIKE_BROWSER_CHANNEL } : {}) } }],
  webServer: [
    {
      command: "node spikes/critical-path/scripted-router.mjs",
      url: "http://localhost:8790/v1/models",
      cwd: REPOSITORY_ROOT,
      reuseExistingServer: false,
    },
    {
      command: `node spikes/critical-path/worker-stub.mjs --upstream ${SPIKE_UPSTREAM}`,
      url: "http://localhost:8787/spike-usage",
      cwd: REPOSITORY_ROOT,
      reuseExistingServer: false,
    },
    {
      command: "node spikes/critical-path/build.mjs local && node scripts/serve-all.mjs local --dist-directory spikes/critical-path/dist/local",
      url: "http://127.0.0.1:8080/",
      cwd: REPOSITORY_ROOT,
      timeout: 120000,
      reuseExistingServer: false,
    },
  ],
});
