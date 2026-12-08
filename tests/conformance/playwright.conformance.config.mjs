// @ts-check
// Playwright config for the conformance page only. scripts/check-conformance.mjs starts the
// five local sites (serve-all) before it runs this, and stops them afterwards.
// Trace, video and screenshots stay off, as in playwright.config.js.
import { defineConfig, devices } from "playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "conformance-page.spec.mjs",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 120_000,
  use: { trace: "off", video: "off", screenshot: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
