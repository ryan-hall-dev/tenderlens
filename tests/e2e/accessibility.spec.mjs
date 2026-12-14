// @ts-check
/* global window, document -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Accessibility: the main flow works with the keyboard alone (sample bid → Ready to check →
 * permission cards → results → draft → download each file), and axe finds no WCAG 2.1 A/AA
 * violation, of any impact, on any screen: first page, Ready to check (sample and an upload
 * missing its details), permission card, results at 1440 px and 390 px, report, AI model
 * settings, Verify a report and How it works.
 */

import AxeBuilder from "@axe-core/playwright";
import { expect, TENDERLENS_ORIGIN, test } from "./support/fixtures.mjs";
import { readFileSync } from "node:fs";
import { BID_B_CSV_PATH, draftClarificationRequest, loadBid, MARKET_SUPPLIER_NAMES, openTenderLens, uploadFromFirstVisit, waitForRunToSettle } from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Page} Page */

const MAXIMUM_TAB_PRESSES = 250;
const WCAG_21_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
/** Bid B's item table without its tender detail rows: "Ready to check" asks for the three details. */
const TABLE_ONLY_CSV_TEXT = readFileSync(BID_B_CSV_PATH, "utf8").split("\n").slice(6).join("\n");

/**
 * Presses Tab until the focused element is the one wanted, then returns. Fails if it never is.
 * @param {Page} page
 * @param {string} selector CSS selector of the element to reach
 * @param {string} [text] its exact text, when the selector alone is ambiguous
 */
async function tabTo(page, selector, text) {
  for (let presses = 0; presses < MAXIMUM_TAB_PRESSES; presses += 1) {
    const reached = await page.evaluate(
      ([wantedSelector, wantedText]) => {
        const focused = document.activeElement;
        return Boolean(focused?.matches(wantedSelector) && (wantedText === null || focused.textContent?.trim() === wantedText));
      },
      /** @type {[string, string | null]} */ ([selector, text ?? null]),
    );
    if (reached) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Keyboard: ${selector} was not reached with ${MAXIMUM_TAB_PRESSES} Tab presses.`);
}

/**
 * Every WCAG 2.1 A/AA violation axe finds on the page as it is now, whatever its impact.
 * @param {Page} page
 * @param {string} screenName
 */
async function expectNoWcagViolations(page, screenName) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA_TAGS).analyze();
  const found = violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target.join(" ")).slice(0, 5) }));
  expect(found, `WCAG 2.1 AA axe violations on ${screenName}`).toEqual([]);
}

test("keyboard only: sample bid, permission cards, results, draft and download", async ({ page }) => {
  await openTenderLens(page);
  await tabTo(page, "#first-visit-sample-button");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /** @type {any} */ (window).__tenderLens.store.getState().schedule?.fileName === "bid_B_goldline.csv");

  await tabTo(page, "#check-start-button:not([disabled])");
  await page.keyboard.press("Enter");
  for (const supplierName of MARKET_SUPPLIER_NAMES) {
    const card = page.locator("#consent-root .permission-card");
    await expect(card.locator("h2")).toContainText(supplierName);
    await expect(card.locator("h2")).toBeFocused();
    await tabTo(page, '#consent-root [data-consent-choice="allow"]');
    await page.keyboard.press("Enter");
  }
  expect(await waitForRunToSettle(page)).toBe("done");

  // The results band's one primary button drafts the request and opens the report.
  await tabTo(page, "#view-results .results-band .button--primary", "Draft clarification request");
  await page.keyboard.press("Enter");
  await expect(page.locator("#view-report")).toBeVisible();
  await page.waitForFunction(() => /** @type {any} */ (window).__tenderLens.store.getState().reportDraft !== null, null, { timeout: 120_000 });

  /** @type {string[]} */
  const downloadedFileNames = [];
  page.on("download", (download) => downloadedFileNames.push(download.suggestedFilename()));
  const approvalMessage = page.locator(".approval-box__message");
  await tabTo(page, "#report-download-request:not([disabled])");
  const requestDownload = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  await requestDownload;
  await expect(approvalMessage).toHaveText("Download started: clarification-request.txt. Check your Downloads folder.");
  await tabTo(page, "#report-download-record:not([disabled])");
  const recordDownload = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  await recordDownload;
  await expect(approvalMessage).toContainText("Download started: check-record-");
  expect(downloadedFileNames).toHaveLength(2);
  expect(downloadedFileNames[0]).toBe("clarification-request.txt");
  expect(downloadedFileNames[1]).toMatch(/^check-record-\d{4}-\d{2}-\d{2}-TL-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}\.json$/);
});

test("axe WCAG 2.1 AA: first page, Ready to check, permission card, results (1440 and 390), report and AI model settings", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTenderLens(page);
  await expectNoWcagViolations(page, "first page");

  // An upload missing its details: the inline inputs and the signed-schedule tick box.
  await uploadFromFirstVisit(page, { name: "table_only.csv", mimeType: "text/csv", buffer: Buffer.from(TABLE_ONLY_CSV_TEXT, "utf8") });
  await expect(page.locator("#ready-bidderName")).toBeVisible();
  await page.locator("#ready-rules-toggle").click();
  await page.locator("#check-market-supplier-halo-hygiene").uncheck();
  await expectNoWcagViolations(page, "Ready to check (upload missing details, rules open, a supplier unticked)");

  // Nothing is kept between page loads, so a reload starts afresh with the sample.
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  await expectNoWcagViolations(page, "Ready to check (sample)");

  await page.locator("#check-start-button").click();
  await expect(page.locator("#consent-root .permission-card")).toBeVisible();
  await expectNoWcagViolations(page, "permission card");
  for (let cardIndex = 0; cardIndex < 4; cardIndex += 1) {
    await page.locator('#consent-root [data-consent-choice="allow"]').click();
    if (cardIndex < 3) await expect(page.locator("#consent-root .permission-card h2")).toContainText(MARKET_SUPPLIER_NAMES[cardIndex + 1]);
  }
  expect(await waitForRunToSettle(page)).toBe("done");
  await page.locator('#view-results button[data-line="1"]').click();
  await page.locator("#evidence-panel").getByRole("button", { name: "Exclude a match" }).click();
  await expectNoWcagViolations(page, "results at 1440 px with the evidence panel and the exclude form");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".line-table thead")).toBeHidden();
  await expectNoWcagViolations(page, "results at 390 px (line cards)");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  await draftClarificationRequest(page);
  await expectNoWcagViolations(page, "report with draft");

  await page.locator("#ai-model-button").click();
  await expect(page.locator("#view-settings")).toBeVisible();
  await expectNoWcagViolations(page, "AI model settings");
});

test("axe WCAG 2.1 AA: Verify a report (empty and with a result) and How it works", async ({ page }) => {
  await page.goto(`${TENDERLENS_ORIGIN}/verify.html`);
  await expectNoWcagViolations(page, "verify.html");
  await page.locator("#verify-fingerprint").fill("TL-1A2B-3C4D-5E6F");
  await page.locator("#verify-record-file").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("not JSON", "utf8") });
  await page.locator("#verify-submit").click();
  await expect(page.locator("#verify-form-error")).toBeVisible();
  await expectNoWcagViolations(page, "verify.html with a form error");
  await page.goto(`${TENDERLENS_ORIGIN}/how-it-works.html`);
  await expectNoWcagViolations(page, "how-it-works.html");
});
