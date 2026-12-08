// @ts-check
/* global window, document -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Page helpers for the TenderLens e2e flows. They drive the page the way a visitor does
 * (buttons, permission cards) and read the store only through the local-only
 * `window.__tenderLens` hook (site.js) to compare exact values.
 */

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

/**
 * Loads a bundled sample bid from the first-visit screen (Bid B) or the bid choice (Bid A).
 * @param {Page} page
 * @param {'bid-a' | 'bid-b'} sampleId
 */
export async function chooseSampleBid(page, sampleId) {
  await page.getByRole("button", { name: "Try it with a sample bid" }).click();
  await expect(page.locator("#view-check")).toBeVisible();
  if (sampleId === "bid-a") await page.locator('label[for="check-bid-bid-a"]').click();
  const expectedFileName = sampleId === "bid-a" ? "bid_A_thandeka.csv" : "bid_B_goldline.csv";
  await page.waitForFunction((fileName) => /** @type {any} */ (window).__tenderLens.store.getState().schedule?.fileName === fileName, expectedFileName);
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
 * Runs Turn 2 from the report view and waits for the draft.
 * @param {Page} page
 */
export async function draftClarificationRequest(page) {
  await page.locator("#view-report").getByRole("button", { name: "Draft clarification request" }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__tenderLens.store.getState().reportDraft !== null, null, { timeout: RUN_TIMEOUT_MILLISECONDS });
  await expect(page.locator("#run-status-message")).toHaveText("The draft clarification request is ready for your review.");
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
