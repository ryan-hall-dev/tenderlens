// @ts-check
// The single owner of every copied file in sites/. Re-run after changing any source.
//
// Usage: node scripts/copy-assets.mjs <local|staging|production>
//
// Copies (destinations are relative to each site folder; all are gitignored):
//   every site:      vendor/agentic-web/skills/agentify-website/runtime/ → runtime/  (frozen, replaced whole)
//   every site:      shared/request-format.js                             → shared/   (cleared first)
//   every supplier:  shared/quote-engine.js                               → shared/
//                    data/catalogues/<siteId>.json                        → data/catalogue.json
//   tenderlens:      data/bids/*.{csv,xlsx}, data/template/*.{csv,xlsx}   → samples/  (cleared first)
// local: a missing site folder or source is skipped with a warning.
// staging/production: anything missing is an error, so a deploy can never ship without it.
// Always an error: a source that exists but is broken (empty, not a file, invalid JSON,
// runtime missing index.js).

import { copyFile, cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  REPOSITORY_ROOT,
  VENDORED_SKILL_DIRECTORY,
  isRunDirectly,
  isStrictEnvironment,
  loadSiteDefinitions,
  pathExists,
  reportMissing,
} from "./build-env.mjs";

const ENVIRONMENT_NAMES = ["local", "staging", "production"];
const RUNTIME_SOURCE_DIRECTORY = path.join(VENDORED_SKILL_DIRECTORY, "runtime");
const RUNTIME_ENTRY_FILE_NAME = "index.js";
const QUOTE_ENGINE_SOURCE = path.join(REPOSITORY_ROOT, "shared", "quote-engine.js");
const REQUEST_FORMAT_SOURCE = path.join(REPOSITORY_ROOT, "shared", "request-format.js");
const CATALOGUES_SOURCE_DIRECTORY = path.join(REPOSITORY_ROOT, "data", "catalogues");
const SAMPLE_SOURCE_DIRECTORIES = [
  path.join(REPOSITORY_ROOT, "data", "bids"),
  path.join(REPOSITORY_ROOT, "data", "template"),
];
/** Pricing schedules the page can load or offer for download: CSV files and Excel workbooks. */
const SAMPLE_FILE_EXTENSIONS = [".csv", ".xlsx"];

/** @param {string} absolutePath */
function relativeToRepository(absolutePath) {
  return path.relative(REPOSITORY_ROOT, absolutePath);
}

/**
 * Fail fast on a source that exists but cannot be a valid asset.
 * @param {string} sourcePath
 */
async function assertUsableSourceFile(sourcePath) {
  const sourceStats = await stat(sourcePath);
  if (!sourceStats.isFile()) {
    throw new Error(`${relativeToRepository(sourcePath)} exists but is not a regular file.`);
  }
  if (sourceStats.size === 0) {
    throw new Error(`${relativeToRepository(sourcePath)} is empty.`);
  }
  if (sourcePath.endsWith(".json")) {
    try {
      JSON.parse(await readFile(sourcePath, "utf8"));
    } catch (error) {
      throw new Error(`${relativeToRepository(sourcePath)} is not valid JSON: ${error instanceof Error ? error.message : error}`, { cause: error });
    }
  }
}

/**
 * Copy one file byte-for-byte; a missing source is a warning (local) or an error (strict).
 * @param {string} sourcePath
 * @param {string} destinationPath
 * @param {boolean} isStrict
 */
async function copyFileIfPresent(sourcePath, destinationPath, isStrict) {
  if (!(await pathExists(sourcePath))) {
    reportMissing(`${relativeToRepository(sourcePath)} does not exist yet; not copied to ${relativeToRepository(destinationPath)}.`, isStrict);
    return;
  }
  await assertUsableSourceFile(sourcePath);
  await mkdir(path.dirname(destinationPath), { recursive: true });
  await copyFile(sourcePath, destinationPath);
  console.log(`[copy-assets] ${relativeToRepository(sourcePath)} → ${relativeToRepository(destinationPath)}`);
}

async function assertRuntimeSourceIsComplete() {
  if (!(await pathExists(path.join(RUNTIME_SOURCE_DIRECTORY, RUNTIME_ENTRY_FILE_NAME)))) {
    throw new Error(`Vendored runtime is missing or incomplete: ${relativeToRepository(RUNTIME_SOURCE_DIRECTORY)}/${RUNTIME_ENTRY_FILE_NAME} not found. Re-vendor per vendor/agentic-web/VENDORED.md.`);
  }
}

/**
 * Remove a generated folder so files deleted at the source never linger in the copy.
 * @param {string} generatedDirectory
 */
async function clearGeneratedDirectory(generatedDirectory) {
  await rm(generatedDirectory, { recursive: true, force: true });
}

/** @param {string} siteDirectory */
async function copyFrozenRuntime(siteDirectory) {
  const runtimeDestination = path.join(siteDirectory, "runtime");
  await clearGeneratedDirectory(runtimeDestination);
  await cp(RUNTIME_SOURCE_DIRECTORY, runtimeDestination, { recursive: true });
  console.log(`[copy-assets] runtime → ${relativeToRepository(runtimeDestination)}`);
}

/**
 * @param {string} siteDirectory
 * @param {boolean} isStrict
 */
async function copySampleFiles(siteDirectory, isStrict) {
  const samplesDestination = path.join(siteDirectory, "samples");
  await clearGeneratedDirectory(samplesDestination);
  for (const sampleSourceDirectory of SAMPLE_SOURCE_DIRECTORIES) {
    if (!(await pathExists(sampleSourceDirectory))) {
      reportMissing(`${relativeToRepository(sampleSourceDirectory)}/ does not exist yet; no samples copied from it.`, isStrict);
      continue;
    }
    const sampleFileNames = (await readdir(sampleSourceDirectory)).filter((fileName) =>
      SAMPLE_FILE_EXTENSIONS.some((extension) => fileName.endsWith(extension)),
    );
    if (!sampleFileNames.some((fileName) => fileName.endsWith(".csv"))) {
      reportMissing(`${relativeToRepository(sampleSourceDirectory)}/ has no .csv files yet.`, isStrict);
    }
    for (const sampleFileName of sampleFileNames) {
      await copyFileIfPresent(path.join(sampleSourceDirectory, sampleFileName), path.join(samplesDestination, sampleFileName), isStrict);
    }
  }
}

/** @param {string} environmentName */
async function copyAllAssets(environmentName) {
  const isStrict = isStrictEnvironment(environmentName);
  await assertRuntimeSourceIsComplete();
  for (const site of await loadSiteDefinitions()) {
    if (site.siteRole !== "supplier" && site.siteRole !== "buyer") {
      throw new Error(`${site.siteId}: unknown siteRole ${JSON.stringify(site.siteRole)} in config/environments.json.`);
    }
    const siteDirectory = path.join(REPOSITORY_ROOT, site.sourceDirectory);
    if (!(await pathExists(siteDirectory))) {
      reportMissing(`${site.siteId}: ${site.sourceDirectory} does not exist yet; nothing copied into it.`, isStrict);
      continue;
    }
    await copyFrozenRuntime(siteDirectory);
    const sharedDestination = path.join(siteDirectory, "shared");
    await clearGeneratedDirectory(sharedDestination);
    await copyFileIfPresent(REQUEST_FORMAT_SOURCE, path.join(sharedDestination, "request-format.js"), isStrict);
    if (site.siteRole === "supplier") {
      await copyFileIfPresent(QUOTE_ENGINE_SOURCE, path.join(sharedDestination, "quote-engine.js"), isStrict);
      await copyFileIfPresent(path.join(CATALOGUES_SOURCE_DIRECTORY, `${site.siteId}.json`), path.join(siteDirectory, "data", "catalogue.json"), isStrict);
    } else {
      await copySampleFiles(siteDirectory, isStrict);
    }
  }
}

if (isRunDirectly(import.meta.url)) {
  const commandLineArguments = process.argv.slice(2);
  if (commandLineArguments.length !== 1 || !ENVIRONMENT_NAMES.includes(commandLineArguments[0])) {
    console.error(`Usage: node scripts/copy-assets.mjs <${ENVIRONMENT_NAMES.join("|")}>`);
    process.exit(2);
  }
  try {
    await copyAllAssets(commandLineArguments[0]);
  } catch (error) {
    console.error(`[copy-assets] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
