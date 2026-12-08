// @ts-check
// Conformance checks for the five local sites (task 4.2, docs/conformance.md).
//
// Usage: node scripts/check-conformance.mjs [--skip-browser]
//   (npm run check:conformance builds dist/local first, then runs this.)
//
// 1. build_network --check on each built site's <network>.hocon (dist/local/<siteId>/).
//    Only the root .hocon is checked; the conformance test fixtures (conformance/ folders)
//    are published JSON, not built networks, so they are deliberately not part of this.
// 2. Starts scripts/serve-all.mjs on the local ports (waits if a port is busy; never stops
//    another process), then check_partner on each site's network as a caller would load it:
//    the market suppliers from the TenderLens origin, TenderLens from any other site.
// 3. Unless --skip-browser: the Playwright run of conformance.html
//    (tests/conformance/conformance-page.spec.mjs), where every §6 check must PASS.
// 4. Stops the servers it started. Exits 1 if any step fails.

import { spawn, spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { distDirectoryFor, isRunDirectly, loadEnvironmentConfiguration, pathExists, REPOSITORY_ROOT, VENDORED_SKILL_DIRECTORY } from "./build-env.mjs";

const BUILD_NETWORK_SCRIPT = path.join(VENDORED_SKILL_DIRECTORY, "scripts", "build_network.mjs");
const CHECK_PARTNER_SCRIPT = path.join(VENDORED_SKILL_DIRECTORY, "scripts", "check_partner.mjs");
const SERVE_ALL_SCRIPT = path.join(REPOSITORY_ROOT, "scripts", "serve-all.mjs");
const PLAYWRIGHT_CLI = path.join(REPOSITORY_ROOT, "node_modules", "playwright", "cli.js");
const PLAYWRIGHT_CONFIG = path.join(REPOSITORY_ROOT, "tests", "conformance", "playwright.conformance.config.mjs");
const BUYER_SITE_ROLE = "buyer";
const BUSY_PORT_WAIT_MILLISECONDS = 120_000;
const SERVER_START_WAIT_MILLISECONDS = 15_000;
const POLL_INTERVAL_MILLISECONDS = 500;

/** @typedef {{step: string, passed: boolean}} StepResult */

/**
 * True when something accepts TCP connections on the loopback port.
 * @param {number} port
 */
function isPortInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * Waits until every port is free (another agent or dev server may be using them).
 * @param {number[]} ports
 */
async function waitForPortsToBeFree(ports) {
  const deadline = Date.now() + BUSY_PORT_WAIT_MILLISECONDS;
  for (;;) {
    const busyPorts = [];
    for (const port of ports) {
      if (await isPortInUse(port)) busyPorts.push(port);
    }
    if (busyPorts.length === 0) return;
    if (Date.now() > deadline) {
      throw new Error(`Ports ${busyPorts.join(", ")} are still in use after ${BUSY_PORT_WAIT_MILLISECONDS / 1000} s. Stop whatever serves them (this script never stops other processes), then run it again.`);
    }
    console.log(`[check-conformance] waiting: ports ${busyPorts.join(", ")} are in use by another process.`);
    await delay(POLL_INTERVAL_MILLISECONDS * 10);
  }
}

/** @param {number[]} ports */
async function waitForPortsToListen(ports) {
  const deadline = Date.now() + SERVER_START_WAIT_MILLISECONDS;
  for (const port of ports) {
    while (!(await isPortInUse(port))) {
      if (Date.now() > deadline) throw new Error(`serve-all did not start listening on port ${port}.`);
      await delay(POLL_INTERVAL_MILLISECONDS);
    }
  }
}

/**
 * Runs a node script with inherited output and reports whether it exited 0.
 * @param {string} step
 * @param {string[]} nodeArguments
 * @returns {StepResult}
 */
function runNodeStep(step, nodeArguments) {
  console.log(`\n[check-conformance] ${step}`);
  const run = spawnSync(process.execPath, nodeArguments, { stdio: "inherit", cwd: REPOSITORY_ROOT });
  if (run.error) throw run.error;
  return { step, passed: run.status === 0 };
}

/** @param {string} builtSiteDirectory */
async function findNetworkHocon(builtSiteDirectory) {
  const hoconFileNames = (await readdir(builtSiteDirectory)).filter((fileName) => fileName.endsWith(".hocon"));
  if (hoconFileNames.length !== 1) throw new Error(`${builtSiteDirectory}: expected one <network>.hocon, found ${hoconFileNames.length}.`);
  return path.join(builtSiteDirectory, hoconFileNames[0]);
}

/** @param {boolean} skipBrowser */
async function checkConformance(skipBrowser) {
  const { sites, settings } = await loadEnvironmentConfiguration("local");
  const distDirectory = distDirectoryFor("local");
  /** @type {StepResult[]} */
  const results = [];

  for (const site of sites) {
    const builtSiteDirectory = path.join(distDirectory, site.siteId);
    if (!(await pathExists(builtSiteDirectory))) throw new Error(`${builtSiteDirectory} is missing. Run "npm run build:local" first.`);
    const hoconPath = await findNetworkHocon(builtSiteDirectory);
    results.push(runNodeStep(`build_network --check: ${site.siteId}`, [BUILD_NETWORK_SCRIPT, hoconPath, "--manifest", path.join(builtSiteDirectory, "agent-manifest.json"), "--check"]));
  }

  const sitePorts = sites.map((site) => Number(new URL(settings.siteOrigins[site.siteId]).port));
  await waitForPortsToBeFree(sitePorts);
  console.log(`\n[check-conformance] starting serve-all on ports ${sitePorts.join(", ")}`);
  const server = spawn(process.execPath, [SERVE_ALL_SCRIPT, "local"], { stdio: ["ignore", "inherit", "inherit"], cwd: REPOSITORY_ROOT });
  const stopServer = () => {
    if (server.exitCode === null) server.kill("SIGTERM");
  };
  process.once("SIGINT", () => {
    stopServer();
    process.exit(130);
  });
  try {
    await waitForPortsToListen(sitePorts);
    const buyerSite = sites.find((site) => site.siteRole === BUYER_SITE_ROLE);
    if (!buyerSite) throw new Error("config/environments.json has no buyer site.");
    const buyerOrigin = settings.siteOrigins[buyerSite.siteId];
    for (const site of sites) {
      const manifest = JSON.parse(await readFile(path.join(distDirectory, site.siteId, "agent-manifest.json"), "utf8"));
      const networkUrl = `${settings.siteOrigins[site.siteId]}/${manifest.networks[0].name}`;
      // Suppliers are called by TenderLens; TenderLens's own network is checked as any site would load it.
      const callerArguments = site.siteRole === BUYER_SITE_ROLE ? [] : ["--origin", buyerOrigin];
      results.push(runNodeStep(`check_partner: ${networkUrl}${callerArguments.length ? ` from ${buyerOrigin}` : ""}`, [CHECK_PARTNER_SCRIPT, networkUrl, ...callerArguments]));
    }
    if (!skipBrowser) {
      results.push(runNodeStep("Playwright: conformance.html, every §6 check", [PLAYWRIGHT_CLI, "test", "--config", PLAYWRIGHT_CONFIG]));
    }
  } finally {
    stopServer();
  }

  console.log("\n[check-conformance] Summary");
  for (const result of results) console.log(`  ${result.passed ? "PASS" : "FAIL"}  ${result.step}`);
  return results.every((result) => result.passed);
}

if (isRunDirectly(import.meta.url)) {
  const commandLineArguments = process.argv.slice(2);
  const unknownArguments = commandLineArguments.filter((commandLineArgument) => commandLineArgument !== "--skip-browser");
  if (unknownArguments.length > 0) {
    console.error(`Unknown option ${unknownArguments.join(" ")}. Usage: node scripts/check-conformance.mjs [--skip-browser]`);
    process.exit(2);
  }
  try {
    const allPassed = await checkConformance(commandLineArguments.includes("--skip-browser"));
    process.exit(allPassed ? 0 : 1);
  } catch (error) {
    console.error(`[check-conformance] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
