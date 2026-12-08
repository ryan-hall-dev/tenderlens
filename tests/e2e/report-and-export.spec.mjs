// @ts-check
/* global window -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Report, clarification request, downloads and verification:
 * - changed allowance and threshold, an excluded market supplier and an excluded match are
 *   all printed on the report with their reasons;
 * - Turn 2 drafts the request; "Approve & download" saves the files (waitForEvent('download'));
 * - the downloaded check record gives the same fingerprint in Node as in the browser;
 * - chat "export the files" opens the confirmation; Cancel downloads nothing, Approve downloads;
 * - verify.html: matches, does not match, and the bid-file diff.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computeFingerprint } from "../../sites/tenderlens/js/fingerprint.js";
import { NEUTRAL_OPENING_PARAGRAPH } from "../mock-router/scripted-router.mjs";
import { EXPECTED_BID_B, expect, readRouterRecords, TENDERLENS_ORIGIN, test } from "./support/fixtures.mjs";
import { chooseSampleBid, draftClarificationRequest, openTenderLens, readState, runPriceCheck, waitForAgentIdle } from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Page} Page */
/** @typedef {import("playwright/test").TestInfo} TestInfo */

const BID_B_CSV_PATH = fileURLToPath(new URL("../../data/bids/bid_B_goldline.csv", import.meta.url));
const HANDLING_REASON = "Rural delivery adds handling costs (e2e)";
const THRESHOLD_REASON = "Committee policy for this tender (e2e)";
const HALO_EXCLUSION_REASON = "Not on the approved supplier list this year (e2e)";
const MATCH_EXCLUSION_REASON = "Product specification differs from the tender (e2e)";

/**
 * Clicks a button and collects the given number of downloads, saved under the test's output folder.
 * @param {Page} page
 * @param {() => Promise<void>} trigger
 * @param {number} expectedCount
 * @param {TestInfo} testInfo
 * @returns {Promise<Map<string, string>>} file name → saved path
 */
async function collectDownloads(page, trigger, expectedCount, testInfo) {
  /** @type {import("playwright/test").Download[]} */
  const downloads = [];
  const onDownload = (/** @type {import("playwright/test").Download} */ download) => downloads.push(download);
  page.on("download", onDownload);
  const firstDownload = page.waitForEvent("download");
  await trigger();
  await firstDownload;
  await expect.poll(() => downloads.length).toBe(expectedCount);
  page.off("download", onDownload);
  /** @type {Map<string, string>} */
  const savedPaths = new Map();
  for (const download of downloads) {
    const savedPath = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(savedPath);
    savedPaths.set(download.suggestedFilename(), savedPath);
  }
  return savedPaths;
}

/**
 * Bid B check, then the draft, then "Approve & download" of the request and the record.
 * @param {Page} page
 * @param {TestInfo} testInfo
 */
async function runCheckDraftAndDownload(page, testInfo) {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await page.getByRole("button", { name: "Evidence report & clarification" }).click();
  await draftClarificationRequest(page);
  await page.locator("#report-export-report").uncheck();
  return collectDownloads(page, () => page.getByRole("button", { name: "Approve & download" }).click(), 2, testInfo);
}

test("changed settings, an excluded supplier and an excluded match are on the report with reasons; draft, approve and download", async ({ page }, testInfo) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  await page.locator("#check-allowance-handlingAllowanceBp").fill("7");
  await page.locator("#check-allowance-handlingAllowanceBp-reason").fill(HANDLING_REASON);
  await page.locator("#check-allowance-significantlyAboveThresholdBp").fill("30");
  await page.locator("#check-allowance-significantlyAboveThresholdBp-reason").fill(THRESHOLD_REASON);
  await page.locator("#check-market-supplier-halo-hygiene").uncheck();
  await page.locator("#check-market-supplier-halo-hygiene-reason").fill(HALO_EXCLUSION_REASON);
  expect((await runPriceCheck(page, { includedSupplierCount: 3 })).outcome).toBe("done");

  // Exclude Bulkline's match on line 1 from the evidence panel; the ranges recompute.
  const fingerprintBefore = (await readState(page)).fingerprint.fullHash;
  await page.locator('#view-results button[data-line="1"]').click();
  const evidencePanel = page.locator("#evidence-panel");
  await evidencePanel.getByRole("button", { name: "Exclude a match" }).click();
  await evidencePanel.getByLabel(/^Bulkline Wholesale/).check();
  await evidencePanel.locator("textarea").fill(MATCH_EXCLUSION_REASON);
  await evidencePanel.getByRole("button", { name: "Exclude this match" }).click();
  await page.waitForFunction(
    (previousHash) => {
      const state = /** @type {any} */ (window).__tenderLens.store.getState();
      return state.excludedMatches.length === 1 && !state.resultsAreStale && state.fingerprint !== null && state.fingerprint.fullHash !== previousHash;
    },
    fingerprintBefore,
  );
  await expect(evidencePanel).toContainText(`Excluded. Reason: ${MATCH_EXCLUSION_REASON}`);

  const state = await readState(page);
  expect(state.results.settingsChanges.map((/** @type {any} */ change) => [change.setting, change.settingValue, change.reason])).toEqual([
    ["handlingAllowanceBp", 700, HANDLING_REASON],
    ["significantlyAboveThresholdBp", 3000, THRESHOLD_REASON],
  ]);
  expect(state.checkRecord.excludedSuppliers).toEqual([{ supplierId: "halo-hygiene", supplierName: "Halo Hygiene Distributors", reason: HALO_EXCLUSION_REASON }]);
  expect(state.checkRecord.excludedMatches).toEqual([{ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: MATCH_EXCLUSION_REASON }]);

  await page.getByRole("button", { name: "Evidence report & clarification" }).click();
  const changes = page.locator(".report-document__list--changes");
  await expect(changes).toContainText(`Handling & admin allowance changed from the policy default 5% to 7%. Reason: ${HANDLING_REASON}`);
  await expect(changes).toContainText(`Reason: ${THRESHOLD_REASON}`);
  await expect(changes).toContainText(`Market supplier Halo Hygiene Distributors excluded. Reason: ${HALO_EXCLUSION_REASON}`);
  await expect(changes).toContainText(`Line 1: Bulkline Wholesale's match BL-1010 excluded from the range. Reason: ${MATCH_EXCLUSION_REASON}`);
  await expect(page.locator("#view-report")).toContainText(state.fingerprint.fullHash);

  // Turn 2: report_writer drafts the prose; code adds the addressee, lines and prices.
  await expect(page.locator("#report-letter")).toContainText("No draft yet");
  await draftClarificationRequest(page);
  const letter = page.locator("#report-letter");
  await expect(letter).toContainText(NEUTRAL_OPENING_PARAGRAPH);
  await expect(letter).toContainText(EXPECTED_BID_B.tender.bidderName);
  const roles = (await readRouterRecords()).map((record) => record.role);
  expect(roles).toContain("report_writer");

  // Approve & download: nothing before the click, then exactly the two ticked files.
  await page.locator("#report-export-report").uncheck();
  const savedPaths = await collectDownloads(page, () => page.getByRole("button", { name: "Approve & download" }).click(), 2, testInfo);
  expect([...savedPaths.keys()].sort()).toEqual(["check-record.json", "clarification-request.txt"]);
  await expect(page.locator(".approval-box__message")).toHaveText("Saved to this device: clarification-request.txt, check-record.json.");

  const downloadedRecord = JSON.parse(readFileSync(/** @type {string} */ (savedPaths.get("check-record.json")), "utf8"));
  expect(await computeFingerprint(downloadedRecord)).toEqual(state.fingerprint);
  const letterText = readFileSync(/** @type {string} */ (savedPaths.get("clarification-request.txt")), "utf8");
  expect(letterText).toContain(NEUTRAL_OPENING_PARAGRAPH);
  expect(letterText).toContain(EXPECTED_BID_B.tender.tenderNumber);
});

test("chat 'export the files' asks first: Cancel downloads nothing, Approve downloads both files", async ({ page }) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await page.getByRole("button", { name: "Evidence report & clarification" }).click();
  await draftClarificationRequest(page);
  await page.getByRole("button", { name: "← Back to results" }).click();
  await expect(page.locator("#agent-panel")).toBeVisible();

  /** @type {string[]} */
  const downloadedFileNames = [];
  page.on("download", (download) => downloadedFileNames.push(download.suggestedFilename()));

  const sendChat = async (/** @type {string} */ text) => {
    await page.locator("#ns-input").fill(text);
    await page.locator("#ns-send").click();
  };
  await sendChat("export the files");
  const dialog = page.locator("#action-confirm");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".action-confirm__summary")).toHaveText(`export_files on ${TENDERLENS_ORIGIN} (irreversible)`);
  expect(JSON.parse(await dialog.locator(".action-confirm__arguments").innerText())).toEqual({ file_names: ["clarification-request.txt", "check-record.json"] });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await waitForAgentIdle(page);
  await expect(page.locator('[data-ns-slot="chat"]')).toContainText("Export finished with status cancelled.");
  expect(downloadedFileNames).toEqual([]);

  await sendChat("export the files");
  await expect(dialog).toBeVisible();
  const firstDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Approve & download" }).click();
  await firstDownload;
  await waitForAgentIdle(page);
  await expect.poll(() => [...downloadedFileNames].sort()).toEqual(["check-record.json", "clarification-request.txt"]);
  await expect(page.locator('[data-ns-slot="chat"]')).toContainText("Export finished with status succeeded.");
});

test("verify.html: matches (full and short code), does not match, and the bid-file diff", async ({ page, context }, testInfo) => {
  const savedPaths = await runCheckDraftAndDownload(page, testInfo);
  const recordPath = /** @type {string} */ (savedPaths.get("check-record.json"));
  const { fingerprint } = await readState(page);

  const verifyPage = await context.newPage();
  const result = verifyPage.locator("#verify-result");
  /** @param {string} fingerprintInput @param {string | {name: string, mimeType: string, buffer: Buffer}} recordFile @param {string | {name: string, mimeType: string, buffer: Buffer} | null} bidFile */
  const verifyOnce = async (fingerprintInput, recordFile, bidFile) => {
    await verifyPage.goto(`${TENDERLENS_ORIGIN}/verify.html`);
    await verifyPage.locator("#verify-fingerprint").fill(fingerprintInput);
    await verifyPage.locator("#verify-record-file").setInputFiles(recordFile);
    if (bidFile) await verifyPage.locator("#verify-bid-file").setInputFiles(bidFile);
    await verifyPage.locator("#verify-submit").click();
    await expect(result.locator("#verify-outcome-heading")).toBeVisible();
  };

  await verifyOnce(fingerprint.fullHash, recordPath, BID_B_CSV_PATH);
  await expect(result.locator("#verify-outcome-heading")).toHaveText("Matches the fingerprint you entered");
  await expect(result.locator(".verify-bid-file")).toHaveAttribute("data-matches", "true");

  await verifyOnce(fingerprint.shortCode, recordPath, null);
  await expect(result.locator("#verify-outcome-heading")).toHaveText("Matches the fingerprint you entered");
  await expect(result.locator(".verify-short-code")).toBeVisible();

  // A record changed after the check: line 1's price lowered.
  const recordText = readFileSync(recordPath, "utf8");
  const tamperedRecord = JSON.parse(recordText);
  tamperedRecord.scheduleLines[0].unitPriceInclVatCents -= 1000;
  await verifyOnce(fingerprint.fullHash, { name: "check-record.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(tamperedRecord, null, 2)) }, BID_B_CSV_PATH);
  await expect(result.locator("#verify-outcome-heading")).toHaveText("Does not match");
  await expect(result.locator(".verify-bid-file__differences li")).toHaveCount(1);
  await expect(result.locator(".verify-bid-file__differences")).toContainText("1");

  // The genuine record against a bid file whose line 2 price was changed.
  const alteredBidCsv = readFileSync(BID_B_CSV_PATH, "utf8").replace(",80,each,89.50", ",80,each,79.50");
  await verifyOnce(fingerprint.fullHash, recordPath, { name: "bid_B_altered.csv", mimeType: "text/csv", buffer: Buffer.from(alteredBidCsv, "utf8") });
  await expect(result.locator("#verify-outcome-heading")).toHaveText("Matches the fingerprint you entered");
  const bidFileSection = result.locator(".verify-bid-file");
  await expect(bidFileSection).toHaveAttribute("data-matches", "false");
  await expect(bidFileSection).toContainText("bid_B_altered.csv differs from the check record");
  await expect(bidFileSection.locator("li")).toHaveCount(1);
  await expect(bidFileSection.locator("li")).toContainText("R79.50");
});
