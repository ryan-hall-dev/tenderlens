// @ts-check
/* global window, document -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Page helpers for the TenderLens e2e flows. They drive the page the way a visitor does
 * (buttons, permission cards) and read the store only through the local-only
 * `window.__tenderLens` hook (site.js) to compare exact values.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, TENDERLENS_ORIGIN } from "./fixtures.mjs";

/** @typedef {import("playwright/test").Page} Page */
/** @typedef {'allow' | 'always' | 'decline'} ConsentChoice */
/** @typedef {{supplierName: string, origin: string, cardText: string, requestText: string}} AnsweredCard */

export const MARKET_SUPPLIER_NAMES = ["Bulkline Wholesale", "Umzimvelo Hardware", "Cartwheel Online", "Halo Hygiene Distributors"];
const RUN_TIMEOUT_MILLISECONDS = 120_000;

/** @param {Page} page */
export async function openTenderLens(page, path = "/") {
  await page.goto(`${TENDERLENS_ORIGIN}${path}`);
  await page.waitForFunction(() => Boolean(/** @type {any} */ (window).__tenderLens), null, { timeout: 60_000 });
}

const BID_FILE_PATHS = Object.freeze({
  "bid-a": fileURLToPath(new URL("../../../data/bids/bid_A_thandeka.csv", import.meta.url)),
  "bid-b": fileURLToPath(new URL("../../../data/bids/bid_B_goldline.csv", import.meta.url)),
});
export const BID_B_CSV_PATH = BID_FILE_PATHS["bid-b"];
export const BID_B_XLSX_PATH = fileURLToPath(new URL("../../unit/fixtures/xlsx/bid_B_goldline.xlsx", import.meta.url));

/**
 * Waits until the store holds the schedule read from `fileName`.
 * @param {Page} page
 * @param {string} fileName
 */
export async function waitForScheduleFile(page, fileName) {
  await page.waitForFunction((expectedFileName) => /** @type {any} */ (window).__tenderLens.store.getState().schedule?.fileName === expectedFileName, fileName);
}

/**
 * "Try a sample bid →" on the first page: loads Bid B and shows "Ready to check".
 * @param {Page} page
 */
export async function loadSampleFromFirstVisit(page) {
  await page.locator("#first-visit-sample-button").click();
  await expect(page.locator("#view-ready")).toBeVisible();
  await waitForScheduleFile(page, "bid_B_goldline.csv");
}

/**
 * Chooses a bid file in the first page's drop zone and waits for "Ready to check".
 * @param {Page} page
 * @param {string | {name: string, mimeType: string, buffer: Buffer}} file a path or an in-memory file
 */
export async function uploadFromFirstVisit(page, file) {
  await page.locator("#first-visit-schedule-file").setInputFiles(file);
  await expect(page.locator("#view-ready")).toBeVisible();
  await waitForScheduleFile(page, typeof file === "string" ? path.basename(file) : file.name);
}

/**
 * Loads a bid ready to check: Bid B through "Try a sample bid", Bid A by uploading its CSV
 * (with the signed-schedule tick an upload needs). "Check prices" is then enabled.
 * @param {Page} page
 * @param {'bid-a' | 'bid-b'} bidId
 */
export async function loadBid(page, bidId) {
  if (bidId === "bid-b") {
    await loadSampleFromFirstVisit(page);
  } else {
    await uploadFromFirstVisit(page, BID_FILE_PATHS[bidId]);
    await page.locator("#ready-signed-schedule").check();
  }
  await expect(page.locator("#check-start-button")).toBeEnabled();
}

/**
 * A serialisable copy of the TenderLens store state.
 * @param {Page} page
 * @returns {Promise<any>}
 */
export function readState(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(/** @type {any} */ (window).__tenderLens.store.getState())));
}

/**
 * Answers one permission card per included market supplier, in the order they appear.
 * @param {Page} page
 * @param {number} expectedCardCount
 * @param {(supplierName: string) => ConsentChoice} chooseFor
 * @returns {Promise<AnsweredCard[]>}
 */
export async function answerPermissionCards(page, expectedCardCount, chooseFor) {
  /** @type {AnsweredCard[]} */
  const answeredCards = [];
  let previousHeading = "";
  for (let cardIndex = 0; cardIndex < expectedCardCount; cardIndex += 1) {
    const card = page.locator("#consent-root .permission-card");
    await page.waitForFunction(
      (previous) => {
        const heading = document.querySelector("#consent-root .permission-card h2");
        return heading !== null && heading.textContent !== previous;
      },
      previousHeading,
      { timeout: 30_000 },
    );
    const heading = await card.locator("h2").innerText();
    const supplierName = MARKET_SUPPLIER_NAMES.find((name) => heading.includes(name));
    if (!supplierName) throw new Error(`Permission card names no known market supplier: ${heading}`);
    answeredCards.push({
      supplierName,
      origin: String(await card.getAttribute("data-supplier-origin")),
      cardText: await card.innerText(),
      requestText: await card.locator(".permission-card__payload").innerText(),
    });
    previousHeading = heading;
    await card.locator(`[data-consent-choice="${chooseFor(supplierName)}"]`).click();
  }
  return answeredCards;
}

/**
 * Waits until the current run is done (results set) or failed.
 * @param {Page} page
 * @returns {Promise<'done' | 'failed'>}
 */
export async function waitForRunToSettle(page) {
  const handle = await page.waitForFunction(
    () => {
      const state = /** @type {any} */ (window).__tenderLens.store.getState();
      if (state.run.status === "failed") return "failed";
      if (state.run.status === "done" && state.results !== null && state.fingerprint !== null && !state.resultsAreStale) return "done";
      return false;
    },
    null,
    { timeout: RUN_TIMEOUT_MILLISECONDS },
  );
  return /** @type {'done' | 'failed'} */ (await handle.jsonValue());
}

/**
 * Starts the price check and answers every permission card.
 * @param {Page} page
 * @param {{includedSupplierCount?: number, chooseFor?: (supplierName: string) => ConsentChoice}} [options]
 */
export async function runPriceCheck(page, { includedSupplierCount = 4, chooseFor = () => "allow" } = {}) {
  await page.locator("#check-start-button").click();
  const cards = await answerPermissionCards(page, includedSupplierCount, chooseFor);
  const outcome = await waitForRunToSettle(page);
  return { cards, outcome };
}

/** @param {Page} page */
export async function waitForAgentIdle(page) {
  await expect(page.locator(".ns-inputbar")).toHaveAttribute("data-turn-active", "false", { timeout: RUN_TIMEOUT_MILLISECONDS });
}

/**
 * Runs Turn 2 from the report view and waits for the draft. The "ready" news is progress, not
 * a problem, so it goes to the polite announcer and the visible status bar stays hidden.
 * @param {Page} page
 */
export async function draftClarificationRequest(page) {
  await page.locator("#view-report").getByRole("button", { name: "Draft clarification request" }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__tenderLens.store.getState().reportDraft !== null, null, { timeout: RUN_TIMEOUT_MILLISECONDS });
  await expect(page.locator("#run-status-announcer")).toHaveText("The draft clarification request is ready for your review.");
  await expect(page.locator("#run-status-message")).toBeHidden();
}

/**
 * Ratings, ranges and totals of a fair-range result in the expected-JSON shape.
 * @param {any} results
 */
export function goldenView(results) {
  return {
    lines: [...results.lines].sort((left, right) => left.line - right.line),
    totals: results.totals,
    supplierMatchCounts: results.supplierMatchCounts,
  };
}

/** Integer cents as the page writes rand, e.g. 3870 → "R38.70". */
export function formatRand(/** @type {number} */ cents) {
  const wholeRands = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `R${wholeRands}.${String(cents % 100).padStart(2, "0")}`;
}
