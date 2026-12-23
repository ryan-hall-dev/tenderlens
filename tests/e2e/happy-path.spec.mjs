// @ts-check
/* global window -- used inside page.evaluate callbacks, which run in the browser */
/**
 * The happy path a first-time visitor (or judge) follows:
 * - "Try a sample bid →" on the first page opens "Ready to check" with its heading focused and
 *   the gold "Check prices" as the one primary button, on a laptop and on a phone;
 * - on results the chat sits in the results aside, and the header's "Ask the agent" focuses it;
 * - results and the report each have one primary next step ("Draft clarification request",
 *   then "Save report (PDF)" once a draft exists);
 * - while a check is on screen, the header's "Verify a report" and "How it works" and the
 *   report's verify links open a new tab, so the check is never lost; otherwise normal links;
 * - "Verify this report" opens verify.html with the fingerprint filled in; verify.html
 *   ignores a fingerprint parameter in any other form;
 * - a non-zero amount above the range under half a percent of the bid total reads "<1% of
 *   the bid total", never "0%", on results, the report and in the chat's facts.
 */

import { readFileSync } from "node:fs";
import { expect, TENDERLENS_ORIGIN, test } from "./support/fixtures.mjs";
import { draftClarificationRequest, loadBid, loadSampleFromFirstVisit, openTenderLens, readState, runPriceCheck } from "./support/tenderlens.mjs";

/** @typedef {import("playwright/test").Locator} Locator */

const HALO_NAME = "Halo Hygiene Distributors";
const MATCH_EXCLUSION_REASON = "Leaves only line 5 above the range (e2e)";

/**
 * Buttons styled primary that a visitor can see inside the locator.
 * @param {Locator} scope
 */
function visiblePrimaryButtons(scope) {
  return scope.locator(".button--primary:visible");
}

// "Try a sample bid" is on the first screen on a laptop and on a phone.
for (const { deviceName, viewport } of [
  { deviceName: "laptop 1366x700", viewport: { width: 1366, height: 700 } },
  { deviceName: "phone 390x844", viewport: { width: 390, height: 844 } },
]) {
  test(`${deviceName}: the sample bid opens Ready to check with one primary button, Check prices`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openTenderLens(page);
    await expect(page.locator("#first-visit-sample-button")).toBeInViewport({ ratio: 1 });
    await loadSampleFromFirstVisit(page);
    const readyHeading = page.locator("#ready-heading");
    await expect(readyHeading).toBeFocused();
    await expect(readyHeading).toHaveText("Ready to check");
    // Focused for screen readers, but a heading isn't a control: no focus ring.
    await expect(readyHeading).toHaveCSS("outline-style", "none");
    await expect(page.locator("#ready-summary")).toContainText("Goldline Projects (fictional)");
    // The sample needs no signed-schedule tick, so it is ready at once.
    await expect(page.locator("#ready-signed-schedule")).toBeHidden();
    const startButton = page.locator("#check-start-button");
    await expect(startButton).toBeEnabled();
    await expect(startButton).toHaveText("Check prices");
    await expect(visiblePrimaryButtons(page.locator("#main-content"))).toHaveCount(1);
    await expect(startButton).toHaveClass(/\bbutton--primary\b/);
  });
}

test("one primary next step on results and on the report; leaving links open a new tab only while a check is on screen", async ({ page, context }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await openTenderLens(page);
  const headerVerifyLink = page.locator('.app-header__nav a[href="verify.html"]');
  const headerHowItWorksLink = page.locator('.app-header__nav a[href="how-it-works.html"]');
  for (const link of [headerVerifyLink, headerHowItWorksLink]) {
    await expect(link).not.toHaveAttribute("target", /.*/);
    await expect(link.locator(".new-tab-note")).toHaveCount(0);
  }

  await loadBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");

  // Results: the band's "Draft clarification request" is the only primary button.
  const resultsView = page.locator("#view-results");
  const bandDraftButton = resultsView.locator(".results-band .button--primary");
  await expect(bandDraftButton).toHaveText("Draft clarification request");
  await expect(visiblePrimaryButtons(page.locator("#main-content"))).toHaveCount(1);
  // The chat sits in the results aside as a named region, not a nested complementary landmark.
  await expect(page.locator("#view-results .results-aside #agent-panel")).toHaveAttribute("role", "region");
  await expect(page.getByRole("region", { name: "Ask about this bid" })).toBeVisible();
  // There the header's "Ask the agent" moves focus to the chat box; the panel has no Close.
  const askAgentButton = page.locator("#ask-agent-button");
  await expect(askAgentButton).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#agent-panel-close-button")).toBeHidden();
  await askAgentButton.click();
  await expect(page.locator("#ns-input")).toBeFocused();
  await expect(page.locator("#view-results .results-aside #agent-panel")).toBeVisible();
  await expect(resultsView.getByRole("button", { name: "Evidence report", exact: true })).toHaveClass(/\bbutton--secondary\b/);

  // A check is on screen: the header's leaving links open a new tab, and say so.
  await expect(headerVerifyLink).toHaveAttribute("target", "_blank");
  await expect(headerVerifyLink).toHaveAttribute("rel", "noopener");
  await expect(page.getByRole("link", { name: "Verify a report (opens in a new tab)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "How it works (opens in a new tab)" })).toHaveAttribute("target", "_blank");
  const [howItWorksPage] = await Promise.all([context.waitForEvent("page"), headerHowItWorksLink.click()]);
  await howItWorksPage.waitForLoadState();
  expect(new URL(howItWorksPage.url()).pathname).toBe("/how-it-works.html");
  await howItWorksPage.close();
  await expect(resultsView).toBeVisible();
  expect((await readState(page)).results).not.toBeNull();

  // Report before a draft: "Draft clarification request" is primary, the downloads secondary.
  await resultsView.getByRole("button", { name: "Evidence report", exact: true }).click();
  const reportView = page.locator("#view-report");
  await expect(reportView).toBeVisible();
  await expect(reportView.getByRole("button", { name: "Draft clarification request" })).toHaveClass(/\bbutton--primary\b/);
  await expect(page.getByRole("button", { name: "Save report (PDF)" })).toHaveClass(/\bbutton--secondary\b/);
  await expect(visiblePrimaryButtons(reportView)).toHaveCount(1);
  const integrityVerifyLink = reportView.locator(".integrity-table a");
  await expect(integrityVerifyLink).toHaveAttribute("target", "_blank");
  await expect(integrityVerifyLink).toHaveAttribute("rel", "noopener");
  await expect(integrityVerifyLink.locator(".new-tab-note")).toHaveText(" (opens in a new tab)");

  // After the draft: "Save report (PDF)" is the one primary; the two downloads stay secondary.
  await draftClarificationRequest(page);
  await expect(reportView.getByRole("button", { name: "Draft clarification request" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Save report (PDF)" })).toHaveClass(/\bbutton--primary\b/);
  for (const buttonName of ["Download clarification request", "Download check record"]) {
    await expect(page.getByRole("button", { name: buttonName })).toHaveClass(/\bbutton--secondary\b/);
  }
  await expect(visiblePrimaryButtons(reportView)).toHaveCount(1);
  await expect(headerVerifyLink).toHaveAttribute("target", "_blank");

  // Back on results with a draft, the band's primary opens it.
  await page.getByRole("button", { name: "← Back to results" }).click();
  await expect(bandDraftButton).toHaveText("View clarification request");

  // A new check: back to the first page, no check on screen any more, so normal links again.
  await resultsView.getByRole("button", { name: "Check another bid" }).click();
  await expect(page.locator("#view-first-visit")).toBeVisible();
  for (const link of [headerVerifyLink, headerHowItWorksLink]) {
    await expect(link).not.toHaveAttribute("target", /.*/);
    await expect(link).not.toHaveAttribute("rel", /.*/);
    await expect(link.locator(".new-tab-note")).toHaveCount(0);
  }
});

test("the results band's Draft clarification request drafts and opens the report", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await page.locator("#view-results .results-band").getByRole("button", { name: "Draft clarification request" }).click();
  await expect(page.locator("#view-report")).toBeVisible();
  await page.waitForFunction(() => /** @type {any} */ (window).__tenderLens.store.getState().reportDraft !== null, null, { timeout: 120_000 });
  await expect(page.locator("#run-status-announcer")).toHaveText("The draft clarification request is ready for your review.");
  await expect(page.getByRole("button", { name: "Save report (PDF)" })).toHaveClass(/\bbutton--primary\b/);
});

test("Verify this report opens verify.html in a new tab with the fingerprint filled in; the record still has to be chosen", async ({ page, context }, testInfo) => {
  await openTenderLens(page);
  await loadBid(page, "bid-b");
  expect((await runPriceCheck(page)).outcome).toBe("done");
  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  await draftClarificationRequest(page);
  const { fingerprint } = await readState(page);

  const recordDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download check record" }).click();
  const recordPath = testInfo.outputPath("check-record.json");
  await (await recordDownload).saveAs(recordPath);

  const verifyLink = page.getByRole("link", { name: "Verify this report (opens in a new tab)" });
  await expect(verifyLink).toHaveAttribute("href", `verify.html?fingerprint=${fingerprint.fullHash}`);
  await expect(verifyLink).toHaveAttribute("target", "_blank");
  const [verifyPage] = await Promise.all([context.waitForEvent("page"), verifyLink.click()]);
  await verifyPage.waitForLoadState();
  await expect(verifyPage.locator("#verify-fingerprint")).toHaveValue(fingerprint.fullHash);
  await expect(verifyPage.locator("#verify-record-file")).toHaveValue("");
  await verifyPage.locator("#verify-submit").click();
  await expect(verifyPage.locator("#verify-form-error")).toHaveText("Choose the check record (.json) that was exported with the report.");
  await verifyPage.locator("#verify-record-file").setInputFiles(recordPath);
  await verifyPage.locator("#verify-submit").click();
  await expect(verifyPage.locator("#verify-outcome-heading")).toHaveText("Matches the fingerprint you entered");
  // The report page is untouched.
  await expect(page.locator("#view-report")).toBeVisible();
  expect(JSON.parse(readFileSync(recordPath, "utf8")).recordVersion).toBe("TENDERLENS-RECORD/1");
});

test("verify.html: a fingerprint parameter is filled in only as a short code or full hash", async ({ page }) => {
  const fingerprintField = page.locator("#verify-fingerprint");
  await page.goto(`${TENDERLENS_ORIGIN}/verify.html?fingerprint=tl-1a2b-3c4d-5e6f`);
  await expect(fingerprintField).toHaveValue("TL-1A2B-3C4D-5E6F");
  for (const badParameter of ["%3Cimg%20src%3Dx%3E", "TL-1A2B-3C4D", "javascript:alert(1)", "1a2b3c4d5e6f"]) {
    await page.goto(`${TENDERLENS_ORIGIN}/verify.html?fingerprint=${badParameter}`);
    await expect(page.locator("#verify-form")).toBeVisible();
    await expect(fingerprintField, badParameter).toHaveValue("");
  }
  await expect(page.locator("#verify-fingerprint-help")).toHaveText(
    "The short code (TL-…) or the full SHA-256 (Annex B) printed on the report, not the one in the check record's file name.",
  );
});

// Regression: Bid A without Halo Hygiene, with one match excluded on each other line above the
// range, leaves only line 5 above (R81.00 of R272,977.50 = 0.03%), whose whole percent of the
// bid total rounds to 0 and read as "0% of the bid total".
test("a small amount above the range reads '<1% of the bid total', never 0%, on results, the report and in the chat facts", async ({ page }) => {
  await openTenderLens(page);
  await loadBid(page, "bid-a");
  const { outcome } = await runPriceCheck(page, { chooseFor: (supplierName) => (supplierName === HALO_NAME ? "decline" : "allow") });
  expect(outcome).toBe("done");

  const evidencePanel = page.locator("#evidence-panel");
  const exclusions = [
    [1, "Bulkline Wholesale"],
    [2, "Bulkline Wholesale"],
    [3, "Bulkline Wholesale"],
    [9, "Bulkline Wholesale"],
    [13, "Bulkline Wholesale"],
    [14, "Umzimvelo Hardware"],
  ];
  for (const [exclusionIndex, [line, supplierName]] of exclusions.entries()) {
    await page.locator(`#view-results button[data-line="${line}"]`).click();
    await expect(evidencePanel.locator("h2")).toContainText(`Evidence · Line ${line}`);
    await evidencePanel.getByRole("button", { name: "Exclude a match" }).click();
    await evidencePanel.getByLabel(new RegExp(`^${supplierName}`)).check();
    await evidencePanel.locator("textarea").fill(MATCH_EXCLUSION_REASON);
    await evidencePanel.getByRole("button", { name: "Exclude this match" }).click();
    await page.waitForFunction(
      (expectedCount) => {
        const state = /** @type {any} */ (window).__tenderLens.store.getState();
        return state.excludedMatches.length === expectedCount && !state.resultsAreStale && state.fingerprint !== null;
      },
      exclusionIndex + 1,
    );
  }

  const { results } = await readState(page);
  expect(results.lines.filter((/** @type {any} */ line) => line.amountAboveCents > 0).map((/** @type {any} */ line) => line.line)).toEqual([5]);
  expect([results.totals.amountAboveCents, results.totals.bidTotalCents, results.totals.amountAbovePercentOfBidTotal]).toEqual([8100, 27297750, 0]);

  const resultsBand = page.locator("#view-results .results-band");
  await expect(resultsBand.locator(".results-band__amount-above")).toHaveText("R81.00");
  await expect(resultsBand.locator(".results-band__percent-of-bid")).toHaveText("<1%");
  await expect(resultsBand.locator(".results-band__subline")).toHaveText("R81.00 above the fair range, <1% of the R272,977.50 bid");

  // The page's own site-actions module instance (site.js and the runtime share it by URL).
  const chatFacts = await page.evaluate(async (siteActionsUrl) => {
    const siteActions = await import(siteActionsUrl);
    return siteActions.readResultsForChatContext();
  }, `${TENDERLENS_ORIGIN}/site-actions.js`);
  expect(chatFacts.summary.total_above_fair_range_as_percent_of_bid_total).toBe("<1%");

  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  const reportSummary = page.locator("#view-report .report-document");
  await expect(reportSummary).toContainText("above the top of the range (<1% of the bid total)");
  for (const view of [page.locator("#view-results"), page.locator("#view-report")]) {
    const viewText = String(await view.textContent());
    expect(viewText).not.toContain("0% of the bid total");
    expect(viewText).not.toMatch(/\b0% of the R/);
  }
});
