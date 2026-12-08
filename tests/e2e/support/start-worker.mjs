// @ts-check
/**
 * Starts the REAL publisher-funded Worker (`wrangler dev`, top-level local config in proxy/)
 * for the e2e run, with:
 * - dummy secrets via `--var` (verified to override proxy/.dev.vars: the scripted router sees
 *   `Bearer dummy`, and every test fails on any other Worker → router Authorization);
 * - a fresh temporary `--persist-to` directory, so budgets never carry over between runs;
 * - per-visitor request limits raised for the suite (dozens of checks from one address).
 * Upstream is the scripted router (UPSTREAM_BASE_URL in wrangler.toml, localhost:8790).
 * Started by playwright.config.js `webServer`; removes its temporary directory on exit.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WORKER_DUMMY_API_KEY } from "../../mock-router/scripted-router.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WORKER_PORT = "8787";
const persistDirectory = mkdtempSync(path.join(tmpdir(), "tenderlens-e2e-worker-"));

const workerProcess = spawn(
  path.join(REPOSITORY_ROOT, "node_modules", ".bin", "wrangler"),
  [
    "dev",
    "--port", WORKER_PORT,
    "--ip", "127.0.0.1",
    "--persist-to", persistDirectory,
    "--var", `OTARI_API_KEY:${WORKER_DUMMY_API_KEY}`,
    "--var", "IP_HASH_SALT:dummy",
    "--var", "PER_VISITOR_HOURLY_REQUEST_LIMIT:100000",
    "--var", "PER_VISITOR_DAILY_REQUEST_LIMIT:100000",
  ],
  { cwd: path.join(REPOSITORY_ROOT, "proxy"), stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);

const removePersistDirectory = () => rmSync(persistDirectory, { recursive: true, force: true });
workerProcess.on("exit", (exitCode, signal) => {
  removePersistDirectory();
  process.exit(exitCode ?? (signal ? 1 : 0));
});
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
  process.on(signal, () => workerProcess.kill(signal));
}
