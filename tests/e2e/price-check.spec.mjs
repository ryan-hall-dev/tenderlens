// @ts-check
/**
 * Price check through the real Worker and the four market supplier sites: Bid B and Bid A
 * equal the golden expected results, the evidence panel and fingerprint are shown, and the
 * permission cards show exactly what is sent (no bidder name, prices or tender number).
 */

import { computeFingerprint } from "../../sites/tenderlens/js/fingerprint.js";
import { EXPECTED_BID_A, EXPECTED_BID_B, expect, readRouterRecords, test } from "./support/fixtures.mjs";
import { loadBid, formatRand, goldenView, MARKET_SUPPLIER_NAMES, openTenderLens, readState, runPriceCheck } from "./support/tenderlens.mjs";
import { readDefaultModelFromWranglerConfig } from "../mock-router/scripted-router.mjs";
import { SUPPLIER_REQUEST_PLACEHOLDER } from "../../sites/tenderlens/js/agent/request-placeholder.js";

test("Bid B: golden results, evidence panel and fingerprint", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  const { outcome, cards } = await runPriceCheck(page);
  expect(outcome).toBe("done");
  expect(cards.map((card) => card.supplierName)).toEqual(MARKET_SUPPLIER_NAMES);

  const state = await readState(page);
  expect(goldenView(state.results)).toEqual({
    lines: EXPECTED_BID_B.lines,
    totals: EXPECTED_BID_B.totals,
    supplierMatchCounts: EXPECTED_BID_B.supplierMatchCounts,
  });
  expect(state.results.supplierStatuses.map((/** @type {any} */ status) => status.status)).toEqual(["used", "used", "used", "used"]);

  // What the page shows.
  const resultsView = page.locator("#view-results");
  await expect(resultsView).toBeVisible();
  await expect(resultsView.locator(".results-band__figure")).toHaveText(formatRand(EXPECTED_BID_B.totals.bidTotalCents));
  await expect(resultsView.locator(".results-band__amount-above")).toHaveText(formatRand(EXPECTED_BID_B.totals.amountAboveCents));
  await expect(resultsView.locator(".line-table tbody tr")).toHaveCount(EXPECTED_BID_B.lines.length);
  // After a model reply the chat's model badge leaves the hidden pending state and is shown.
  await expect(page.locator("#agent-app .ns-llmbadge")).toBeVisible();
  await expect(page.locator("#agent-app .ns-llmbadge")).not.toHaveClass(/\bpending\b/);
  await expect(page.locator("#agent-app .ns-chat")).toBeVisible();
  await expect(page.locator("#agent-app #ns-devtoggle")).toBeHidden();

  // Fingerprint: shown short code = the store's, and Node recomputes the same hash from the record.
  const nodeFingerprint = await computeFingerprint(state.checkRecord);
  expect(nodeFingerprint).toEqual(state.fingerprint);
  await expect(resultsView.locator(".fingerprint")).toHaveText(state.fingerprint.shortCode);

  // Evidence panel for line 1: every market supplier's product, match tag and delivered price.
  await resultsView.locator('button[data-line="1"]').click();
  const evidencePanel = page.locator("#evidence-panel");
  await expect(evidencePanel.locator("h2")).toContainText("Evidence · Line 1");
  const expectedLineOne = EXPECTED_BID_B.lines[0];
  for (const comparable of expectedLineOne.comparables) {
    const row = evidencePanel.locator(".market-prices__row", { hasText: comparable.sku });
    await expect(row).toContainText(comparable.productName);
    await expect(row).toContainText(formatRand(comparable.deliveredInclVatCents));
    await expect(row.locator(".match-tag")).toHaveText(comparable.match === "exact" ? "Exact" : "Close");
  }
  await expect(evidencePanel).toContainText(formatRand(expectedLineOne.bottomCents));
  await expect(evidencePanel).toContainText(formatRand(expectedLineOne.topCents));

  // The scripted model saw the verbatim request and the configured default model.
  const routerRecords = await readRouterRecords();
  const supplierQuoteCalls = routerRecords.filter((record) => record.role === "supplier" && record.replyToolCalls.length > 0);
  expect(supplierQuoteCalls).toHaveLength(4);
  for (const record of supplierQuoteCalls) expect(record.replyToolCalls[0].args.request_text).toBe(cards[0].requestText);
  // The askers sent the placeholder; the page put the card's exact text in its place, so each
  // market supplier received the bytes the card showed under "Exactly what will be sent".
  const askerSupplierCalls = routerRecords
    .filter((record) => record.role === "supplier_asker")
    .flatMap((record) => record.replyToolCalls)
    .filter((call) => call.name.endsWith("_quotes"));
  expect(askerSupplierCalls).toHaveLength(4);
  for (const call of askerSupplierCalls) expect(call.args.request).toBe(SUPPLIER_REQUEST_PLACEHOLDER);
  for (const record of supplierQuoteCalls) expect(record.lastUserText).toBe(cards[0].requestText);
  for (const card of cards) {
    expect(card.cardText).toContain("Exactly what will be sent");
    expect(card.requestText).toBe(cards[0].requestText);
    expect(card.requestText).not.toContain(SUPPLIER_REQUEST_PLACEHOLDER);
  }
  const defaultModel = readDefaultModelFromWranglerConfig();
  for (const record of routerRecords) {
    expect(record.model).toBe(defaultModel);
    expect(record.authorization).toBe("worker-dummy-key");
  }
});

test("Bid A: golden results, every rated line within range", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-a");
  const { outcome } = await runPriceCheck(page);
  expect(outcome).toBe("done");
  const state = await readState(page);
  expect(goldenView(state.results)).toEqual({
    lines: EXPECTED_BID_A.lines,
    totals: EXPECTED_BID_A.totals,
    supplierMatchCounts: EXPECTED_BID_A.supplierMatchCounts,
  });
  await expect(page.locator("#view-results .results-band__figure")).toHaveText(formatRand(EXPECTED_BID_A.totals.bidTotalCents));
  expect(await computeFingerprint(state.checkRecord)).toEqual(state.fingerprint);
});

test("permission cards show the exact request, never the bidder, bid prices or tender number", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  const { cards } = await runPriceCheck(page);
  const state = await readState(page);
  expect(cards).toHaveLength(4);
  const bidUnitPrices = EXPECTED_BID_B.lines.map((/** @type {any} */ line) => formatRand(line.bidUnitCents));
  const bidPriceDigits = EXPECTED_BID_B.lines.map((/** @type {any} */ line) => (line.bidUnitCents / 100).toFixed(2));
  for (const card of cards) {
    const supplierOrigin = state.suppliers.find((/** @type {any} */ supplier) => supplier.name === card.supplierName).origin;
    expect(card.origin).toBe(supplierOrigin);
    expect(card.requestText.split("\n").slice(0, 2)).toEqual(["TENDERLENS-QUOTE/1", `town: ${EXPECTED_BID_B.tender.deliveryTown}`]);
    expect(card.requestText.split("\n")).toHaveLength(2 + EXPECTED_BID_B.lines.length);
    expect(card.cardText).not.toContain(EXPECTED_BID_B.tender.bidderName);
    expect(card.cardText).not.toContain(EXPECTED_BID_B.tender.tenderNumber);
    for (const price of [...bidUnitPrices, ...bidPriceDigits]) expect(card.requestText).not.toContain(price);
    expect(card.cardText).not.toMatch(/R\d/);
  }
});
