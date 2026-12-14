// @ts-check
/**
 * Uploads (the critical data path) through "Ready to check" (v2-02) to results:
 * - a CSV with every tender detail: the details are read from the file, no inputs shown, and
 *   the check gives Bid B's golden results and figures;
 * - the same bid as Excel (.xlsx) gives the same schedule and the same results;
 * - a file with only the item table: inline inputs for the three details, "Check prices" waits
 *   for them, and the typed details are what the check records;
 * - "Wrong file? Choose another" swaps the bid in place, and a broken replacement shows errors;
 * - the signed-schedule tick box is required for an upload, never shown for the sample.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXPECTED_BID_B, expect, readRouterRecords, test } from "./support/fixtures.mjs";
import {
  BID_B_CSV_PATH,
  BID_B_XLSX_PATH,
  formatRand,
  goldenView,
  loadSampleFromFirstVisit,
  openTenderLens,
  readState,
  runPriceCheck,
  uploadFromFirstVisit,
  waitForScheduleFile,
} from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Page} Page */

const BID_A_CSV_PATH = fileURLToPath(new URL("../../data/bids/bid_A_thandeka.csv", import.meta.url));
const BID_B_CSV_TEXT = readFileSync(BID_B_CSV_PATH, "utf8");
/** Bid B without the six tender detail rows above its header row. */
const TABLE_ONLY_CSV_TEXT = BID_B_CSV_TEXT.split("\n").slice(6).join("\n");
/** Details typed for the table-only file; none of them is in a sample bid. */
const TYPED_TENDER = { tenderNumber: "E2E/TABLE/2026/007", deliveryTown: "Umzimvelo", bidderName: "Typed Bidder Trading (e2e)" };

/** @param {string} name @param {string} text */
const csvFile = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });

/**
 * Bid B's verdict on screen: band figures and the filter chip counts (3 / 2 / 14 / 1).
 * @param {Page} page
 */
async function expectBidBResultsOnScreen(page) {
  const resultsView = page.locator("#view-results");
  await expect(resultsView).toBeVisible();
  await expect(resultsView.locator("#results-heading")).toHaveText("5 lines need an explanation");
  await expect(resultsView.locator(".results-band__amount-above")).toHaveText("R129,474.80");
  await expect(resultsView.locator(".results-band__percent-of-bid")).toHaveText("32%");
  await expect(resultsView.locator(".results-band__figure")).toHaveText(formatRand(EXPECTED_BID_B.totals.bidTotalCents));
  const chipCount = (/** @type {string} */ filter) => resultsView.locator(`.filter-chips [data-filter="${filter}"] .filter-chip__count`);
  await expect(chipCount("all")).toHaveText(String(EXPECTED_BID_B.lines.length));
  await expect(chipCount("needs_explanation")).toHaveText("5");
  await expect(chipCount("significantly_above")).toHaveText("3");
  await expect(chipCount("above_range")).toHaveText("2");
  await expect(chipCount("within_range")).toHaveText("14");
  await expect(chipCount("not_checked")).toHaveText("1");
  await expect(resultsView.locator(".line-table tbody tr")).toHaveCount(EXPECTED_BID_B.lines.length);
}

/**
 * Ticks the signed-schedule box an upload needs, then runs the check through every card.
 * @param {Page} page
 */
async function confirmSignedScheduleAndCheck(page) {
  await page.locator("#ready-signed-schedule").check();
  await expect(page.locator("#check-start-button")).toBeEnabled();
  const { outcome } = await runPriceCheck(page);
  expect(outcome).toBe("done");
}

test("CSV upload with every tender detail: read from the file, then Bid B's results", async ({ page }) => {
  await openTenderLens(page);
  await uploadFromFirstVisit(page, BID_B_CSV_PATH);
  const summary = page.locator("#ready-summary");
  await expect(summary).toContainText(EXPECTED_BID_B.tender.tenderNumber);
  await expect(summary).toContainText(EXPECTED_BID_B.tender.deliveryTown);
  // An upload is the bidder's own file, so no "(fictional)" mark.
  await expect(summary.locator('[data-detail="bidderName"] .ready-summary__value')).toHaveText(EXPECTED_BID_B.tender.bidderName);
  await expect(summary).toContainText(formatRand(EXPECTED_BID_B.totals.bidTotalCents));
  for (const inputId of ["#ready-tenderNumber", "#ready-deliveryTown", "#ready-bidderName"]) await expect(page.locator(inputId)).toBeHidden();

  await confirmSignedScheduleAndCheck(page);
  const state = await readState(page);
  expect(goldenView(state.results)).toEqual({ lines: EXPECTED_BID_B.lines, totals: EXPECTED_BID_B.totals, supplierMatchCounts: EXPECTED_BID_B.supplierMatchCounts });
  expect(state.tender).toEqual(EXPECTED_BID_B.tender);
  await expectBidBResultsOnScreen(page);

  // The lines needing an explanation come first; the filter narrows the table to them.
  await page.locator('.filter-chips [data-filter="needs_explanation"]').click();
  await expect(page.locator('.filter-chips [data-filter="needs_explanation"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#view-results .line-table tbody tr")).toHaveCount(5);
  await expect(page.locator('#view-results .line-table tbody tr .rating-chip[data-rating="within_range"]')).toHaveCount(0);
});

test("Excel: Bid B as .xlsx gives the same schedule and the same results as the CSV", async ({ page }) => {
  await openTenderLens(page);
  await uploadFromFirstVisit(page, BID_B_CSV_PATH);
  const scheduleFromCsv = (await readState(page)).schedule;

  await openTenderLens(page);
  await uploadFromFirstVisit(page, BID_B_XLSX_PATH);
  await expect(page.locator("#ready-summary")).toContainText(EXPECTED_BID_B.tender.tenderNumber);
  const scheduleFromExcel = (await readState(page)).schedule;
  expect(scheduleFromExcel.fileName).toBe("bid_B_goldline.xlsx");
  expect(scheduleFromExcel.lines).toEqual(scheduleFromCsv.lines);

  await confirmSignedScheduleAndCheck(page);
  const state = await readState(page);
  expect(goldenView(state.results)).toEqual({ lines: EXPECTED_BID_B.lines, totals: EXPECTED_BID_B.totals, supplierMatchCounts: EXPECTED_BID_B.supplierMatchCounts });
  expect(state.tender).toEqual(EXPECTED_BID_B.tender);
  await expectBidBResultsOnScreen(page);
});

test("a file with only the item table: fill in the three details on Ready to check, then check", async ({ page, guards }) => {
  await openTenderLens(page);
  await uploadFromFirstVisit(page, csvFile("table_only.csv", TABLE_ONLY_CSV_TEXT));
  const startButton = page.locator("#check-start-button");
  const checklist = page.locator("#check-start-checklist");
  const hint = page.locator("#check-start-hint");
  const summary = page.locator("#ready-summary");
  await expect(startButton).toBeDisabled();
  // Said once: the box title says the details aren't in the file, the button points up at them.
  await expect(page.locator("#ready-summary-title")).toHaveText("Add the tender details (not in the file)");
  await expect(summary).not.toContainText("Not in the file");
  await expect(summary).toContainText(String(EXPECTED_BID_B.lines.length));
  await expect(hint).toHaveText("Fill in the details and tick the box above.");
  await expect(checklist).toBeHidden();

  await page.getByLabel("Tender number").fill(TYPED_TENDER.tenderNumber);
  await page.getByLabel("Delivery town").fill(TYPED_TENDER.deliveryTown);
  await page.locator("#ready-signed-schedule").check();
  await expect(hint).toHaveText("Fill in the details above.");
  await page.getByLabel("Bidder name").fill(TYPED_TENDER.bidderName);
  await expect(startButton).toBeEnabled();
  await expect(hint).toBeHidden();
  await expect(checklist).toBeHidden();
  // Clearing a detail disables it again.
  await page.getByLabel("Bidder name").fill(" ");
  await expect(startButton).toBeDisabled();
  await expect(hint).toHaveText("Fill in the details above.");
  await page.getByLabel("Bidder name").fill(TYPED_TENDER.bidderName);

  const { outcome } = await runPriceCheck(page);
  expect(outcome).toBe("done");
  const state = await readState(page);
  expect(state.tender).toEqual(TYPED_TENDER);
  expect(state.checkRecord.tender).toMatchObject(TYPED_TENDER);
  // Same lines as Bid B, so the same ranges.
  expect(goldenView(state.results).lines).toEqual(EXPECTED_BID_B.lines);
  await expect(page.locator("#view-results .results-strip")).toContainText(`${TYPED_TENDER.tenderNumber} · ${TYPED_TENDER.bidderName}`);

  // The typed bidder name and tender number stay private like the file's own.
  const supplierRequests = await Promise.all(guards.supplierRequestPromises);
  for (const request of supplierRequests) {
    expect(`${request.url}\n${request.postData}`).not.toContain(TYPED_TENDER.bidderName);
    expect(`${request.url}\n${request.postData}`).not.toContain(TYPED_TENDER.tenderNumber);
  }
  for (const record of await readRouterRecords()) {
    expect(record.requestBody).not.toContain(TYPED_TENDER.bidderName);
    expect(record.requestBody).not.toContain(TYPED_TENDER.tenderNumber);
  }
});

test("Wrong file? Choose another: swaps the bid in place; a broken replacement shows errors until a good one", async ({ page }) => {
  await openTenderLens(page);
  await loadSampleFromFirstVisit(page);
  const summary = page.locator("#ready-summary");
  await expect(summary).toContainText(`${EXPECTED_BID_B.tender.bidderName} (fictional)`);
  await expect(page.getByText("Wrong file? Choose another")).toBeVisible();
  const replacementInput = page.locator("#ready-schedule-file");
  const errors = page.locator("#ready-schedule-errors");
  const startButton = page.locator("#check-start-button");

  await replacementInput.setInputFiles(csvFile("broken.csv", BID_B_CSV_TEXT.replace(",80,each,89.50", ",80,each,abc-price")));
  await expect(errors).toBeVisible();
  await expect(errors).toContainText("broken.csv couldn't be loaded");
  await expect(errors).not.toContainText("abc-price");
  await expect(startButton).toBeDisabled();
  await expect(page.locator("#check-start-checklist")).toContainText("Pricing schedule file");
  await expect(page.locator("#view-ready")).toBeVisible();

  await replacementInput.setInputFiles(BID_A_CSV_PATH);
  await waitForScheduleFile(page, "bid_A_thandeka.csv");
  await expect(errors).toBeHidden();
  const bidA = JSON.parse(readFileSync(new URL("../../data/expected/bid-a.json", import.meta.url), "utf8"));
  await expect(summary).toContainText(bidA.tender.bidderName);
  await expect(summary).not.toContainText(EXPECTED_BID_B.tender.bidderName);
  await expect(summary).toContainText(formatRand(bidA.totals.bidTotalCents));
  // Now an upload: it needs the signed-schedule tick.
  await expect(page.locator("#ready-signed-schedule")).toBeVisible();
  await expect(startButton).toBeDisabled();
  await page.locator("#ready-signed-schedule").check();
  await expect(startButton).toBeEnabled();
  await page.locator("#check-start-button").click();
  await expect(page.locator("#consent-root .permission-card")).toBeVisible();
  expect((await readState(page)).tender).toEqual(bidA.tender);
});

test("the signed-schedule tick box is required for an upload and never shown for the sample", async ({ page }) => {
  await openTenderLens(page);
  await loadSampleFromFirstVisit(page);
  const signedCheckbox = page.locator("#ready-signed-schedule");
  const startButton = page.locator("#check-start-button");
  await expect(signedCheckbox).toBeHidden();
  await expect(startButton).toBeEnabled();
  await expect(page.locator("#check-start-checklist")).toBeHidden();

  // The same bid uploaded as a file.
  await page.locator("#ready-schedule-file").setInputFiles(BID_B_CSV_PATH);
  await expect(signedCheckbox).toBeVisible();
  await expect(page.getByLabel("I have checked that this file matches the bidder's signed pricing schedule")).not.toBeChecked();
  await expect(startButton).toBeDisabled();
  // Only the tick is missing: one pointer to it, no checklist repeating it.
  await expect(page.locator("#check-start-hint")).toHaveText("Tick the box above.");
  await expect(page.locator("#check-start-checklist")).toBeHidden();
  await signedCheckbox.check();
  await expect(startButton).toBeEnabled();
  await signedCheckbox.uncheck();
  await expect(startButton).toBeDisabled();

  // A file chosen again needs a fresh tick.
  await signedCheckbox.check();
  await page.locator("#ready-schedule-file").setInputFiles(BID_B_CSV_PATH);
  await expect(signedCheckbox).not.toBeChecked();
  await expect(startButton).toBeDisabled();
});
