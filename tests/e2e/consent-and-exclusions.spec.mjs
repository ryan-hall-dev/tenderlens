// @ts-check
/* global window, document -- used inside page.evaluate callbacks, which run in the browser */
/**
 * Permissions: a declined market supplier is "declined, not used" and the fair ranges are
 * computed without it; a market supplier unticked on "Ready to check" needs a reason, gets no
 * card and no request at all, and its reason is printed on the report.
 */

import { computeFairRange } from "../../sites/tenderlens/js/fair-range.js";
import { EXPECTED_BID_B, expect, LOCAL_SITE_ORIGINS, readRouterRecords, test } from "./support/fixtures.mjs";
import { loadBid, MARKET_SUPPLIER_NAMES, openTenderLens, readState, runPriceCheck, waitForRunToSettle } from "./support/tenderlens.mjs";

const HALO_NAME = "Halo Hygiene Distributors";
const HALO_ORIGIN = LOCAL_SITE_ORIGINS["halo-hygiene"];
const HALO_EXCLUSION_REASON = "Not on the approved supplier list this year (e2e)";

test("decline: the supplier is 'declined, not used' and the ranges are recomputed without it", async ({ page, guards }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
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

  const resultsView = page.locator("#view-results");
  await expect(resultsView.locator(".results-strip")).toContainText("3 of 4 market suppliers used");
  await expect(resultsView.locator(".changes-list")).toContainText(`${HALO_NAME} declined on the permission card, not asked.`);
  await expect(page.locator("#run-status-message")).toContainText(`${HALO_NAME}: declined, not used.`);

  // The declined site was never contacted for prices, and the model was never told to ask it.
  expect(await guards.requestsTo(HALO_ORIGIN, startedAt)).toEqual([]);
  const askerCalls = (await readRouterRecords()).filter((record) => record.role === "supplier_asker").flatMap((record) => record.replyToolCalls.map((call) => call.name));
  expect(askerCalls).toContain("bulkline_quotes");
  expect(askerCalls).not.toContain("halo_hygiene_quotes");
});

test("an unticked market supplier needs a reason, gets no permission card and no request, and the reason is on the report", async ({ page, guards }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  const reasonInput = page.locator("#check-market-supplier-halo-hygiene-reason");
  await expect(reasonInput).toBeHidden();
  await page.locator("#check-market-supplier-halo-hygiene").uncheck();
  await expect(reasonInput).toBeVisible();
  await expect(page.locator("#check-start-button")).toBeDisabled();
  await expect(page.locator("#check-start-checklist")).toContainText(`A reason for leaving out ${HALO_NAME}`);
  await reasonInput.fill(HALO_EXCLUSION_REASON);
  await expect(page.locator("#check-start-button")).toBeEnabled();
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

  await expect(page.locator("#view-results .changes-list")).toContainText(`${HALO_NAME} left out. Reason: ${HALO_EXCLUSION_REASON}`);
  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  await expect(page.locator(".report-document__list--changes")).toContainText(`Market supplier ${HALO_NAME} excluded. Reason: ${HALO_EXCLUSION_REASON}`);
});

/**
 * Where each choice button sits relative to the viewport and the card, as the card opened.
 * @param {import("playwright/test").Page} page
 */
function measureChoiceButtons(page) {
  return page.evaluate(() => {
    const cardBox = /** @type {HTMLElement} */ (document.querySelector("#consent-root .permission-card")).getBoundingClientRect();
    return [...document.querySelectorAll("#consent-root [data-consent-choice]")].map((button) => {
      const buttonBox = button.getBoundingClientRect();
      return {
        choice: /** @type {HTMLElement} */ (button).dataset.consentChoice,
        isInsideViewport: buttonBox.top >= 0 && buttonBox.left >= 0 && buttonBox.bottom <= window.innerHeight && buttonBox.right <= window.innerWidth,
        isInsideCard: buttonBox.top >= cardBox.top && buttonBox.left >= cardBox.left && buttonBox.bottom <= cardBox.bottom && buttonBox.right <= cardBox.right,
      };
    });
  });
}

// Regression: on phones and short laptop screens Decline (and sometimes all choices) opened
// below the fold, so a visitor could think there was no way to refuse.
test("every permission choice is visible without scrolling when the card opens, on phones and short screens", async ({ page }) => {
  const viewportSizes = [
    { width: 390, height: 844 },
    { width: 390, height: 664 },
    { width: 1280, height: 650 },
    { width: 320, height: 568 },
    { width: 1440, height: 900 },
  ];
  const everyChoiceVisible = ["allow", "always", "decline"].map((choice) => ({ choice, isInsideViewport: true, isInsideCard: true }));
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  await page.setViewportSize(viewportSizes[0]);
  await page.locator("#check-start-button").click();

  for (const [cardIndex, supplierName] of MARKET_SUPPLIER_NAMES.entries()) {
    await expect(page.locator("#consent-root .permission-card h2")).toContainText(supplierName, { timeout: 30_000 });
    expect(await measureChoiceButtons(page), `${supplierName} card at ${JSON.stringify(viewportSizes[cardIndex])}`).toEqual(everyChoiceVisible);
    // Each next card opens at the next size; the last size is checked by resizing the last card.
    await page.setViewportSize(viewportSizes[cardIndex + 1]);
    if (cardIndex === MARKET_SUPPLIER_NAMES.length - 1) {
      expect(await measureChoiceButtons(page), `${supplierName} card at ${JSON.stringify(viewportSizes[cardIndex + 1])}`).toEqual(everyChoiceVisible);
    }
    await page.locator('#consent-root [data-consent-choice="allow"]').click();
  }
  expect(await waitForRunToSettle(page)).toBe("done");
});

// Regression: Bid A without Halo Hygiene puts line 5 one step above the top (R382.00 vs
// R380.65, +0.35%), whose whole percent rounds to 0 and read as "+0%" everywhere.
test("a line above the range by under half a percent shows +<1%, never +0%; the stored percent stays 0", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-a");
  const { outcome } = await runPriceCheck(page, { chooseFor: (supplierName) => (supplierName === HALO_NAME ? "decline" : "allow") });
  expect(outcome).toBe("done");
  const lineFive = (await readState(page)).results.lines.find((/** @type {any} */ line) => line.line === 5);
  expect([lineFive.rating, lineFive.bidUnitCents, lineFive.topCents, lineFive.percentAbove]).toEqual(["above_range", 38200, 38065, 0]);

  const resultsView = page.locator("#view-results");
  const lineFiveRow = resultsView.locator(".line-table tbody tr", { has: page.locator('button[data-line="5"]') });
  await expect(lineFiveRow).toContainText("+<1%");
  await resultsView.locator('button[data-line="5"]').click();
  const evidencePanel = page.locator("#evidence-panel");
  await expect(evidencePanel.locator("h2")).toContainText("Evidence · Line 5");
  await expect(evidencePanel).toContainText("R382.00 · +<1%");

  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  const report = page.locator("#view-report");
  const reportRowForLineFive = report.locator("tr").filter({ has: page.locator("td:first-child", { hasText: /^5$/ }) }).first();
  await expect(reportRowForLineFive.locator(".report-table__rating")).toHaveText("Above range (+<1%)");
  await expect(report).toContainText("Above range (+<1%)");
  for (const view of [resultsView, report]) expect(await view.innerText()).not.toContain("+0%");
});
