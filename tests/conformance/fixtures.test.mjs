// @ts-check
// The conformance fixtures (TenderLens hub and the Bulkline second-origin networks) behave
// as conformance.html expects, checked with the vendored runtime's own parser and validator.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { buildPlaceholderValues, loadEnvironmentConfiguration, REPOSITORY_ROOT } from "../../scripts/build-env.mjs";
import { parseHocon } from "../../vendor/agentic-web/skills/agentify-website/runtime/hocon.js";
import { AgentNetwork, validateNetwork } from "../../vendor/agentic-web/skills/agentify-website/runtime/kernel.js";

const HUB_DIRECTORY = path.join(REPOSITORY_ROOT, "sites", "tenderlens", "conformance", "agents");
const SECOND_ORIGIN_DIRECTORY = path.join(REPOSITORY_ROOT, "sites", "suppliers", "bulkline", "conformance");
const placeholderValues = buildPlaceholderValues(await loadEnvironmentConfiguration("local"));

/**
 * Reads a fixture with the local build's tokens substituted, as build-env does.
 * @param {string} filePath
 */
async function readBuiltText(filePath) {
  return (await readFile(filePath, "utf8")).replace(/%%([A-Z_]+)%%/g, (wholeToken, tokenName) => {
    const value = placeholderValues.get(tokenName);
    assert.ok(value, `${filePath}: unknown token ${wholeToken}`);
    return value;
  });
}

/** @param {string} filePath */
async function loadNetwork(filePath) {
  const network = new AgentNetwork(parseHocon(await readBuiltText(filePath)), path.basename(filePath));
  return { network, errors: validateNetwork(network).errors };
}

test("the hub: two agents, front agent as in the manifest, valid, and only one private field allowed downstream", async () => {
  const manifest = JSON.parse(await readBuiltText(path.join(HUB_DIRECTORY, "agent-manifest.json")));
  const [entry] = manifest.networks;
  const { network, errors } = await loadNetwork(path.join(HUB_DIRECTORY, entry.hocon));
  assert.deepEqual(errors, []);
  assert.equal(network.findFrontMan(), entry.front_man);
  assert.equal(network.config.tools.length, 2);
  assert.deepEqual(network.getAgentSpec("hub").allow.to_downstream.sly_data, ["shared_case_reference"]);
  assert.deepEqual(manifest.actions.agentTools, ["lookup_reference", "record_note"]);
});

test("the hub may call only the second origin; the denied origin is named but not allowed", async () => {
  const manifest = JSON.parse(await readBuiltText(path.join(HUB_DIRECTORY, "agent-manifest.json")));
  const secondOrigin = placeholderValues.get("ORIGIN_BULKLINE");
  const deniedOrigin = placeholderValues.get("ORIGIN_HALO_HYGIENE");
  assert.equal(manifest.peer_policy.mode, "closed");
  assert.deepEqual(manifest.allowed_peers, [secondOrigin]);
  const { network } = await loadNetwork(path.join(HUB_DIRECTORY, "conformance_hub.network.json"));
  const peerOrigins = new Set(network.getAgentSpec("hub").tools.filter((/** @type {string} */ ref) => ref.startsWith("http")).map((/** @type {string} */ ref) => new URL(ref).origin));
  assert.deepEqual([...peerOrigins].sort(), [secondOrigin, deniedOrigin].sort());
  // Model requests go to the page's scripted router path, never to a real provider.
  assert.ok(manifest.llm_router.base_url.startsWith(`${placeholderValues.get("ORIGIN_TENDERLENS")}/conformance/scripted-router/`));
  assert.ok(manifest.llm_router.byok_router.startsWith(`${placeholderValues.get("ORIGIN_TENDERLENS")}/conformance/scripted-router/`));
});

test("second origin: the valid fixtures validate, the broken one fails validation, the malformed one fails to parse", async () => {
  const manifest = JSON.parse(await readBuiltText(path.join(SECOND_ORIGIN_DIRECTORY, "agent-manifest.json")));
  const expectations = {
    "echo.network.json": "valid",
    "peer_quote.network.json": "valid",
    "cycle_back.network.json": "valid",
    "broken_reference.network.json": "invalid",
    "malformed_network.network.json": "unparsable",
  };
  assert.deepEqual([...new Set(manifest.networks.map((/** @type {any} */ entry) => entry.hocon.replace(/^\.\//, "")))].sort(), Object.keys(expectations).sort());
  for (const [fileName, expectation] of Object.entries(expectations)) {
    const filePath = path.join(SECOND_ORIGIN_DIRECTORY, fileName);
    if (expectation === "unparsable") {
      await assert.rejects(loadNetwork(filePath), /HOCON parse error/, fileName);
      continue;
    }
    const { errors } = await loadNetwork(filePath);
    if (expectation === "valid") assert.deepEqual(errors, [], fileName);
    else assert.deepEqual(errors, ["Agent 'broken_desk' references missing tool 'helper_that_does_not_exist'."]);
  }
});

test("second origin: peer_quote is not the first network (proves exact-name selection), and cycle_back calls the hub", async () => {
  const manifest = JSON.parse(await readBuiltText(path.join(SECOND_ORIGIN_DIRECTORY, "agent-manifest.json")));
  const networkNames = manifest.networks.map((/** @type {any} */ entry) => entry.name);
  assert.ok(networkNames.indexOf("peer_quote") > 0);
  assert.ok(!networkNames.includes("peer_quot"), "the misspelt name must stay unpublished");
  assert.deepEqual(networkNames.filter((/** @type {string} */ name) => name.startsWith("peer_echo_")).length, 5);
  assert.deepEqual(manifest.allowed_peers, [placeholderValues.get("ORIGIN_TENDERLENS")]);
  const { network } = await loadNetwork(path.join(SECOND_ORIGIN_DIRECTORY, "cycle_back.network.json"));
  assert.deepEqual(network.getAgentSpec("cycle_desk").tools, [`${placeholderValues.get("ORIGIN_TENDERLENS")}/conformance/agents/conformance_hub`]);
  // The peer names its own router and model; conformance.html checks that neither is used.
  assert.ok(manifest.llm_router.base_url.startsWith(`${placeholderValues.get("ORIGIN_BULKLINE")}/conformance/peer-router/`));
});

test("fixtures stay out of build_network: no .hocon in the fixture folders", async () => {
  for (const directory of [HUB_DIRECTORY, SECOND_ORIGIN_DIRECTORY, path.dirname(HUB_DIRECTORY)]) {
    const fileNames = await readdir(directory);
    assert.deepEqual(fileNames.filter((fileName) => fileName.endsWith(".hocon")), [], directory);
  }
});

test("Bulkline publishes the fixtures with CORS for other origins", async () => {
  const headersText = await readFile(path.join(REPOSITORY_ROOT, "sites", "suppliers", "bulkline", "_headers"), "utf8");
  assert.match(headersText, /^\/conformance\/\*\n[ \t]+Access-Control-Allow-Origin: \*$/m);
});
