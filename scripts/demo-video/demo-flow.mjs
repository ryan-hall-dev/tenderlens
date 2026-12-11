// @ts-check
/* global window, document, HTMLElement -- used inside evaluate and waitForFunction callbacks, which run in the browser */
// The demo's click path, beat by beat (docs/submission/video-script.md): opening cards → home
// → sample bid → permission cards → (cut) results → line 1 evidence → draft and report (cut)
// → download the check record → Verify (new tab) → conformance (cut) → 9 of 9.
// Selectors and texts follow tests/e2e (happy-path, report-and-export) and
// tests/conformance/conformance-page.spec.mjs. Every wait has a timeout; a missing element
// fails the beat by name.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPOSITORY_ROOT } from "../build-env.mjs";
import { BEATS } from "./beat-script.mjs";
import { boxOf, boxOfTextInside, pause, unionOfRectangles } from "./page-direction.mjs";
import { compareWithScript, readLineOneEvidence, readResultsFigures } from "./run-figures.mjs";

/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").BrowserContext} BrowserContext */
/** @typedef {import("./stage.mjs").Stage} Stage */

const OPENING_PAGE_URL = pathToFileURL(path.join(REPOSITORY_ROOT, "docs", "submission", "video-opening", "index.html")).href;
const PAGE_LOAD_TIMEOUT_MILLISECONDS = 60_000;
const PRICE_CHECK_TIMEOUT_MILLISECONDS = 90_000;
const DRAFT_TIMEOUT_MILLISECONDS = 60_000;
const CONFORMANCE_TIMEOUT_MILLISECONDS = 90_000;
const PERMISSION_CARD_TIMEOUT_MILLISECONDS = 30_000;
const MARKET_SUPPLIER_COUNT = 4;
const LINE_ONE_REQUEST_TEXT = "1|120|Bucket, plastic, 10 L, with handle";
const LINE_ONE_DESCRIPTION = "Bucket, plastic, 10 L";
const DRAFT_READY_MESSAGE = "The draft clarification request is ready for your review.";
const CONFORMANCE_PASSED_MESSAGE = "9 of 9 checks passed.";
/** How long the "About N seconds later" caption stays on the progress list before the cut. */
const WAIT_CAPTION_SECONDS = 1.6;
/** The footer disclaimer closes the video: held at least this long whatever the beat timing. */
const FOOTER_HOLD_MILLISECONDS = 3_000;

/**
 * "About 25 seconds later" from a measured wait, rounded to 5 seconds.
 * @param {number} waitedSeconds
 */
function describeWait(waitedSeconds) {
  return `About ${Math.max(5, Math.round(waitedSeconds / 5) * 5)} seconds later`;
}

/**
 * Records the whole demo. Returns the figures seen on screen.
 * @param {{stage: Stage, context: BrowserContext, siteOrigin: string, checkRecordPath: string}} options
 */
export async function recordDemo({ stage, context, siteOrigin, checkRecordPath }) {
  const page = await context.newPage();
  await playOpening(stage, page);

  await stage.cutWhile(() => openTenderLens(page, siteOrigin));
  await stage.film(page);
  await playHome(stage);
  await playSampleBid(stage);
  await playPermissionCards(stage);
  await playSupplierAgents(stage);
  const resultsFigures = await playResults(stage);
  const lineOneEvidence = await playEvidence(stage);
  await playReport(stage, checkRecordPath);
  const verifyOutcome = await playVerify(stage, context, checkRecordPath);
  const conformanceSummary = await playConformance(stage, context, siteOrigin);
  return { resultsFigures, lineOneEvidence, verifyOutcome, conformanceSummary, comparisonWithScript: compareWithScript(resultsFigures, lineOneEvidence) };
}

/**
 * @param {Stage} stage
 * @param {Page} page
 */
async function playOpening(stage, page) {
  await page.goto(OPENING_PAGE_URL, { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.evaluate(() => document.fonts.ready);
  await stage.film(page, { showCursor: false });
  await pause(400);
  await page.keyboard.press("Space");
  stage.timeline.keep();
  await stage.playBeat(BEATS.opening, async () => {});
}

/**
 * Loads the site and waits until the assistant has started (its chat input bar is mounted),
 * so "Start price check" runs straight away.
 * @param {Page} page
 * @param {string} siteOrigin
 */
async function openTenderLens(page, siteOrigin) {
  await page.goto(`${siteOrigin}/`, { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.locator(".ns-inputbar").waitFor({ state: "attached", timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.getByRole("button", { name: "Try it with a sample bid" }).waitFor({ state: "visible", timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.evaluate(() => document.fonts.ready);
}

/** @param {Stage} stage */
async function playHome(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.home, async () => {
    await pause(900);
    const headline = page.locator("h1").first();
    const firstTimeCard = page.getByRole("button", { name: "Try it with a sample bid" });
    const headlineArea = unionOfRectangles([await boxOf(headline, "The home page headline"), await boxOf(firstTimeCard, "Try it with a sample bid")]);
    await director.zoomTo(headlineArea, { maxScale: 1.45, paddingPixels: 60, milliseconds: 900 });
    await stage.holdUntilBeatHasRun(BEATS.home.holdSeconds - 1);
    await director.zoomOut();
  });
}

/** @param {Stage} stage */
async function playSampleBid(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.sampleBid, async () => {
    await director.clickWithCursor(page.getByRole("button", { name: "Try it with a sample bid" }), "Try it with a sample bid");
    const startButton = page.locator("#check-start-button");
    await startButton.waitFor({ state: "visible", timeout: 15_000 });
    await page.locator("#check-start-ready").filter({ hasText: "Ready: Bid B loaded" }).waitFor({ timeout: 15_000 });
    await director.waitForScrollToSettle();
    const readyArea = unionOfRectangles([await boxOf(startButton, "Start price check"), await boxOf(page.locator("#check-start-ready"), "The ready line")]);
    // The page scrolls the button to the bottom of the window, under the caption bar; zooming
    // in lifts it clear of the caption.
    await director.zoomTo(readyArea, { maxScale: 1.6, paddingPixels: 40 });
    await director.showRing(readyArea, { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.sampleBid.holdSeconds - 1.8);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });
    await director.clickWithCursor(startButton, "Start price check", { glideMilliseconds: 600 });
  });
}

/**
 * Waits for the next permission card (its heading differs from the previous one).
 * @param {Page} page
 * @param {string} previousHeading
 */
async function waitForNextPermissionCard(page, previousHeading) {
  await page.waitForFunction(
    (previous) => {
      const heading = document.querySelector("#consent-root .permission-card h2");
      return heading !== null && heading.textContent !== previous;
    },
    previousHeading,
    { timeout: PERMISSION_CARD_TIMEOUT_MILLISECONDS },
  );
  return (await page.locator("#consent-root .permission-card h2").textContent()) ?? "";
}

/** @param {Stage} stage */
async function playPermissionCards(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.permissionCards, async () => {
    let previousHeading = await waitForNextPermissionCard(page, "");
    const card = page.locator("#consent-root .permission-card");
    await pause(500);
    const payload = card.locator(".permission-card__payload");
    const lineOneBox = await boxOfTextInside(payload, LINE_ONE_REQUEST_TEXT);
    const tilesBox = await boxOf(card.locator(".permission-card__tiles"), "The Sent / Not sent boxes");
    const labelBox = await boxOf(card.locator(".permission-card__label"), "Exactly what will be sent");
    await director.zoomTo(unionOfRectangles([labelBox, lineOneBox, tilesBox]), { maxScale: 2.2, paddingPixels: 30 });
    await director.showRing(lineOneBox, { dimOthers: true });
    await pause(3_600);
    await director.clearRings();
    await director.showRing(tilesBox, { dimOthers: true });
    await pause(3_400);
    await director.clearRings();
    await director.zoomOut();
    await director.clickWithCursor(card.locator('[data-consent-choice="allow"]'), "Allow on the first permission card", { glideMilliseconds: 600 });
    for (let cardNumber = 2; cardNumber <= MARKET_SUPPLIER_COUNT; cardNumber += 1) {
      previousHeading = await waitForNextPermissionCard(page, previousHeading);
      await pause(350);
      await director.clickWithCursor(card.locator('[data-consent-choice="allow"]'), `Allow on permission card ${cardNumber}`, { glideMilliseconds: 350 });
    }
  });
}

/**
 * Resolves when the results are on screen; fails with the page's error if the run failed.
 * @param {Page} page
 */
async function waitForPriceCheckResults(page) {
  const outcome = await page.waitForFunction(
    () => {
      const resultsView = document.querySelector("#view-results");
      const amount = document.querySelector("#view-results .amount-card__value")?.textContent?.trim();
      if (resultsView instanceof HTMLElement && !resultsView.hidden && amount) return "done";
      const failure = document.querySelector("#view-progress .notice--error");
      if (failure instanceof HTMLElement && failure.offsetParent !== null && failure.textContent?.trim()) return `failed: ${failure.textContent.trim()}`;
      return false;
    },
    null,
    { timeout: PRICE_CHECK_TIMEOUT_MILLISECONDS, polling: 250 },
  );
  const outcomeText = String(await outcome.jsonValue());
  if (outcomeText !== "done") throw new Error(`The price check did not finish: ${outcomeText}`);
}

/** @param {Stage} stage */
async function playSupplierAgents(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.supplierAgents, async () => {
    const progressList = page.locator("#view-progress .progress-list");
    await progressList.waitFor({ state: "visible", timeout: 10_000 });
    await director.zoomTo(await boxOf(progressList, "The market supplier progress list"), { maxScale: 1.6, paddingPixels: 60 });
    await stage.holdUntilBeatHasRun(BEATS.supplierAgents.holdSeconds - WAIT_CAPTION_SECONDS);
    await director.zoomOut({ milliseconds: 500 });
    const waitCaption = stage.timeline.markCaption("About 25 seconds later");
    await stage.holdUntilBeatHasRun(BEATS.supplierAgents.holdSeconds);
    const { waitedSeconds } = await stage.cutWhile(() => waitForPriceCheckResults(page));
    waitCaption.captionText = describeWait(waitedSeconds + WAIT_CAPTION_SECONDS);
  });
}

/** @param {Stage} stage */
async function playResults(stage) {
  const { page, director } = stage;
  /** @type {Awaited<ReturnType<typeof readResultsFigures>> | null} */
  let resultsFigures = null;
  await stage.playBeat(BEATS.results, async () => {
    resultsFigures = await readResultsFigures(page);
    const summaryCards = page.locator("#view-results .summary-cards");
    const amountFigures = page.locator("#view-results .amount-card__figures");
    await director.scrollIntoViewIfNeeded(summaryCards, "start");
    await pause(500);
    const summaryBox = await boxOf(summaryCards, "The summary cards");
    const amountCardBox = await boxOf(page.locator("#view-results .amount-card"), "The amount above the fair range");
    await director.zoomTo(unionOfRectangles([summaryBox, amountCardBox]), { maxScale: 1.8, paddingPixels: 30 });
    await director.showRing(summaryBox, { dimOthers: true });
    await pause(3_800);
    await director.clearRings();
    await director.showRing(await boxOf(amountFigures, "The total above the fair range"), { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.results.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut();
  });
  if (!resultsFigures) throw new Error("The results figures were not read.");
  return resultsFigures;
}

/** @param {Stage} stage */
async function playEvidence(stage) {
  const { page, director } = stage;
  /** @type {Awaited<ReturnType<typeof readLineOneEvidence>> | null} */
  let lineOneEvidence = null;
  await stage.playBeat(BEATS.evidence, async () => {
    await director.clickWithCursor(page.locator('#view-results button[data-line="1"]'), "Line 1 in the results table");
    const panel = page.locator("#evidence-panel");
    await panel.locator("h2").filter({ hasText: "Evidence · Line 1" }).waitFor({ timeout: 10_000 });
    lineOneEvidence = await readLineOneEvidence(page);
    const evidence = lineOneEvidence;

    const evidenceTable = panel.locator(".evidence-table");
    await director.scrollIntoViewIfNeeded(evidenceTable);
    const deliveredCells = await panel.locator(".evidence-table tbody td.is-strong").all();
    if (deliveredCells.length === 0) throw new Error("Line 1's evidence table shows no delivered prices.");
    const deliveredColumnBox = unionOfRectangles(await Promise.all(deliveredCells.map((cell) => boxOf(cell, "A delivered price"))));
    await director.zoomTo(unionOfRectangles([await boxOf(panel.locator(".evidence__header"), "The evidence heading"), await boxOf(evidenceTable, "The evidence table")]), { maxScale: 1.9, paddingPixels: 24 });
    await director.showRing(deliveredColumnBox, { dimOthers: true });
    await pause(4_200);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });

    const tiles = panel.locator(".evidence-tiles");
    const verdict = panel.locator(".evidence__verdict");
    await director.scrollIntoViewIfNeeded(verdict);
    const tileBoxes = await Promise.all((await tiles.locator(".evidence-tile").all()).map((tile) => boxOf(tile, "An evidence tile")));
    if (tileBoxes.length !== 4) throw new Error(`Expected 4 evidence tiles for line 1, found ${tileBoxes.length}.`);
    await director.zoomTo(unionOfRectangles([await boxOf(tiles, "The evidence tiles"), await boxOf(verdict, "The verdict")]), { maxScale: 1.9, paddingPixels: 24 });
    await director.showRing(unionOfRectangles(tileBoxes.slice(1, 3)), { dimOthers: true });
    await pause(3_400);
    await director.clearRings();
    await director.showRing(tileBoxes[3], { dimOthers: true });
    await pause(2_000);
    await director.clearRings();
    if (!evidence.amountAboveAcrossAllUnits) throw new Error(`Line 1's verdict has no amount across all units: ${evidence.verdict}`);
    await director.showRing(await boxOfTextInside(verdict, `${evidence.amountAboveAcrossAllUnits} across ${evidence.unitsInAmountAbove} units`), { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.evidence.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut();
  });
  if (!lineOneEvidence) throw new Error("Line 1's evidence was not read.");
  return lineOneEvidence;
}

/**
 * @param {Page} page
 */
async function waitForDraft(page) {
  try {
    await page.locator("#run-status-message").filter({ hasText: DRAFT_READY_MESSAGE }).waitFor({ timeout: DRAFT_TIMEOUT_MILLISECONDS });
  } catch (error) {
    const statusText = (await page.locator("#run-status-message").textContent().catch(() => null)) ?? "(no status)";
    throw new Error(`The clarification request was not drafted within ${DRAFT_TIMEOUT_MILLISECONDS / 1000} s. Status: ${statusText.trim()}`, { cause: error });
  }
}

/**
 * @param {Stage} stage
 * @param {string} checkRecordPath
 */
async function playReport(stage, checkRecordPath) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.report, async () => {
    await director.scrollToSmoothly(0);
    await director.clickWithCursor(page.locator("#view-results .results-band").getByRole("button", { name: "Draft clarification request" }), "Draft clarification request");
    await page.locator("#view-report").waitFor({ state: "visible", timeout: 10_000 });
    await pause(1_200);
    await stage.cutWhile(() => waitForDraft(page));
    await pause(1_800);

    const letterLine = page.locator("#report-letter").getByText(LINE_ONE_DESCRIPTION).first();
    await letterLine.waitFor({ state: "visible", timeout: 10_000 });
    await director.scrollIntoViewIfNeeded(letterLine);
    const letterLineBox = await boxOf(letterLine, "Line 1 in the clarification request");
    await director.zoomTo(letterLineBox, { maxScale: 1.9, paddingPixels: 160 });
    await director.showRing(letterLineBox, { dimOthers: true });
    await pause(3_400);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });

    const approvalBox = page.locator(".approval-box");
    const downloadRecordButton = page.getByRole("button", { name: "Download check record" });
    await director.scrollIntoViewIfNeeded(approvalBox);
    await director.zoomTo(await boxOf(approvalBox, "The Approve before export box"), { maxScale: 1.7, paddingPixels: 30 });
    await director.showRing(await boxOf(downloadRecordButton, "Download check record"), { dimOthers: true });
    await pause(2_200);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });
    const downloadStarted = page.waitForEvent("download", { timeout: 15_000 });
    await director.clickWithCursor(downloadRecordButton, "Download check record");
    await (await downloadStarted).saveAs(checkRecordPath);
    await page.locator(".approval-box__message").filter({ hasText: "Download started" }).waitFor({ timeout: 10_000 });
  });
}

/**
 * @param {Stage} stage
 * @param {BrowserContext} context
 * @param {string} checkRecordPath
 */
async function playVerify(stage, context, checkRecordPath) {
  let outcomeHeading = "";
  await stage.playBeat(BEATS.verify, async () => {
    const reportPage = stage.page;
    const verifyLink = reportPage.getByRole("link", { name: "Verify this report (opens in a new tab)" });
    await stage.director.scrollIntoViewIfNeeded(verifyLink);
    const verifyPagePromise = context.waitForEvent("page", { timeout: 15_000 });
    await stage.director.clickWithCursor(verifyLink, "Verify this report");
    const { result: verifyPage } = await stage.cutWhile(async () => {
      const openedPage = await verifyPagePromise;
      await openedPage.waitForLoadState("load", { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
      await openedPage.waitForFunction(() => /** @type {HTMLInputElement | null} */ (document.querySelector("#verify-fingerprint"))?.value !== "", null, { timeout: 10_000 });
      await openedPage.evaluate(() => document.fonts.ready);
      await stage.film(openedPage);
      return openedPage;
    });
    const { director } = stage;
    await pause(700);
    const fileChooserPromise = verifyPage.waitForEvent("filechooser", { timeout: 10_000 });
    await director.clickWithCursor(verifyPage.locator("#verify-record-file"), "Choose the check record");
    await (await fileChooserPromise).setFiles(checkRecordPath);
    await pause(500);
    await director.clickWithCursor(verifyPage.locator("#verify-submit"), "Verify");
    const heading = verifyPage.locator("#verify-outcome-heading");
    await heading.filter({ hasText: "Matches the fingerprint you entered" }).waitFor({ timeout: 15_000 });
    outcomeHeading = (await heading.innerText()).trim();
    const outcome = verifyPage.locator(".verify-outcome");
    await director.scrollIntoViewIfNeeded(outcome, "start");
    await director.zoomTo(await boxOf(outcome, "The verify outcome"), { maxScale: 1.6, paddingPixels: 30 });
    await director.showRing(await boxOf(heading, "The verify outcome"), { dimOthers: true });
    await pause(2_400);
    await stage.holdUntilBeatHasRun(BEATS.verify.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut();
  });
  return outcomeHeading;
}

/**
 * @param {Page} conformancePage
 */
async function approveAndWaitForConformance(conformancePage) {
  const approvalArea = conformancePage.locator('[data-check-id="second-origin-after-approval"] .conformance-approval');
  await approvalArea.waitFor({ state: "visible", timeout: CONFORMANCE_TIMEOUT_MILLISECONDS });
  await approvalArea.locator('[data-approval-choice="allow"]').click({ timeout: 10_000 });
  try {
    await conformancePage.locator("#conformance-summary").filter({ hasText: CONFORMANCE_PASSED_MESSAGE }).waitFor({ timeout: CONFORMANCE_TIMEOUT_MILLISECONDS });
  } catch (error) {
    const summaryText = (await conformancePage.locator("#conformance-summary").textContent().catch(() => null)) ?? "(no summary)";
    throw new Error(`Conformance did not reach "${CONFORMANCE_PASSED_MESSAGE}". Summary: ${summaryText.trim()}`, { cause: error });
  }
}

/**
 * @param {Stage} stage
 * @param {BrowserContext} context
 * @param {string} siteOrigin
 */
async function playConformance(stage, context, siteOrigin) {
  let summaryText = "";
  const conformancePage = await stage.cutWhile(async () => {
    const openedPage = await context.newPage();
    await openedPage.goto(`${siteOrigin}/conformance.html`, { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
    await openedPage.locator("#conformance-run-all:enabled").waitFor({ timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
    await openedPage.evaluate(() => document.fonts.ready);
    await stage.film(openedPage);
    return openedPage;
  });
  const page = conformancePage.result;
  await stage.playBeat(BEATS.conformance, async () => {
    const { director } = stage;
    await pause(500);
    await director.clickWithCursor(page.locator("#conformance-run-all"), "Run all checks");
    await pause(600);
    await stage.cutWhile(() => approveAndWaitForConformance(page));
    const summary = page.locator("#conformance-summary");
    summaryText = (await summary.innerText()).trim();
    await director.scrollIntoViewIfNeeded(summary);
    await pause(400);
    await director.zoomTo(await boxOf(summary, "The conformance summary"), { maxScale: 2, paddingPixels: 140 });
    await director.showRing(await boxOf(summary, "The conformance summary"), { dimOthers: true });
    await pause(2_600);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });
    // The footer sits at the very bottom, where the caption bar is: hide the caption for it.
    stage.timeline.markCaption(null);
    // The page is several screens long: jump to the end (a smooth scroll that far looks frantic).
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await director.waitForScrollToSettle();
    const disclaimer = page.locator(".app-footer strong").filter({ hasText: "Decision support only; the committee decides." });
    const disclaimerBox = await boxOf(disclaimer, "The footer disclaimer");
    await director.zoomTo(disclaimerBox, { maxScale: 1.8, paddingPixels: 60 });
    await director.showRing(disclaimerBox, { dimOthers: true });
    // Always leave the closing line ("The committee decides.") time on screen, then end.
    await pause(FOOTER_HOLD_MILLISECONDS);
    await stage.holdUntilBeatHasRun(BEATS.conformance.holdSeconds + 0.8);
  });
  return summaryText;
}
