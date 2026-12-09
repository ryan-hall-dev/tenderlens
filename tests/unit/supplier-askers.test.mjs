// @ts-check
// The fail-fast rule in turns.js finds a market supplier's asker by name (askerAgentNameFor).
// If an asker in tender_lens.hocon were renamed, a failed asker would no longer be noticed
// and the page would again wait for the whole turn, so the names are checked here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import "./agent-test-helpers.mjs";
import { parseHocon } from "../../vendor/agentic-web/skills/agentify-website/runtime/hocon.js";

// Imported after the helpers, which create the generated shared/ copy turns.js needs.
const { askerAgentNameFor } = await import("../../sites/tenderlens/js/agent/turns.js");

const readRepositoryText = (/** @type {string} */ relativePath) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

/** MARKET_SUPPLIERS in site.js (site.js runs browser code at import, so it is read as text). */
function readMarketSuppliersFromSiteJs() {
  const supplierPattern = /\{\s*id:\s*"([^"]+)",\s*name:\s*"([^"]+)",\s*origin:\s*"([^"]+)",\s*agentName:\s*"([^"]+)"\s*\}/g;
  return [...readRepositoryText("sites/tenderlens/site.js").matchAll(supplierPattern)].map(([, id, name, origin, agentName]) => ({ id, name, origin, agentName }));
}

test("every market supplier in site.js has the asker agent askerAgentNameFor names, asking that supplier, called by bid_checker", () => {
  const marketSuppliers = readMarketSuppliersFromSiteJs();
  assert.equal(marketSuppliers.length, 4, "site.js lists the four market suppliers");
  const network = parseHocon(readRepositoryText("sites/tenderlens/tender_lens.hocon"));
  /** @type {Map<string, { tools?: string[] }>} */
  const agentsByName = new Map(network.tools.map((/** @type {{ name: string }} */ agent) => [agent.name, agent]));
  const bidCheckerTools = agentsByName.get("bid_checker")?.tools ?? [];
  for (const supplier of marketSuppliers) {
    const askerName = askerAgentNameFor(supplier);
    assert.ok(agentsByName.has(askerName), `tender_lens.hocon has no ${askerName} agent for ${supplier.name}`);
    assert.deepEqual(agentsByName.get(askerName)?.tools, [`${supplier.origin}/${supplier.agentName}`], `${askerName} asks ${supplier.name}`);
    assert.ok(bidCheckerTools.includes(askerName), `bid_checker calls ${askerName}`);
  }
});
