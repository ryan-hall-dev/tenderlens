// @ts-check
// Build self-contained dist/<environment>/<siteId>/ folders from sites/.
//
// Usage: node scripts/build-env.mjs <local|staging|production>
//
// Run scripts/copy-assets.mjs first (the npm build:* scripts do). For each site this:
//   1. copies sites/<...> into dist/<environment>/<siteId>/ (fresh each time),
//   2. replaces %%TOKEN%% placeholders in text files with the environment's URLs
//      (the token list is in docs/deploy.md); a leftover or unknown token is an error,
//   3. runs the vendored build_network.mjs on the site's <network>.hocon inside dist.
// local: a missing site folder, .hocon or manifest is a warning. staging/production: an error.
// Files without a token, and everything in runtime/ and samples/, are copied byte-for-byte.
// A secrets file (.env*, .dev.vars*, except *.example) in a site source fails the build.

import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENVIRONMENTS_CONFIG_PATH = path.join(REPOSITORY_ROOT, "config", "environments.json");
export const VENDORED_SKILL_DIRECTORY = path.join(REPOSITORY_ROOT, "vendor", "agentic-web", "skills", "agentify-website");
const BUILD_NETWORK_SCRIPT = path.join(VENDORED_SKILL_DIRECTORY, "scripts", "build_network.mjs");

const ENVIRONMENT_NAMES = ["local", "staging", "production"];
// The exact unfilled value in config/environments.json (the Cloudflare workers.dev subdomain).
const UNFILLED_CONFIG_MARKER = "todo-account-subdomain";
// Deliberately wider than the real token names so misspelt tokens (lowercase, hyphens) fail the build.
const PLACEHOLDER_TOKEN_PATTERN = /%%([A-Za-z0-9_-]+)%%/g;
const PLACEHOLDER_TOKEN_START = "%%";
const TEXT_FILE_EXTENSIONS = new Set([
  ".html", ".js", ".mjs", ".json", ".hocon", ".css", ".txt", ".md", ".csv", ".svg", ".xml", ".webmanifest",
]);
// Cloudflare Pages config files have no extension.
const TEXT_FILE_NAMES = new Set(["_headers", "_redirects"]);
const SKIPPED_FILE_NAMES = new Set([".DS_Store"]);
// Secret files must never reach dist/ (and so never a public deploy). Templates are skipped.
const SECRET_FILE_NAME_PATTERN = /^\.(dev\.vars|env)/;
const SECRET_TEMPLATE_SUFFIX = ".example";
// Copied byte-for-byte, never rewritten: the frozen runtime and the hashed sample CSVs.
const VERBATIM_DIRECTORY_NAMES = new Set(["runtime", "samples"]);
// Node test suites stay in dist/local (test:agents runs them there) but are never published.
const SITE_TESTS_DIRECTORY_NAME = "tests";

/**
 * @typedef {{siteId: string, siteRole: "buyer" | "supplier", sourceDirectory: string, pagesProjectName: string, originPlaceholder: string}} SiteDefinition
 * @typedef {{siteOrigins: Record<string, string>, proxyUrl: string, byokRouterBaseUrl: string, pagesBranch: string | null, wranglerEnvironment: string | null}} EnvironmentSettings
 * @typedef {{environmentName: string, sites: SiteDefinition[], settings: EnvironmentSettings}} EnvironmentConfiguration
 */

/**
 * True when the module at importMetaUrl is the script node was started with.
 * @param {string} importMetaUrl
 */
export function isRunDirectly(importMetaUrl) {
  return Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === importMetaUrl;
}

/** @param {string} message */
export function warn(message) {
  console.warn(`WARNING: ${message}`);
}

/**
 * Only local builds tolerate missing pieces; staging and production must be complete.
 * @param {string} environmentName
 */
export function isStrictEnvironment(environmentName) {
  return environmentName !== "local";
}

/**
 * Warn in local builds, fail in strict (staging/production) builds.
 * @param {string} message
 * @param {boolean} isStrict
 */
export function reportMissing(message, isStrict) {
  if (isStrict) {
    throw new Error(message);
  }
  warn(message);
}

/** @returns {Promise<{sites: SiteDefinition[], environments: Record<string, EnvironmentSettings>}>} */
async function readEnvironmentsConfig() {
  const configText = await readFile(ENVIRONMENTS_CONFIG_PATH, "utf8");
  try {
    return JSON.parse(configText);
  } catch (error) {
    throw new Error(`${ENVIRONMENTS_CONFIG_PATH} is not valid JSON: ${error instanceof Error ? error.message : error}`, { cause: error });
  }
}

/** @returns {Promise<SiteDefinition[]>} */
export async function loadSiteDefinitions() {
  const { sites } = await readEnvironmentsConfig();
  if (!Array.isArray(sites) || sites.length === 0) {
    throw new Error(`${ENVIRONMENTS_CONFIG_PATH}: "sites" must be a non-empty list.`);
  }
  return sites;
}

/**
 * @param {string} url
 * @param {string} description What the URL is, for the error message.
 * @param {{mustBeBareOrigin: boolean}} options
 */
function assertValidUrl(url, description, { mustBeBareOrigin }) {
  /** @type {URL} */
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(`${description} is not a valid URL: ${JSON.stringify(url)}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`${description} must use http or https: ${url}`);
  }
  if (mustBeBareOrigin && parsedUrl.origin !== url) {
    throw new Error(`${description} must be a bare origin with no path or trailing slash (expected ${parsedUrl.origin}): ${url}`);
  }
}

/**
 * Load and validate one environment from config/environments.json.
 * @param {string} environmentName
 * @returns {Promise<EnvironmentConfiguration>}
 */
export async function loadEnvironmentConfiguration(environmentName) {
  if (!ENVIRONMENT_NAMES.includes(environmentName)) {
    throw new Error(`Unknown environment ${JSON.stringify(environmentName)}. Use one of: ${ENVIRONMENT_NAMES.join(", ")}.`);
  }
  const { sites, environments } = await readEnvironmentsConfig();
  const settings = environments?.[environmentName];
  if (!settings) {
    throw new Error(`${ENVIRONMENTS_CONFIG_PATH} has no "environments.${environmentName}" entry.`);
  }
  const unfilledConfigValue = JSON.stringify(settings).includes(UNFILLED_CONFIG_MARKER);
  if (unfilledConfigValue) {
    throw new Error(`environments.${environmentName} still has the "${UNFILLED_CONFIG_MARKER}" placeholder (the workers.dev subdomain). Fill it in config/environments.json first.`);
  }
  for (const site of sites) {
    const siteOrigin = settings.siteOrigins?.[site.siteId];
    if (!siteOrigin) {
      throw new Error(`environments.${environmentName}.siteOrigins has no origin for site "${site.siteId}".`);
    }
    assertValidUrl(siteOrigin, `environments.${environmentName}.siteOrigins.${site.siteId}`, { mustBeBareOrigin: true });
  }
  assertValidUrl(settings.proxyUrl, `environments.${environmentName}.proxyUrl`, { mustBeBareOrigin: true });
  assertValidUrl(settings.byokRouterBaseUrl, `environments.${environmentName}.byokRouterBaseUrl`, { mustBeBareOrigin: false });
  return { environmentName, sites, settings };
}

/**
 * The %%TOKEN%% → value map for one environment (documented in docs/deploy.md).
 * @param {EnvironmentConfiguration} environmentConfiguration
 * @returns {Map<string, string>}
 */
export function buildPlaceholderValues({ sites, settings }) {
  const placeholderValues = new Map();
  for (const site of sites) {
    placeholderValues.set(site.originPlaceholder, settings.siteOrigins[site.siteId]);
  }
  placeholderValues.set("PROXY_URL", settings.proxyUrl);
  placeholderValues.set("BYOK_ROUTER_BASE_URL", settings.byokRouterBaseUrl);
  placeholderValues.set("BYOK_ROUTER_ORIGIN", new URL(settings.byokRouterBaseUrl).origin);
  return placeholderValues;
}

/**
 * @param {string} fileText
 * @param {Map<string, string>} placeholderValues
 * @param {string} filePathForErrors
 */
function substitutePlaceholders(fileText, placeholderValues, filePathForErrors) {
  return fileText.replace(PLACEHOLDER_TOKEN_PATTERN, (wholeToken, tokenName) => {
    const value = placeholderValues.get(tokenName);
    if (value === undefined) {
      throw new Error(`${filePathForErrors}: unknown placeholder ${wholeToken}. Known: ${[...placeholderValues.keys()].join(", ")}.`);
    }
    return value;
  });
}

/** @param {string} fileName */
function isTextFile(fileName) {
  return TEXT_FILE_NAMES.has(fileName) || TEXT_FILE_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

/**
 * Copy a directory tree, substituting placeholders in text files.
 * @param {string} sourceDirectory
 * @param {string} destinationDirectory
 * @param {{placeholderValues: Map<string, string>, isSiteRoot: boolean, includeSiteTests: boolean, substituteText: boolean}} options
 */
async function copySiteTree(sourceDirectory, destinationDirectory, options) {
  await mkdir(destinationDirectory, { recursive: true });
  for (const entry of await readdir(sourceDirectory, { withFileTypes: true })) {
    if (SKIPPED_FILE_NAMES.has(entry.name)) {
      continue;
    }
    if (SECRET_FILE_NAME_PATTERN.test(entry.name)) {
      if (entry.name.endsWith(SECRET_TEMPLATE_SUFFIX)) {
        continue;
      }
      throw new Error(`${path.join(sourceDirectory, entry.name)} looks like a secrets file; remove it from sites/ (secrets belong in proxy/.dev.vars or Worker secrets).`);
    }
    const sourcePath = path.join(sourceDirectory, entry.name);
    const destinationPath = path.join(destinationDirectory, entry.name);
    if (entry.isDirectory()) {
      if (options.isSiteRoot && entry.name === SITE_TESTS_DIRECTORY_NAME && !options.includeSiteTests) {
        continue;
      }
      const isVerbatimDirectory = options.isSiteRoot && VERBATIM_DIRECTORY_NAMES.has(entry.name);
      await copySiteTree(sourcePath, destinationPath, {
        ...options,
        isSiteRoot: false,
        substituteText: options.substituteText && !isVerbatimDirectory,
      });
    } else if (entry.isFile()) {
      const sourceBytes = options.substituteText && isTextFile(entry.name) ? await readFile(sourcePath) : null;
      // Decode and rewrite only files that contain a token, so every other byte (BOMs, CRLF) is untouched.
      if (sourceBytes && sourceBytes.includes(PLACEHOLDER_TOKEN_START)) {
        await writeFile(destinationPath, substitutePlaceholders(sourceBytes.toString("utf8"), options.placeholderValues, sourcePath));
      } else {
        await copyFile(sourcePath, destinationPath);
      }
    } else {
      throw new Error(`${sourcePath} is neither a file nor a folder (symlinks are not supported in sites/).`);
    }
  }
}

/**
 * Run the vendored build_network.mjs on the one <network>.hocon in a built site folder.
 * @param {string} builtSiteDirectory
 * @param {string} siteId
 * @param {boolean} isStrict
 */
async function runBuildNetwork(builtSiteDirectory, siteId, isStrict) {
  const hoconFileNames = (await readdir(builtSiteDirectory)).filter((fileName) => fileName.endsWith(".hocon"));
  if (hoconFileNames.length === 0) {
    reportMissing(`${siteId}: no <network>.hocon at the site root yet; build_network skipped.`, isStrict);
    return;
  }
  if (hoconFileNames.length > 1) {
    throw new Error(`${siteId}: expected one <network>.hocon at the site root, found ${hoconFileNames.join(", ")}.`);
  }
  const buildNetworkArguments = [BUILD_NETWORK_SCRIPT, path.join(builtSiteDirectory, hoconFileNames[0])];
  const manifestPath = path.join(builtSiteDirectory, "agent-manifest.json");
  if (await pathExists(manifestPath)) {
    buildNetworkArguments.push("--manifest", manifestPath);
  } else {
    reportMissing(`${siteId}: no agent-manifest.json; build_network runs without --manifest (no discovery files or bridge).`, isStrict);
  }
  console.log(`[build-env] ${siteId}: build_network ${hoconFileNames[0]}`);
  const buildNetworkRun = spawnSync(process.execPath, buildNetworkArguments, { stdio: "inherit" });
  if (buildNetworkRun.error) {
    throw buildNetworkRun.error;
  }
  if (buildNetworkRun.status !== 0) {
    throw new Error(`${siteId}: build_network failed with exit code ${buildNetworkRun.status} (see its output above).`);
  }
}

/** @param {string} candidatePath */
export async function pathExists(candidatePath) {
  try {
    await stat(candidatePath);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/** @param {string} environmentName */
export function distDirectoryFor(environmentName) {
  return path.join(REPOSITORY_ROOT, "dist", environmentName);
}

/** @param {string} environmentName */
async function buildEnvironment(environmentName) {
  const environmentConfiguration = await loadEnvironmentConfiguration(environmentName);
  const placeholderValues = buildPlaceholderValues(environmentConfiguration);
  const environmentDistDirectory = distDirectoryFor(environmentName);
  // dist/<environment> is fully generated; rebuilding from scratch avoids stale files.
  await rm(environmentDistDirectory, { recursive: true, force: true });
  await mkdir(environmentDistDirectory, { recursive: true });

  const builtSiteIds = [];
  for (const site of environmentConfiguration.sites) {
    const siteSourceDirectory = path.join(REPOSITORY_ROOT, site.sourceDirectory);
    if (!(await pathExists(siteSourceDirectory))) {
      reportMissing(`${site.siteId}: ${site.sourceDirectory} does not exist yet; skipped.`, isStrictEnvironment(environmentName));
      continue;
    }
    const builtSiteDirectory = path.join(environmentDistDirectory, site.siteId);
    await copySiteTree(siteSourceDirectory, builtSiteDirectory, {
      placeholderValues,
      isSiteRoot: true,
      includeSiteTests: environmentName === "local",
      substituteText: true,
    });
    await runBuildNetwork(builtSiteDirectory, site.siteId, isStrictEnvironment(environmentName));
    builtSiteIds.push(site.siteId);
  }
  if (builtSiteIds.length === 0) {
    warn(`no sites exist yet; dist/${environmentName}/ is empty.`);
  } else {
    console.log(`[build-env] Built ${builtSiteIds.join(", ")} into dist/${environmentName}/.`);
  }
}

if (isRunDirectly(import.meta.url)) {
  const commandLineArguments = process.argv.slice(2);
  if (commandLineArguments.length !== 1) {
    console.error(`Usage: node scripts/build-env.mjs <${ENVIRONMENT_NAMES.join("|")}>`);
    process.exit(2);
  }
  try {
    await buildEnvironment(commandLineArguments[0]);
  } catch (error) {
    console.error(`[build-env] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
