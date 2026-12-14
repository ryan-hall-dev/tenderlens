// @ts-check
/* global document, HTMLElement -- used inside evaluate and waitForFunction callbacks, which run in the browser */
// The demo's click path, chapter by chapter (docs/submission/video-script.md):
//   01 opening headlines → first page (your own bid file: the CSV or Excel drop zone)
//   02 chapter card → agent diagram
//   03 chapter card → sample bid → Ready to check → permission cards → (cut) results
//   04 chapter card → line 1 evidence → draft (cut) → report → download the check record
//   05 chapter card → Verify (new tab) → conformance (cut) → 9 of 9
//   recap.
// The opening, chapter cards, diagram and recap are local pages (docs/submission/video-opening,
// docs/submission/video-chapters) filmed in a second tab. Selectors and texts follow tests/e2e
// (support/tenderlens.mjs, happy-path, upload-and-ready, report-and-export) and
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
/** @typedef {import("./beat-script.mjs").Beat} Beat */

const SUBMISSION_DIRECTORY = path.join(REPOSITORY_ROOT, "docs", "submission");
const OPENING_PAGE_URL = pathToFileURL(path.join(SUBMISSION_DIRECTORY, "video-opening", "index.html")).href;
const CHAPTERS_PAGE_URL = pathToFileURL(path.join(SUBMISSION_DIRECTORY, "video-chapters", "index.html")).href;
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
  const appPage = await context.newPage();
  const chaptersPage = await context.newPage();
  const backToTheApp = () => stage.cutWhile(() => stage.film(appPage));

  // 01 The problem
  await playOpening(stage, appPage);
  await stage.cutWhile(async () => {
    await openTenderLens(appPage, siteOrigin);
    await stage.film(appPage);
  });
  await playHome(stage);

  // 02 How it works
  await playChaptersScene(stage, chaptersPage, BEATS.chapterHowItWorks);
  await playChaptersScene(stage, chaptersPage, BEATS.agentDiagram);

  // 03 Check a bid
  await playChaptersScene(stage, chaptersPage, BEATS.chapterCheckABid);
  await backToTheApp();
  await playSampleBid(stage);
  await playPermissionCards(stage);
  await playSupplierAgents(stage);
  const resultsFigures = await playResults(stage);

  // 04 Evidence and report
  await playChaptersScene(stage, chaptersPage, BEATS.chapterEvidence);
  await backToTheApp();
  const lineOneEvidence = await playEvidence(stage);
  await playReport(stage, checkRecordPath);

  // 05 Verify
  await playChaptersScene(stage, chaptersPage, BEATS.chapterVerify);
  await backToTheApp();
  const verifyOutcome = await playVerify(stage, context, checkRecordPath);
  const conformanceSummary = await playConformance(stage, context, siteOrigin);

  await playChaptersScene(stage, chaptersPage, BEATS.recap);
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
 * Plays one scene of docs/submission/video-chapters (its id is the beat id): loads it during a
 * cut, starts it as the footage resumes, and holds it for the beat's line.
 * @param {Stage} stage
 * @param {Page} chaptersPage
 * @param {Beat} beat
 */
async function playChaptersScene(stage, chaptersPage, beat) {
  await stage.cutWhile(async () => {
    await chaptersPage.goto(`${CHAPTERS_PAGE_URL}?scene=${encodeURIComponent(beat.beatId)}`, { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
    await chaptersPage.evaluate(() => document.fonts.ready);
    await stage.film(chaptersPage, { showCursor: false });
    await pause(300);
    await chaptersPage.keyboard.press("Space");
  });
  await stage.playBeat(beat, async () => {});
}

/**
 * Loads the site and waits until the first page and the assistant (its chat input bar) are
 * ready, so "Check prices" runs straight away.
 * @param {Page} page
 * @param {string} siteOrigin
 */
async function openTenderLens(page, siteOrigin) {
  await page.goto(`${siteOrigin}/`, { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.locator(".ns-inputbar").waitFor({ state: "attached", timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.locator("#first-visit-sample-button").waitFor({ state: "visible", timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
  await page.evaluate(() => document.fonts.ready);
}

/**
 * The first page: the headline, then the bring-your-own-data drop zone (CSV or Excel, with
 * the template links) and the sample link.
 * @param {Stage} stage
 */
async function playHome(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.home, async () => {
    await pause(700);
    await director.zoomTo(await boxOf(page.locator(".first-visit-hero__intro"), "The first page headline"), { maxScale: 1.5, paddingPixels: 60, milliseconds: 900 });
    await pause(2_400);
    await director.zoomOut();
    const dropZoneBox = await boxOf(page.locator(".drop-zone"), "The bid file drop zone");
    const sampleBox = await boxOf(page.locator("#first-visit-sample-button"), "Try a sample bid");
    await director.zoomTo(unionOfRectangles([dropZoneBox, await boxOf(page.locator(".first-visit-hero__templates"), "The template links"), sampleBox]), { maxScale: 1.7, paddingPixels: 40 });
    await director.showRing(dropZoneBox, { dimOthers: true });
    await pause(2_400);
    await director.clearRings();
    await director.showRing(sampleBox, { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.home.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut();
  });
}

/**
 * "Try a sample bid" → Ready to check (the details read from the file) → "Check prices". The
 * sample needs no signed-schedule tick; only uploads do.
 * @param {Stage} stage
 */
async function playSampleBid(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.sampleBid, async () => {
    await director.clickWithCursor(page.locator("#first-visit-sample-button"), "Try a sample bid");
    await page.locator("#view-ready").waitFor({ state: "visible", timeout: 15_000 });
    const startButton = page.locator("#check-start-button");
    await page.locator("#check-start-button:enabled").waitFor({ timeout: 15_000 });
    await director.waitForScrollToSettle();
    await pause(300);
    await director.showRing(await boxOf(page.locator("#ready-summary"), "The details read from the bid file"), { dimOthers: true });
    await pause(2_400);
    await director.clearRings();
    await director.showRing(await boxOf(startButton, "Check prices"), { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.sampleBid.holdSeconds - 1.2);
    await director.clearRings();
    await director.clickWithCursor(startButton, "Check prices", { glideMilliseconds: 600 });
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
    await pause(400);
    const payload = card.locator(".permission-card__payload");
    const lineOneBox = await boxOfTextInside(payload, LINE_ONE_REQUEST_TEXT);
    const tilesBox = await boxOf(card.locator(".permission-card__tiles"), "The Sent / Not sent boxes");
    const labelBox = await boxOf(card.locator(".permission-card__label"), "Exactly what will be sent");
    await director.zoomTo(unionOfRectangles([labelBox, lineOneBox, tilesBox]), { maxScale: 2.2, paddingPixels: 30 });
    await director.showRing(lineOneBox, { dimOthers: true });
    await pause(2_600);
    await director.clearRings();
    await director.showRing(tilesBox, { dimOthers: true });
    await pause(2_400);
    await director.clearRings();
    await director.zoomOut();
    await director.clickWithCursor(card.locator('[data-consent-choice="allow"]'), "Allow on the first permission card", { glideMilliseconds: 600 });
    for (let cardNumber = 2; cardNumber <= MARKET_SUPPLIER_COUNT; cardNumber += 1) {
      previousHeading = await waitForNextPermissionCard(page, previousHeading);
      await pause(300);
      await director.clickWithCursor(card.locator('[data-consent-choice="allow"]'), `Allow on permission card ${cardNumber}`, { glideMilliseconds: 350 });
    }
  });
}

/**
 * "results" once the verdict band is on screen, "failed: …" with the progress screen's error,
 * or (if `progressCounts`) "progress" while the market supplier list is showing.
 * @param {Page} page
 * @param {{progressCounts: boolean}} options
 */
async function readPriceCheckOutcome(page, { progressCounts }) {
  const outcome = await page.waitForFunction(
    (progressIsAnOutcome) => {
      const resultsView = document.querySelector("#view-results");
      const verdict = document.querySelector("#view-results .results-band__title")?.textContent?.trim();
      if (resultsView instanceof HTMLElement && !resultsView.hidden && verdict) return "results";
      const failure = document.querySelector("#view-progress .progress-failure");
      if (failure instanceof HTMLElement && failure.offsetParent !== null && failure.textContent?.trim()) return `failed: ${failure.textContent.trim()}`;
      const progressList = document.querySelector("#view-progress .progress-list");
      if (progressIsAnOutcome && progressList instanceof HTMLElement && progressList.offsetParent !== null) return "progress";
      return false;
    },
    progressCounts,
    { timeout: PRICE_CHECK_TIMEOUT_MILLISECONDS, polling: 250 },
  );
  return String(await outcome.jsonValue());
}

/**
 * Resolves when the results are on screen; fails with the page's error if the run failed.
 * @param {Page} page
 */
async function waitForPriceCheckResults(page) {
  const outcome = await readPriceCheckOutcome(page, { progressCounts: false });
  if (outcome !== "results") throw new Error(`The price check did not finish: ${outcome}`);
}

/** @param {Stage} stage */
async function playSupplierAgents(stage) {
  const { page, director } = stage;
  await stage.playBeat(BEATS.supplierAgents, async () => {
    const outcome = await readPriceCheckOutcome(page, { progressCounts: true });
    if (outcome.startsWith("failed")) throw new Error(`The price check did not finish: ${outcome}`);
    // A fast run (the local scripted router) may already be on the results.
    if (outcome === "progress") {
      await director.zoomTo(await boxOf(page.locator("#view-progress .progress-list"), "The market supplier progress list"), { maxScale: 1.6, paddingPixels: 60 });
      await stage.holdUntilBeatHasRun(BEATS.supplierAgents.holdSeconds - WAIT_CAPTION_SECONDS);
      await director.zoomOut({ milliseconds: 500 });
    }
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
    const results = page.locator("#view-results");
    await director.scrollToSmoothly(0);
    await pause(400);
    const chipsBox = await boxOf(results.locator(".filter-chips"), "The rating filter chips");
    const sublineBox = await boxOf(results.locator(".results-band__subline"), "The amount above the fair range");
    const titleBox = await boxOf(results.locator(".results-band__title"), "The verdict headline");
    await director.zoomTo(unionOfRectangles([titleBox, sublineBox, chipsBox]), { maxScale: 1.7, paddingPixels: 30 });
    await director.showRing(chipsBox, { dimOthers: true });
    await pause(3_600);
    await director.clearRings();
    await director.showRing(sublineBox, { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.results.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut();
  });
  if (!resultsFigures) throw new Error("The results figures were not read.");
  return resultsFigures;
}

/**
 * A figure row of the evidence panel (its term and value), e.g. "Top of fair range".
 * @param {import("playwright").Locator} panel
 * @param {RegExp} termPattern
 * @param {string} description
 */
async function boxOfEvidenceFigure(panel, termPattern, description) {
  const term = panel.locator(".evidence-figures dt").filter({ hasText: termPattern });
  return unionOfRectangles([await boxOf(term, description), await boxOf(term.locator("xpath=following-sibling::dd[1]"), description)]);
}

/** @param {Stage} stage */
async function playEvidence(stage) {
  const { page, director } = stage;
  /** @type {Awaited<ReturnType<typeof readLineOneEvidence>> | null} */
  let lineOneEvidence = null;
  await stage.playBeat(BEATS.evidence, async () => {
    await director.clickWithCursor(page.locator('#view-results button[data-line="1"]'), "Line 1 in the results table");
    const panel = page.locator("#evidence-panel");
    await panel.locator("#evidence-heading").filter({ hasText: "Evidence · Line 1" }).waitFor({ timeout: 10_000 });
    lineOneEvidence = await readLineOneEvidence(page);
    if (!lineOneEvidence.amountAboveAcrossAllUnits) throw new Error(`Line 1's verdict has no amount across all units: ${lineOneEvidence.verdict}`);

    const marketPrices = panel.locator(".market-prices");
    await director.scrollIntoViewIfNeeded(panel, "start");
    const priceBoxes = await Promise.all((await panel.locator(".market-prices__figures").all()).map((figures) => boxOf(figures, "A match tag and delivered price")));
    if (priceBoxes.length === 0) throw new Error("Line 1's evidence shows no delivered prices.");
    await director.zoomTo(unionOfRectangles([await boxOf(panel.locator(".evidence__header"), "The evidence heading"), await boxOf(marketPrices, "The market prices")]), { maxScale: 1.9, paddingPixels: 24 });
    await director.showRing(unionOfRectangles(priceBoxes), { dimOthers: true });
    await pause(3_800);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });

    const verdict = panel.locator(".evidence__verdict");
    await director.scrollIntoViewIfNeeded(verdict);
    await director.zoomTo(unionOfRectangles([await boxOf(panel.locator(".evidence-figures"), "The evidence figures"), await boxOf(verdict, "The verdict")]), { maxScale: 1.9, paddingPixels: 24 });
    await director.showRing(await boxOfEvidenceFigure(panel, /^Top of fair range/, "The top of the fair range"), { dimOthers: true });
    await pause(2_400);
    await director.clearRings();
    await director.showRing(unionOfRectangles([await boxOfEvidenceFigure(panel, /^Bid$/, "The bid price"), await boxOf(verdict, "The verdict")]), { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.evidence.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut();
  });
  if (!lineOneEvidence) throw new Error("Line 1's evidence was not read.");
  return lineOneEvidence;
}

/**
 * The "ready" news goes to the polite announcer; the visible status bar shows only problems.
 * @param {Page} page
 */
async function waitForDraft(page) {
  try {
    await page.locator("#run-status-announcer").filter({ hasText: DRAFT_READY_MESSAGE }).waitFor({ state: "attached", timeout: DRAFT_TIMEOUT_MILLISECONDS });
  } catch (error) {
    const statusText = (await page.locator("#run-status-message").textContent().catch(() => null)) || "(no status)";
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
    await pause(500);
    await stage.cutWhile(() => waitForDraft(page));
    await pause(500);

    const letterLine = page.locator("#report-letter").getByText(LINE_ONE_DESCRIPTION).first();
    await letterLine.waitFor({ state: "visible", timeout: 10_000 });
    await director.scrollIntoViewIfNeeded(letterLine);
    const letterLineBox = await boxOf(letterLine, "Line 1 in the clarification request");
    await director.zoomTo(letterLineBox, { maxScale: 1.9, paddingPixels: 160 });
    await director.showRing(letterLineBox, { dimOthers: true });
    await pause(2_400);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });

    const approvalBox = page.locator(".approval-box");
    const downloadRecordButton = page.getByRole("button", { name: "Download check record" });
    await director.scrollIntoViewIfNeeded(approvalBox);
    await director.showRing(await boxOf(approvalBox, "The Approve before export box"), { dimOthers: true });
    await pause(1_400);
    await director.clearRings();
    const downloadStarted = page.waitForEvent("download", { timeout: 15_000 });
    await director.clickWithCursor(downloadRecordButton, "Download check record", { glideMilliseconds: 500 });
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
    await pause(200);
    const fileChooserPromise = verifyPage.waitForEvent("filechooser", { timeout: 10_000 });
    await director.clickWithCursor(verifyPage.locator("#verify-record-file"), "Choose the check record");
    await (await fileChooserPromise).setFiles(checkRecordPath);
    await pause(200);
    await director.clickWithCursor(verifyPage.locator("#verify-submit"), "Verify", { glideMilliseconds: 450 });
    const heading = verifyPage.locator("#verify-outcome-heading");
    await heading.filter({ hasText: "Matches the fingerprint you entered" }).waitFor({ timeout: 15_000 });
    outcomeHeading = (await heading.innerText()).trim();
    const outcome = verifyPage.locator(".verify-outcome");
    await director.scrollIntoViewIfNeeded(outcome, "start");
    await director.zoomTo(await boxOf(outcome, "The verify outcome"), { maxScale: 1.6, paddingPixels: 30 });
    await director.showRing(await boxOf(heading, "The verify outcome"), { dimOthers: true });
    await pause(1_200);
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
  const { result: page } = await stage.cutWhile(async () => {
    const openedPage = await context.newPage();
    await openedPage.goto(`${siteOrigin}/conformance.html`, { timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
    await openedPage.locator("#conformance-run-all:enabled").waitFor({ timeout: PAGE_LOAD_TIMEOUT_MILLISECONDS });
    await openedPage.evaluate(() => document.fonts.ready);
    await stage.film(openedPage);
    return openedPage;
  });
  await stage.playBeat(BEATS.conformance, async () => {
    const { director } = stage;
    await pause(300);
    await director.clickWithCursor(page.locator("#conformance-run-all"), "Run all checks");
    await pause(500);
    await stage.cutWhile(() => approveAndWaitForConformance(page));
    const summary = page.locator("#conformance-summary");
    summaryText = (await summary.innerText()).trim();
    await director.scrollIntoViewIfNeeded(summary);
    await pause(300);
    const summaryBox = await boxOf(summary, "The conformance summary");
    await director.zoomTo(summaryBox, { maxScale: 2, paddingPixels: 140 });
    await director.showRing(summaryBox, { dimOthers: true });
    await stage.holdUntilBeatHasRun(BEATS.conformance.holdSeconds - 0.9);
    await director.clearRings();
    await director.zoomOut({ milliseconds: 500 });
  });
  return summaryText;
}
