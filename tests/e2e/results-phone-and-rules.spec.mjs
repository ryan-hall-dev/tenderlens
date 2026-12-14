// @ts-check
/* global window, document -- used inside page.evaluate / waitForFunction callbacks, which run in the browser */
/**
 * Results (v2-03) beyond the desktop table:
 * - on a 390 px phone the lines are stacked cards (no table header, no sideways scroll), a
 *   card opens the evidence with its Exact/Close match tags, and "Exclude a match" recalculates;
 * - "Change rules" on the results strip reopens the inline rules row on "Ready to check";
 *   a changed rule needs a reason, and "Back to results" shows the recalculated ranges with no
 *   new permission card or market supplier request.
 */

import { computeFairRange } from "../../sites/tenderlens/js/fair-range.js";
import { EXPECTED_BID_B, expect, readRouterRecords, SUPPLIER_ORIGINS, test } from "./support/fixtures.mjs";
import { formatRand, loadBid, openTenderLens, readState, runPriceCheck } from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Page} Page */

const MATCH_EXCLUSION_REASON = "Pack size differs from the tender (e2e phone)";
const HANDLING_REASON = "Rural delivery adds handling costs (e2e rules)";

/**
 * Waits for a recalculation to finish with a new fingerprint.
 * @param {Page} page
 * @param {string} previousFullHash
 */
async function waitForRecalculatedFingerprint(page, previousFullHash) {
  await page.waitForFunction(
    (previousHash) => {
      const state = /** @type {any} */ (window).__tenderLens.store.getState();
      return !state.resultsAreStale && state.fingerprint !== null && state.fingerprint.fullHash !== previousHash;
    },
    previousFullHash,
  );
}

/**
 * The fair-range result recomputed in Node from the page's own inputs.
 * @param {any} state
 * @param {string} requestText the exact request the permission cards showed
 */
function recomputeInNode(state, requestText) {
  return JSON.parse(
    JSON.stringify(
      computeFairRange({
        lines: state.schedule.lines,
        receiptsByOrigin: state.receipts,
        receiptProblemsByOrigin: state.receiptProblems,
        suppliers: state.suppliers,
        excludedMatches: state.excludedMatches,
        declinedOrigins: [],
        settings: state.settings,
        expectedRequestText: requestText,
        deliveryTown: state.tender.deliveryTown,
      }),
    ),
  );
}

test("390 px phone: line cards, the evidence with match tags, and Exclude a match", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  const { outcome, cards } = await runPriceCheck(page);
  expect(outcome).toBe("done");

  const resultsView = page.locator("#view-results");
  await expect(resultsView.locator("#results-heading")).toHaveText("5 lines need an explanation");
  // Cards, not a table: no column headers, the card labels shown, nothing wider than the screen.
  await expect(resultsView.locator(".line-table thead")).toBeHidden();
  await expect(resultsView.locator(".line-table tbody tr")).toHaveCount(EXPECTED_BID_B.lines.length);
  const lineOneCard = resultsView.locator('.line-table tbody tr[data-line="1"]');
  await expect(lineOneCard.locator(".line-table__number .line-table__card-label")).toBeVisible();
  await expect(lineOneCard.locator(".line-table__qty")).toBeHidden();
  await expect(lineOneCard.locator(".rating-chip")).toHaveAttribute("data-rating", EXPECTED_BID_B.lines[0].rating);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const cardBox = await lineOneCard.boundingBox();
  expect(cardBox?.width).toBeLessThanOrEqual(390);

  // A card opens its evidence: market prices with Exact/Close tags.
  await lineOneCard.locator('button[data-line="1"]').click();
  const evidencePanel = page.locator("#evidence-panel");
  await expect(evidencePanel.locator("h2")).toContainText("Evidence · Line 1");
  await expect(evidencePanel.locator("#evidence-heading")).toBeFocused();
  await expect(evidencePanel).toBeInViewport();
  const lineOne = EXPECTED_BID_B.lines[0];
  for (const comparable of lineOne.comparables) {
    const row = evidencePanel.locator(".market-prices__row", { hasText: comparable.sku });
    await expect(row.locator(".match-tag")).toHaveText(comparable.match === "exact" ? "Exact" : "Close");
    await expect(row.locator(".market-prices__price")).toHaveText(formatRand(comparable.deliveredInclVatCents));
  }
  await expect(evidencePanel).toContainText(formatRand(lineOne.topCents));

  // Exclude a match: a reason is required, then the range recalculates without it.
  const fingerprintBefore = (await readState(page)).fingerprint.fullHash;
  const excludeLink = evidencePanel.getByRole("button", { name: "Exclude a match" });
  await excludeLink.click();
  await expect(excludeLink).toHaveAttribute("aria-expanded", "true");
  const excludedComparable = lineOne.comparables[0];
  await evidencePanel.getByLabel(new RegExp(`\\(${excludedComparable.sku}\\)$`)).check();
  await evidencePanel.getByRole("button", { name: "Exclude this match" }).click();
  await expect(evidencePanel.locator(".field-error")).toHaveText("Give a reason; it is printed on the report.");
  await evidencePanel.getByLabel("Reason").fill(MATCH_EXCLUSION_REASON);
  await evidencePanel.getByRole("button", { name: "Exclude this match" }).click();
  await waitForRecalculatedFingerprint(page, fingerprintBefore);

  const state = await readState(page);
  expect(state.excludedMatches).toEqual([{ line: 1, supplierId: excludedComparable.supplierId, sku: excludedComparable.sku, reason: MATCH_EXCLUSION_REASON }]);
  expect(state.results).toEqual(recomputeInNode(state, cards[0].requestText));
  const recalculatedLineOne = state.results.lines.find((/** @type {any} */ line) => line.line === 1);
  expect(recalculatedLineOne.comparables.map((/** @type {any} */ comparable) => comparable.sku)).not.toContain(excludedComparable.sku);
  await expect(evidencePanel.locator(".market-prices__row.is-excluded")).toContainText(`Excluded. Reason: ${MATCH_EXCLUSION_REASON}`);
  await expect(resultsView.locator(".changes-list")).toContainText(`Line 1:`);
  await expect(resultsView.locator(".results-strip__fingerprint-value")).toHaveText(state.fingerprint.shortCode);
});

test("Change rules from results: the rules row reopens, a reason is required, Back to results recalculates without a new check", async ({ page, guards }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  const { outcome, cards } = await runPriceCheck(page);
  expect(outcome).toBe("done");
  const before = await readState(page);
  const routerRecordCountBefore = (await readRouterRecords()).length;
  const resultsStrip = page.locator("#view-results .results-strip");
  await expect(resultsStrip).toContainText("Rules: defaults");

  await resultsStrip.getByRole("button", { name: "Change rules" }).click();
  const readyView = page.locator("#view-ready");
  await expect(readyView).toBeVisible();
  await expect(page.locator("#ready-rules-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#ready-rules-panel")).toBeVisible();
  await expect(page.locator("#check-allowance-paymentDelayAllowanceBp")).toBeFocused();
  // Editing results, not starting a check: "Back to results" replaces "Check prices".
  await expect(page.locator("#check-start-button")).toBeHidden();
  const backButton = page.locator("#ready-back-to-results-button");
  await expect(backButton).toBeVisible();
  await expect(backButton).toBeEnabled();

  const changedAt = Date.now();
  await page.locator("#check-allowance-handlingAllowanceBp").fill("7");
  await expect(backButton).toBeDisabled();
  await expect(page.locator("#ready-back-to-results-checklist")).toContainText("A reason for changing the Handling & admin");
  await page.locator("#check-allowance-handlingAllowanceBp-reason").fill(HANDLING_REASON);
  await expect(backButton).toBeEnabled();
  await expect(page.locator("#ready-rules-toggle")).toContainText("Adjusted");
  await backButton.click();

  await expect(page.locator("#view-results")).toBeVisible();
  await waitForRecalculatedFingerprint(page, before.fingerprint.fullHash);
  const after = await readState(page);
  expect(after.run.id).toBe(before.run.id);
  expect(after.settings.handlingAllowanceBp).toBe(700);
  expect(after.results.settingsChanges.map((/** @type {any} */ change) => [change.setting, change.settingValue, change.reason])).toEqual([["handlingAllowanceBp", 700, HANDLING_REASON]]);
  expect(after.results).toEqual(recomputeInNode(after, cards[0].requestText));
  // +2 percentage points of allowance raises every top of range.
  const topOf = (/** @type {any} */ state, /** @type {number} */ line) => state.results.lines.find((/** @type {any} */ candidate) => candidate.line === line).topCents;
  expect(topOf(after, 1)).toBeGreaterThan(topOf(before, 1));
  await expect(resultsStrip).toContainText("Rules: adjusted");
  await expect(page.locator("#view-results .changes-list")).toContainText(`Handling & admin allowance changed from 5% to 7%. Reason: ${HANDLING_REASON}`);

  // Recalculated in the browser: no permission card, no market supplier or model request.
  await expect(page.locator("#consent-root .permission-card")).toHaveCount(0);
  for (const origin of SUPPLIER_ORIGINS) expect(await guards.requestsTo(origin, changedAt), origin).toEqual([]);
  expect((await readRouterRecords()).length).toBe(routerRecordCountBefore);
});
