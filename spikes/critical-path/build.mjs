// @ts-check
// Build the critical-path spike sites into spikes/critical-path/dist/<environment>/<siteId>/.
//
// Usage: node spikes/critical-path/build.mjs [local|staging]
//
// Folder names match config/environments.json site ids, so the project's own server can
// serve the result: node scripts/serve-all.mjs local --dist-directory spikes/critical-path/dist/local
// The runtime is copied byte-for-byte from vendor/ (never edited); build_network.mjs runs
// from its vendored path, then again with --check.

import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPlaceholderValues, loadEnvironmentConfiguration, VENDORED_SKILL_DIRECTORY } from "../../scripts/build-env.mjs";

const SPIKE_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const SOURCES_DIRECTORY = path.join(SPIKE_DIRECTORY, "sources");
const RUNTIME_SOURCE_DIRECTORY = path.join(VENDORED_SKILL_DIRECTORY, "runtime");
const BUILD_NETWORK_SCRIPT = path.join(VENDORED_SKILL_DIRECTORY, "scripts", "build_network.mjs");
const TEXT_FILE_PATTERN = /(\.(html|js|json|hocon|css)|^_headers)$/;
const PLACEHOLDER_PATTERN = /%%([A-Z0-9_]+)%%/g;

const SUPPLIER_DEFINITIONS = [
  { siteId: "bulkline", brandName: "Bulkline Wholesale", networkName: "bulkline_quotes", priceFactorBasisPoints: 10000, deliveryCents: 45000 },
  { siteId: "umzimvelo-hardware", brandName: "Umzimvelo Hardware", networkName: "umzimvelo_hardware_quotes", priceFactorBasisPoints: 9500, deliveryCents: 0 },
  { siteId: "cartwheel", brandName: "Cartwheel Online", networkName: "cartwheel_quotes", priceFactorBasisPoints: 10800, deliveryCents: 89000 },
  { siteId: "halo-hygiene", brandName: "Halo Hygiene Distributors", networkName: "halo_hygiene_quotes", priceFactorBasisPoints: 11200, deliveryCents: 65000 },
];

/**
 * Copy a source folder, replacing %%TOKENS%% in text files; unknown tokens fail the build.
 * @param {string} sourceDirectory
 * @param {string} destinationDirectory
 * @param {Map<string, string>} placeholderValues
 */
async function copyWithPlaceholders(sourceDirectory, destinationDirectory, placeholderValues) {
  await mkdir(destinationDirectory, { recursive: true });
  for (const entry of await readdir(sourceDirectory, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDirectory, entry.name);
    const destinationPath = path.join(destinationDirectory, entry.name);
    if (entry.isDirectory()) {
      await copyWithPlaceholders(sourcePath, destinationPath, placeholderValues);
      continue;
    }
    if (!TEXT_FILE_PATTERN.test(entry.name)) {
      await cp(sourcePath, destinationPath);
      continue;
    }
    const sourceText = await readFile(sourcePath, "utf8");
    const substitutedText = sourceText.replace(PLACEHOLDER_PATTERN, (wholeToken, tokenName) => {
      const value = placeholderValues.get(tokenName);
      if (value === undefined) throw new Error(`${sourcePath}: unknown placeholder ${wholeToken}.`);
      return value;
    });
    await writeFile(destinationPath, substitutedText);
  }
}

/** @param {string[]} commandArguments */
function runBuildNetwork(commandArguments) {
  const result = spawnSync(process.execPath, [BUILD_NETWORK_SCRIPT, ...commandArguments], { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`build_network ${commandArguments.join(" ")} failed with exit code ${result.status}.`);
  }
}

/**
 * @param {string} builtSiteDirectory
 * @param {string} networkName
 */
async function finishSite(builtSiteDirectory, networkName) {
  await cp(path.join(SOURCES_DIRECTORY, "shared", "request-format.js"), path.join(builtSiteDirectory, "js", "request-format.js"));
  await cp(RUNTIME_SOURCE_DIRECTORY, path.join(builtSiteDirectory, "runtime"), { recursive: true });
  const hoconPath = path.join(builtSiteDirectory, `${networkName}.hocon`);
  const manifestPath = path.join(builtSiteDirectory, "agent-manifest.json");
  runBuildNetwork([hoconPath, "--manifest", manifestPath]);
  runBuildNetwork([hoconPath, "--manifest", manifestPath, "--check"]);
}

async function buildSpike() {
  const environmentName = process.argv[2] ?? "local";
  const environmentConfiguration = await loadEnvironmentConfiguration(environmentName);
  const environmentPlaceholderValues = buildPlaceholderValues(environmentConfiguration);
  const distDirectory = path.join(SPIKE_DIRECTORY, "dist", environmentName);
  await rm(distDirectory, { recursive: true, force: true });

  const tenderLensDirectory = path.join(distDirectory, "tenderlens");
  await copyWithPlaceholders(path.join(SOURCES_DIRECTORY, "tenderlens"), tenderLensDirectory, environmentPlaceholderValues);
  await finishSite(tenderLensDirectory, "tender_lens");

  for (const supplier of SUPPLIER_DEFINITIONS) {
    const supplierPlaceholderValues = new Map([
      ...environmentPlaceholderValues,
      ["SUPPLIER_ID", supplier.siteId],
      ["SUPPLIER_BRAND", supplier.brandName],
      ["SUPPLIER_NETWORK", supplier.networkName],
      ["SUPPLIER_PRICE_FACTOR_BP", String(supplier.priceFactorBasisPoints)],
      ["SUPPLIER_DELIVERY_CENTS", String(supplier.deliveryCents)],
    ]);
    const supplierDirectory = path.join(distDirectory, supplier.siteId);
    await copyWithPlaceholders(path.join(SOURCES_DIRECTORY, "supplier"), supplierDirectory, supplierPlaceholderValues);
    await cp(path.join(supplierDirectory, "supplier.hocon"), path.join(supplierDirectory, `${supplier.networkName}.hocon`));
    await rm(path.join(supplierDirectory, "supplier.hocon"));
    await finishSite(supplierDirectory, supplier.networkName);
  }
  console.log(`[spike build] ${environmentName}: built ${1 + SUPPLIER_DEFINITIONS.length} sites in ${distDirectory}`);
}

await buildSpike();
