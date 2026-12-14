// @ts-check
/* global window -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Report, clarification request, downloads and verification:
 * - changed allowance and threshold, an excluded market supplier and an excluded match are
 *   all printed on the report with their reasons;
 * - Turn 2 drafts the request; each approval-box button starts at most one download (Chrome
 *   blocks a second download from one click); "Save report (PDF)" only opens the print dialog;
 * - the check record is saved as check-record-<date>-<short code>.json and gives the same
 *   fingerprint in Node as in the browser;
 * - chat exports one file per request ("export the files" = the check record): Cancel downloads
 *   nothing, an Approve one file, and the reply names it and points to the report buttons;
 * - a chat reply that claims a download no export_files call started gets the page's notice;
 *   real exports and Cancel get none, the next turn clears it and New chat removes it;
 * - verify.html: matches, does not match, the bid-file diff, and the PDF chosen by mistake.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computeFingerprint } from "../../sites/tenderlens/js/fingerprint.js";
import { NEUTRAL_OPENING_PARAGRAPH } from "../mock-router/scripted-router.mjs";
import { EXPECTED_BID_B, expect, readRouterRecords, TENDERLENS_ORIGIN, test } from "./support/fixtures.mjs";
import { loadBid, draftClarificationRequest, openTenderLens, readState, runPriceCheck, waitForAgentIdle } from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Page} Page */
/** @typedef {import("playwright/test").TestInfo} TestInfo */

const BID_B_CSV_PATH = fileURLToPath(new URL("../../data/bids/bid_B_goldline.csv", import.meta.url));
const HANDLING_REASON = "Rural delivery adds handling costs (e2e)";
const THRESHOLD_REASON = "Committee policy for this tender (e2e)";
const HALO_EXCLUSION_REASON = "Not on the approved supplier list this year (e2e)";
const MATCH_EXCLUSION_REASON = "Product specification differs from the tender (e2e)";

const SAVED_CHECK_RECORD_NAME_PATTERN = /^check-record-\d{4}-\d{2}-\d{2}-TL-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}\.json$/;

/**
 * Counts every download the page starts, so a test can prove one click started only one.
 * @param {Page} page
 */
function watchDownloads(page) {
  /** @type {import("playwright/test").Download[]} */
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  return downloads;
}

/**
 * Clicks one approval-box button and saves the one download it starts under the test's
 * output folder. Fails if the click started more than one download.
 * @param {Page} page
 * @param {import("playwright/test").Download[]} allDownloads from watchDownloads
 * @param {string} buttonName
 * @param {TestInfo} testInfo
 * @returns {Promise<{ fileName: string, savedPath: string }>}
 */
async function downloadWithButton(page, allDownloads, buttonName, testInfo) {
  const countBefore = allDownloads.length;
  const nextDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: buttonName }).click();
  const download = await nextDownload;
  const fileName = download.suggestedFilename();
  // The page reports the download only after starting it, so a second one would be counted by now.
  await expect(page.locator(".approval-box__message")).toHaveText(`Download started: ${fileName}. Check your Downloads folder.`);
  expect(allDownloads.length - countBefore, `downloads started by "${buttonName}"`).toBe(1);
  const savedPath = testInfo.outputPath(fileName);
  await download.saveAs(savedPath);
  return { fileName, savedPath };
}

/**
 * Bid B check, then the draft, then "Download check record".
 * @param {Page} page
 * @param {TestInfo} testInfo
 */
async function runCheckDraftAndDownloadRecord(page, testInfo) {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  await draftClarificationRequest(page);
  return downloadWithButton(page, watchDownloads(page), "Download check record", testInfo);
}

test("changed settings, an excluded supplier and an excluded match are on the report with reasons; draft, approve and download", async ({ page }, testInfo) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  await page.locator("#ready-rules-toggle").click();
  await expect(page.locator("#ready-rules-panel")).toBeVisible();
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

  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  const changes = page.locator(".report-document__list--changes");
  await expect(changes).toContainText(`Handling & admin allowance changed from the policy default 5% to 7%. Reason: ${HANDLING_REASON}`);
  await expect(changes).toContainText(`Reason: ${THRESHOLD_REASON}`);
  await expect(changes).toContainText(`Market supplier Halo Hygiene Distributors excluded. Reason: ${HALO_EXCLUSION_REASON}`);
  await expect(changes).toContainText(`Line 1: Bulkline Wholesale's match BL-1010 excluded from the range. Reason: ${MATCH_EXCLUSION_REASON}`);
  await expect(page.locator("#view-report")).toContainText(state.fingerprint.fullHash);

  // Turn 2: report_writer drafts the prose; code adds the addressee, lines and prices.
  await expect(page.locator("#report-letter")).toContainText("No draft yet");
  await expect(page.getByRole("button", { name: "Download clarification request" })).toBeDisabled();
  await expect(page.locator("#report-download-request-blocker")).toHaveText("Draft the clarification request first.");
  await draftClarificationRequest(page);
  const letter = page.locator("#report-letter");
  await expect(letter).toContainText(NEUTRAL_OPENING_PARAGRAPH);
  await expect(letter).toContainText(EXPECTED_BID_B.tender.bidderName);
  const roles = (await readRouterRecords()).map((record) => record.role);
  expect(roles).toContain("report_writer");

  await expect(page.locator("#report-download-request-blocker")).toBeHidden();

  // One button per file: nothing before a click, then exactly one download per click.
  const allDownloads = watchDownloads(page);
  await page.evaluate(() => {
    /** @type {any} */ (window).__printCallCount = 0;
    window.print = () => {
      /** @type {any} */ (window).__printCallCount += 1;
    };
  });
  await page.getByRole("button", { name: "Save report (PDF)" }).click();
  await expect(page.locator(".approval-box__message")).toHaveText("Print dialog opened. Choose “Save as PDF” there to save the evidence report.");
  expect(await page.evaluate(() => /** @type {any} */ (window).__printCallCount)).toBe(1);
  expect(allDownloads).toHaveLength(0);

  const letterFile = await downloadWithButton(page, allDownloads, "Download clarification request", testInfo);
  expect(letterFile.fileName).toBe("clarification-request.txt");
  const recordFile = await downloadWithButton(page, allDownloads, "Download check record", testInfo);
  const finalState = await readState(page);
  expect(recordFile.fileName).toBe(`check-record-${finalState.checkRecord.createdAt.slice(0, 10)}-${finalState.fingerprint.shortCode}.json`);
  expect(recordFile.fileName).toMatch(SAVED_CHECK_RECORD_NAME_PATTERN);
  await expect(page.locator("#report-download-record-description")).toContainText(`Saved as ${recordFile.fileName}. Verify a report needs this check record (.json), not the PDF.`);
  expect(allDownloads).toHaveLength(2);

  const downloadedRecord = JSON.parse(readFileSync(recordFile.savedPath, "utf8"));
  expect(await computeFingerprint(downloadedRecord)).toEqual(state.fingerprint);
  const letterText = readFileSync(letterFile.savedPath, "utf8");
  expect(letterText).toContain(NEUTRAL_OPENING_PARAGRAPH);
  expect(letterText).toContain(EXPECTED_BID_B.tender.tenderNumber);
});

test("chat exports one file per request: Cancel downloads nothing, each Approve downloads one file", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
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
  expect(JSON.parse(await dialog.locator(".action-confirm__arguments").innerText())).toEqual({ file_names: ["check-record.json"] });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await waitForAgentIdle(page);
  await expect(page.locator('[data-ns-slot="chat"] .ns-msg.bot').last()).toHaveText("Export finished with status cancelled.");
  expect(downloadedFileNames).toEqual([]);

  // "The files": one file per request (the check record), and the reply points to the
  // report screen's buttons for the others.
  await sendChat("export the files");
  await expect(dialog).toBeVisible();
  expect(JSON.parse(await dialog.locator(".action-confirm__arguments").innerText())).toEqual({ file_names: ["check-record.json"] });
  const recordDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Approve & download" }).click();
  await recordDownload;
  await waitForAgentIdle(page);
  await expect(dialog).toHaveCount(0);
  expect(downloadedFileNames).toHaveLength(1);
  expect(downloadedFileNames[0]).toMatch(SAVED_CHECK_RECORD_NAME_PATTERN);
  await expect(page.locator('[data-ns-slot="chat"] .ns-msg.bot').last()).toHaveText(
    `Export finished with status succeeded. Your download of ${downloadedFileNames[0]} has started; you'll find it in your Downloads folder. To get the clarification request or the report too, use the “Download clarification request” or “Save report (PDF)” button on the Evidence report & clarification screen.`,
  );

  await sendChat("download the clarification request");
  await expect(dialog).toBeVisible();
  expect(JSON.parse(await dialog.locator(".action-confirm__arguments").innerText())).toEqual({ file_names: ["clarification-request.txt"] });
  const letterDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Approve & download" }).click();
  await letterDownload;
  await waitForAgentIdle(page);
  await expect(dialog).toHaveCount(0);
  expect(downloadedFileNames).toHaveLength(2);
  expect(downloadedFileNames[1]).toBe("clarification-request.txt");
  await expect(page.locator('[data-ns-slot="chat"] .ns-msg.bot').last()).toContainText("Your download of clarification-request.txt has started");
});

test("a chat reply that claims a download no export started gets a notice; real exports and Cancel get none", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await expect(page.locator("#agent-panel")).toBeVisible();

  /** @type {string[]} */
  const downloadedFileNames = [];
  page.on("download", (download) => downloadedFileNames.push(download.suggestedFilename()));
  const dialog = page.locator("#action-confirm");
  const notice = page.locator("#ns-msgs .chat-download-notice");
  const lastReply = page.locator('[data-ns-slot="chat"] .ns-msg.bot').last();
  const sendChat = async (/** @type {string} */ text) => {
    await page.locator("#ns-input").fill(text);
    await page.locator("#ns-send").click();
  };
  /** The scripted model repeats its previous reply with no tool call, as the real model did. */
  const sendCopiedReplyTurn = async () => {
    await sendChat("Repeat your last reply");
    await waitForAgentIdle(page);
  };

  // A real export: the reply says the download started, and it did.
  await sendChat("export the files");
  const recordDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Approve & download" }).click();
  await recordDownload;
  await waitForAgentIdle(page);
  await expect(lastReply).toContainText("has started; you'll find it in your Downloads folder");
  await expect(notice).toHaveCount(0);

  // The copied reply: same claim, no export_files call, no dialog, no download.
  await sendCopiedReplyTurn();
  await expect(lastReply).toContainText(`Your download of ${downloadedFileNames[0]} has started`);
  await expect(dialog).toHaveCount(0);
  expect(downloadedFileNames).toHaveLength(1);
  await expect(notice).toHaveText("No file was downloaded. Use the download buttons on the Evidence report & clarification screen.");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(page.locator("#ns-msgs > :last-child")).toHaveClass(/chat-download-notice/);
  await expect(page.locator("#ns-msgs .ns-msg.bot + .chat-download-notice")).toHaveCount(1);

  // Repeated: still one notice, under the newest reply.
  await sendCopiedReplyTurn();
  await expect(notice).toHaveCount(1);
  await expect(page.locator("#ns-msgs > :last-child")).toHaveClass(/chat-download-notice/);

  // The next turn clears it; Cancel downloads nothing and gets no notice.
  await sendChat("export the files");
  await expect(dialog).toBeVisible();
  await expect(notice).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await waitForAgentIdle(page);
  await expect(lastReply).toHaveText("Export finished with status cancelled.");
  await expect(notice).toHaveCount(0);

  // A real export again, then the copied reply, then New chat removes the notice.
  await sendChat("export the files");
  const secondRecordDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Approve & download" }).click();
  await secondRecordDownload;
  await waitForAgentIdle(page);
  await expect(notice).toHaveCount(0);
  await sendCopiedReplyTurn();
  await expect(notice).toHaveCount(1);
  await page.locator("#ns-newchat").click();
  await expect(notice).toHaveCount(0);
  expect(downloadedFileNames).toHaveLength(2);
});

test("verify.html: matches (full and short code), does not match, and the bid-file diff", async ({ page, context }, testInfo) => {
  const { savedPath: recordPath } = await runCheckDraftAndDownloadRecord(page, testInfo);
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

test("verify.html: the PDF report chosen as the check record gets a plain message, not a JSON error", async ({ page }) => {
  await page.goto(`${TENDERLENS_ORIGIN}/verify.html`);
  await page.locator("#verify-fingerprint").fill("TL-1A2B-3C4D-5E6F");
  await page.locator("#verify-record-file").setInputFiles({ name: "TenderLens report.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n", "latin1") });
  await page.locator("#verify-submit").click();
  const formError = page.locator("#verify-form-error");
  await expect(formError).toHaveText("That file is the PDF report, not the check record. Choose the check-record-….json file that was downloaded with the report.");
  await expect(formError).not.toContainText("Unexpected token");
  await expect(page.locator("#verify-record-file")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#verify-result")).toBeEmpty();

  // Any other file that isn't JSON: a plain message without the parser's own text.
  await page.locator("#verify-record-file").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("these are notes, not JSON", "utf8") });
  await page.locator("#verify-submit").click();
  await expect(formError).toHaveText("That file isn't a check record (it isn't JSON). Choose the check-record-….json file that was downloaded with the report.");
});
