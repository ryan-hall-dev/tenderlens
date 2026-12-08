// @ts-check
/**
 * Permissions: a declined market supplier is "declined, not used" and the fair ranges are
 * computed without it; an excluded market supplier gets no card and no request at all.
 */

import { computeFairRange } from "../../sites/tenderlens/js/fair-range.js";
import { EXPECTED_BID_B, expect, LOCAL_SITE_ORIGINS, readRouterRecords, test } from "./support/fixtures.mjs";
import { chooseSampleBid, MARKET_SUPPLIER_NAMES, openTenderLens, readState, runPriceCheck } from "./support/tenderlens.mjs";

const HALO_NAME = "Halo Hygiene Distributors";
const HALO_ORIGIN = LOCAL_SITE_ORIGINS["halo-hygiene"];

test("decline: the supplier is 'declined, not used' and the ranges are recomputed without it", async ({ page, guards }) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  const startedAt = Date.now();
  const { outcome, cards } = await runPriceCheck(page, { chooseFor: (supplierName) => (supplierName === HALO_NAME ? "decline" : "allow") });
  expect(outcome).toBe("done");
  expect(cards.map((card) => card.supplierName)).toEqual(MARKET_SUPPLIER_NAMES);

  const state = await readState(page);
  const haloStatus = state.results.supplierStatuses.find((/** @type {any} */ status) => status.supplierId === "halo-hygiene");
  expect(haloStatus.status).toBe("declined");
  expect(Object.keys(state.receipts).sort()).toEqual(Object.values(LOCAL_SITE_ORIGINS).filter((origin) => origin !== HALO_ORIGIN && origin !== LOCAL_SITE_ORIGINS.tenderlens).sort());

  // Recomputed by the same fixed rules without Halo: equals the pure function run in Node.
  const recomputed = computeFairRange({
    lines: state.schedule.lines,
    receiptsByOrigin: state.receipts,
    receiptProblemsByOrigin: state.receiptProblems,
    suppliers: state.suppliers,
    excludedMatches: state.excludedMatches,
    declinedOrigins: [HALO_ORIGIN],
    settings: state.settings,
    expectedRequestText: cards[0].requestText,
    deliveryTown: state.tender.deliveryTown,
  });
  expect(state.results).toEqual(JSON.parse(JSON.stringify(recomputed)));
  const lineOne = state.results.lines.find((/** @type {any} */ line) => line.line === 1);
  expect(lineOne.comparables.map((/** @type {any} */ comparable) => comparable.supplierId)).toEqual(["bulkline", "umzimvelo-hardware", "cartwheel"]);
  // Median of R38.70, R44.99, R50.51 is R44.99; + 15% allowances = R51.7385 → R51.74.
  expect(lineOne.topCents).toBe(5174);
  expect(state.results.lines).not.toEqual(EXPECTED_BID_B.lines);

  const haloPanelRow = page.locator("#agent-panel .partner-list__item", { hasText: HALO_NAME });
  await expect(haloPanelRow).toContainText("Declined, not used");
  await expect(page.locator("#run-status-message")).toContainText(`${HALO_NAME}: declined, not used.`);

  // The declined site was never contacted for prices, and the model was never told to ask it.
  expect(await guards.requestsTo(HALO_ORIGIN, startedAt)).toEqual([]);
  const askerCalls = (await readRouterRecords()).filter((record) => record.role === "supplier_asker").flatMap((record) => record.replyToolCalls.map((call) => call.name));
  expect(askerCalls).toContain("bulkline_quotes");
  expect(askerCalls).not.toContain("halo_hygiene_quotes");
});

test("an excluded market supplier gets no permission card and no request", async ({ page, guards }) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  await page.locator("#check-market-supplier-halo-hygiene").uncheck();
  await expect(page.locator("#check-start-button")).toBeDisabled();
  await page.locator("#check-market-supplier-halo-hygiene-reason").fill("Not on the approved supplier list this year (e2e)");
  const startedAt = Date.now();
  const { outcome, cards } = await runPriceCheck(page, { includedSupplierCount: 3 });
  expect(outcome).toBe("done");
  expect(cards.map((card) => card.supplierName)).toEqual(MARKET_SUPPLIER_NAMES.filter((name) => name !== HALO_NAME));
  await expect(page.locator("#consent-root .permission-card")).toHaveCount(0);

  const state = await readState(page);
  expect(state.results.supplierStatuses.find((/** @type {any} */ status) => status.supplierId === "halo-hygiene").status).toBe("excluded");
  expect(state.receipts[HALO_ORIGIN]).toBeUndefined();
  expect(await guards.requestsTo(HALO_ORIGIN, startedAt)).toEqual([]);
  const supplierCalls = (await readRouterRecords()).filter((record) => record.role === "supplier" && record.replyToolCalls.length > 0);
  expect(supplierCalls).toHaveLength(3);
});
