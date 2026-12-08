// @ts-check
/* global window, document -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Accessibility: the main flow works with the keyboard alone (sample bid → permission cards
 * → results → draft → download each file), and axe finds no serious or critical issue on
 * any screen.
 */

import AxeBuilder from "@axe-core/playwright";
import { expect, TENDERLENS_ORIGIN, test } from "./support/fixtures.mjs";
import { chooseSampleBid, draftClarificationRequest, MARKET_SUPPLIER_NAMES, openTenderLens, waitForRunToSettle } from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Page} Page */

const MAXIMUM_TAB_PRESSES = 250;
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);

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
 * @param {Page} page
 * @param {string} screenName
 */
async function expectNoSeriousAxeViolations(page, screenName) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const blocking = violations
    .filter((violation) => BLOCKING_IMPACTS.has(String(violation.impact)))
    .map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target.join(" ")).slice(0, 5) }));
  expect(blocking, `serious/critical axe violations on ${screenName}`).toEqual([]);
}

test("keyboard only: sample bid, permission cards, results, draft and download", async ({ page }) => {
  await openTenderLens(page);
  await tabTo(page, "#view-first-visit button.link-button--strong");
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

  await tabTo(page, "#view-results .results-band .button--primary");
  await page.keyboard.press("Enter");
  await expect(page.locator("#view-report")).toBeVisible();
  await tabTo(page, "#view-report button:not([disabled])", "Draft clarification request");
  await page.keyboard.press("Enter");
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

test("axe: no serious or critical issues on any screen", async ({ page }) => {
  await openTenderLens(page);
  await expectNoSeriousAxeViolations(page, "first visit");
  await chooseSampleBid(page, "bid-b");
  await expectNoSeriousAxeViolations(page, "check a bid");

  await page.locator("#check-start-button").click();
  await expect(page.locator("#consent-root .permission-card")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "permission card");
  for (let cardIndex = 0; cardIndex < 4; cardIndex += 1) {
    await page.locator('#consent-root [data-consent-choice="allow"]').click();
    if (cardIndex < 3) await expect(page.locator("#consent-root .permission-card h2")).toContainText(MARKET_SUPPLIER_NAMES[cardIndex + 1]);
  }
  expect(await waitForRunToSettle(page)).toBe("done");
  await page.locator('#view-results button[data-line="1"]').click();
  await expectNoSeriousAxeViolations(page, "results with evidence panel");

  await page.getByRole("button", { name: "Evidence report & clarification" }).click();
  await draftClarificationRequest(page);
  await expectNoSeriousAxeViolations(page, "report with draft");

  await page.locator("#ai-model-button").click();
  await expect(page.locator("#view-settings")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "AI model settings");

  for (const staticPage of ["verify.html", "how-it-works.html"]) {
    await page.goto(`${TENDERLENS_ORIGIN}/${staticPage}`);
    await expectNoSeriousAxeViolations(page, staticPage);
  }
});
