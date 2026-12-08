// @ts-check
// The four market supplier sites come from one template: these files must stay byte-identical
// across them so a fix in one supplier is never silently missing from another. Per-supplier
// files (index.html, _headers, the .hocon, agent-manifest.json, links.json, the catalogue and
// tests/agentified.test.mjs) are expected to differ and are not listed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const SUPPLIER_SITE_IDS = ["bulkline", "umzimvelo-hardware", "cartwheel", "halo-hygiene"];
const FILES_IDENTICAL_ACROSS_SUPPLIERS = [
  "js/catalogue.js",
  "js/quotes.js",
  "js/catalogue-page.js",
  "site.js",
  "site-actions.js",
  "bridge/bridge-actions.js",
  "css/site.css",
  "tests/scripted_model.mjs",
  "tests/stub_document.mjs",
  "tests/stub_element.mjs",
  "tests/stub_dialog.mjs",
];

/**
 * @param {string} supplierSiteId
 * @param {string} relativeFilePath
 */
function readSupplierFile(supplierSiteId, relativeFilePath) {
  return readFile(new URL(`../../sites/suppliers/${supplierSiteId}/${relativeFilePath}`, import.meta.url));
}

for (const relativeFilePath of FILES_IDENTICAL_ACROSS_SUPPLIERS) {
  test(`${relativeFilePath} is byte-identical in all supplier sites`, async () => {
    const [referenceSiteId, ...otherSiteIds] = SUPPLIER_SITE_IDS;
    const referenceBytes = await readSupplierFile(referenceSiteId, relativeFilePath);
    assert.ok(referenceBytes.length > 0, `sites/suppliers/${referenceSiteId}/${relativeFilePath} is empty`);
    for (const otherSiteId of otherSiteIds) {
      const otherBytes = await readSupplierFile(otherSiteId, relativeFilePath);
      assert.ok(
        referenceBytes.equals(otherBytes),
        `sites/suppliers/${otherSiteId}/${relativeFilePath} differs from sites/suppliers/${referenceSiteId}/${relativeFilePath}; copy the change to every supplier.`,
      );
    }
  });
}

test("each supplier's bridge CSP lets only TenderLens frame the bridge", async () => {
  for (const supplierSiteId of SUPPLIER_SITE_IDS) {
    const headersText = (await readSupplierFile(supplierSiteId, "_headers")).toString("utf8");
    const bridgeRule = /^\/bridge\/\*\n((?:[ \t]+.*\n)+)/m.exec(headersText);
    assert.ok(bridgeRule, `sites/suppliers/${supplierSiteId}/_headers has no /bridge/* rule`);
    const bridgePolicy = bridgeRule[1].split("\n").find((headerLine) => headerLine.trim().startsWith("Content-Security-Policy:"));
    assert.ok(bridgePolicy, `sites/suppliers/${supplierSiteId}/_headers: /bridge/* sets no Content-Security-Policy`);
    assert.match(bridgePolicy, /; frame-ancestors %%ORIGIN_TENDERLENS%%;/, `sites/suppliers/${supplierSiteId}/_headers: the bridge must name TenderLens in frame-ancestors`);
  }
});

test("every site's page CSP allows the same model routers: the proxy, byok_router and OpenRouter, never any https: host", async () => {
  const expectedModelRouterSources = "'self' %%PROXY_URL%% %%BYOK_ROUTER_ORIGIN%% https://openrouter.ai";
  const headersFiles = [
    { label: "sites/tenderlens/_headers", text: await readFile(new URL("../../sites/tenderlens/_headers", import.meta.url), "utf8") },
    ...(await Promise.all(SUPPLIER_SITE_IDS.map(async (supplierSiteId) => ({ label: `sites/suppliers/${supplierSiteId}/_headers`, text: (await readSupplierFile(supplierSiteId, "_headers")).toString("utf8") })))),
  ];
  for (const { label, text } of headersFiles) {
    const pageRule = /^\/\*\n((?:[ \t]+.*\n)+)/m.exec(text);
    assert.ok(pageRule, `${label} has no /* rule`);
    const connectSources = /connect-src ([^;]+);/.exec(pageRule[1])?.[1];
    assert.ok(connectSources, `${label}: /* sets no connect-src`);
    assert.ok(connectSources.startsWith(expectedModelRouterSources), `${label}: connect-src must start with ${expectedModelRouterSources}`);
    assert.ok(!connectSources.split(/\s+/).includes("https:"), `${label}: connect-src must not allow every https: host`);
  }
});

test("every supplier's page rule sends the same Permissions-Policy as TenderLens", async () => {
  const permissionsPolicyLine = /^[ \t]+Permissions-Policy: .+$/m;
  const tenderLensPolicy = permissionsPolicyLine.exec(await readFile(new URL("../../sites/tenderlens/_headers", import.meta.url), "utf8"))?.[0];
  assert.ok(tenderLensPolicy, "sites/tenderlens/_headers sends no Permissions-Policy");
  for (const supplierSiteId of SUPPLIER_SITE_IDS) {
    const headersText = (await readSupplierFile(supplierSiteId, "_headers")).toString("utf8");
    const pageRule = /^\/\*\n((?:[ \t]+.*\n)+)/m.exec(headersText);
    assert.ok(pageRule, `sites/suppliers/${supplierSiteId}/_headers has no /* rule`);
    assert.equal(permissionsPolicyLine.exec(pageRule[1])?.[0], tenderLensPolicy, `sites/suppliers/${supplierSiteId}/_headers: /* must send TenderLens's Permissions-Policy`);
  }
});

test("every site has a 404.html for Cloudflare Pages, with no script and root-relative links", async () => {
  const notFoundPagePaths = ["sites/tenderlens/404.html", ...SUPPLIER_SITE_IDS.map((supplierSiteId) => `sites/suppliers/${supplierSiteId}/404.html`)];
  for (const notFoundPagePath of notFoundPagePaths) {
    const pageText = await readFile(new URL(`../../${notFoundPagePath}`, import.meta.url), "utf8");
    assert.match(pageText, /<title>Page not found · .+<\/title>/, `${notFoundPagePath} has no "Page not found" title`);
    assert.ok(!/<script\b/i.test(pageText), `${notFoundPagePath} must not load or inline any script`);
    assert.ok(!/\son[a-z]+=/i.test(pageText), `${notFoundPagePath} must not use inline event handlers`);
    // Pages serves 404.html at any unknown path, however deep, so links must start at the root.
    for (const [, linkTarget] of pageText.matchAll(/(?:href|src)="([^"]*)"/g)) {
      assert.ok(linkTarget.startsWith("/"), `${notFoundPagePath}: "${linkTarget}" must be root-relative`);
    }
  }
});
