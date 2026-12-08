// @ts-check
// Deploy dist/<environment>/ to Cloudflare Pages and the proxy Worker to Cloudflare Workers.
//
// Usage: node scripts/deploy.mjs <staging|production> [--confirm]
//
// HIGH-IMPACT: deploys are public and need Ryan's explicit OK every time. Without --confirm
// this only prints the plan. It is never called by tests, builds or npm scripts.
// Build first with "npm run build:<environment>".
//   staging    → Pages preview branch "staging" (https://staging.<project>.pages.dev),
//                Worker via "wrangler deploy --env staging" in proxy/
//   production → Pages production branch "main" (https://<project>.pages.dev),
//                Worker via "wrangler deploy --env production" in proxy/
// The Worker deploy always names its environment: the top level of proxy/wrangler.toml is
// the local-only config, so a deploy without --env would never be the intended one.

import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { REPOSITORY_ROOT, distDirectoryFor, isRunDirectly, loadEnvironmentConfiguration, pathExists } from "./build-env.mjs";

const DEPLOYABLE_ENVIRONMENT_NAMES = ["staging", "production"];
const CONFIRM_FLAG = "--confirm";
const PROXY_DIRECTORY = path.join(REPOSITORY_ROOT, "proxy");
// The project's pinned wrangler, by absolute path, so no other copy is ever picked up.
const WRANGLER_EXECUTABLE = path.join(REPOSITORY_ROOT, "node_modules", ".bin", "wrangler");
const USAGE = `Usage: node scripts/deploy.mjs <${DEPLOYABLE_ENVIRONMENT_NAMES.join("|")}> [${CONFIRM_FLAG}]`;

/**
 * @typedef {{description: string, workingDirectory: string, commandArguments: string[], requiredPath: string, builtSiteDirectory: string | null}} DeployStep
 */

/** @param {string[]} commandLineArguments */
function parseCommandLine(commandLineArguments) {
  const environmentNames = commandLineArguments.filter((commandLineArgument) => !commandLineArgument.startsWith("--"));
  const unknownOptions = commandLineArguments.filter((commandLineArgument) => commandLineArgument.startsWith("--") && commandLineArgument !== CONFIRM_FLAG);
  if (environmentNames.length !== 1 || !DEPLOYABLE_ENVIRONMENT_NAMES.includes(environmentNames[0]) || unknownOptions.length > 0) {
    throw new Error(USAGE);
  }
  return { environmentName: environmentNames[0], isConfirmed: commandLineArguments.includes(CONFIRM_FLAG) };
}

/**
 * @param {import("./build-env.mjs").EnvironmentConfiguration} environmentConfiguration
 * @returns {DeployStep[]}
 */
function planDeploySteps({ environmentName, sites, settings }) {
  if (!settings.pagesBranch) {
    throw new Error(`environments.${environmentName}.pagesBranch is not set in config/environments.json.`);
  }
  if (!settings.wranglerEnvironment) {
    throw new Error(`environments.${environmentName}.wranglerEnvironment is not set in config/environments.json.`);
  }
  const workerDeployArguments = [WRANGLER_EXECUTABLE, "deploy", "--env", settings.wranglerEnvironment];
  /** @type {DeployStep[]} */
  const deploySteps = [
    {
      description: `Worker proxy → ${settings.proxyUrl}`,
      workingDirectory: PROXY_DIRECTORY,
      commandArguments: workerDeployArguments,
      requiredPath: path.join(PROXY_DIRECTORY, "wrangler.toml"),
      builtSiteDirectory: null,
    },
  ];
  for (const site of sites) {
    const builtSiteDirectory = path.join(distDirectoryFor(environmentName), site.siteId);
    deploySteps.push({
      description: `${site.siteId} → Pages project "${site.pagesProjectName}", branch "${settings.pagesBranch}" (${settings.siteOrigins[site.siteId]})`,
      workingDirectory: REPOSITORY_ROOT,
      commandArguments: [
        WRANGLER_EXECUTABLE, "pages", "deploy", path.relative(REPOSITORY_ROOT, builtSiteDirectory),
        "--project-name", site.pagesProjectName, "--branch", settings.pagesBranch, "--commit-dirty=true",
      ],
      requiredPath: builtSiteDirectory,
      builtSiteDirectory,
    });
  }
  return deploySteps;
}

/**
 * A deployable site has its frozen runtime and the network JSON that build_network writes.
 * @param {string} builtSiteDirectory
 */
async function assertBuiltSiteIsComplete(builtSiteDirectory) {
  const relativeSiteDirectory = path.relative(REPOSITORY_ROOT, builtSiteDirectory);
  if (!(await pathExists(path.join(builtSiteDirectory, "runtime", "index.js")))) {
    throw new Error(`${relativeSiteDirectory}/runtime/ is missing or incomplete. Rebuild before deploying.`);
  }
  const networkJsonFileNames = (await readdir(builtSiteDirectory)).filter((fileName) => fileName.endsWith(".network.json"));
  if (networkJsonFileNames.length !== 1) {
    throw new Error(`${relativeSiteDirectory}/ must contain exactly one <network>.network.json (found ${networkJsonFileNames.length}). Rebuild before deploying.`);
  }
}

async function deploy() {
  const { environmentName, isConfirmed } = parseCommandLine(process.argv.slice(2));
  const environmentConfiguration = await loadEnvironmentConfiguration(environmentName);
  const deploySteps = planDeploySteps(environmentConfiguration);

  console.log(`Deploy plan for "${environmentName}":`);
  for (const deployStep of deploySteps) {
    console.log(`  - ${deployStep.description}\n      (in ${path.relative(REPOSITORY_ROOT, deployStep.workingDirectory) || "."}) ${deployStep.commandArguments.join(" ")}`);
  }
  if (!isConfirmed) {
    console.log(`\nNothing deployed. Deploys need Ryan's explicit OK; then re-run with ${CONFIRM_FLAG}.`);
    process.exitCode = 1;
    return;
  }

  // Check everything up front so a missing build never leaves a half-deployed environment.
  if (!(await pathExists(WRANGLER_EXECUTABLE))) {
    throw new Error(`${path.relative(REPOSITORY_ROOT, WRANGLER_EXECUTABLE)} not found. Run "npm install" first.`);
  }
  for (const deployStep of deploySteps) {
    if (!(await pathExists(deployStep.requiredPath))) {
      throw new Error(`${path.relative(REPOSITORY_ROOT, deployStep.requiredPath)} does not exist. Run "npm run build:${environmentName}" (and make sure proxy/ is set up) first.`);
    }
    if (deployStep.builtSiteDirectory) {
      await assertBuiltSiteIsComplete(deployStep.builtSiteDirectory);
    }
  }
  for (const deployStep of deploySteps) {
    console.log(`\n[deploy] ${deployStep.description}`);
    const [commandName, ...commandArguments] = deployStep.commandArguments;
    const deployRun = spawnSync(commandName, commandArguments, { cwd: deployStep.workingDirectory, stdio: "inherit" });
    if (deployRun.error) {
      throw deployRun.error;
    }
    if (deployRun.status !== 0) {
      throw new Error(`"${deployStep.description}" failed with exit code ${deployRun.status}; later steps were not run.`);
    }
  }
  console.log(`\n[deploy] ${environmentName} deployed. Run the post-deploy smoke test (docs/deploy.md).`);
}

if (isRunDirectly(import.meta.url)) {
  try {
    await deploy();
  } catch (error) {
    console.error(`[deploy] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
