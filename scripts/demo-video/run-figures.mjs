// @ts-check
// Reads the figures the narration quotes from the page as the run shows them, and compares
// them with the script, so a changed number is caught before the voiceover is recorded.

import { FIGURES_IN_THE_SCRIPT } from "./beat-script.mjs";

/** @typedef {import("playwright").Page} Page */
/** @typedef {{figure: string, inTheScript: string, onScreen: string, matches: boolean}} FigureComparison */

/** The results filter chips that count each rating (results.js FILTER_CHIPS). */
const RATING_FILTER_CHIPS = { "Significantly above": "significantly_above", "Above range": "above_range", "Within range": "within_range", "Not checked": "not_checked" };

/** @param {string | null | undefined} text */
function squashSpaces(text) {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** @param {string} randText e.g. "R1,180.00" */
function randToNumber(randText) {
  return Number(randText.replace(/[R,]/g, ""));
}

/**
 * The rating counts on the filter chips and the verdict band's amount, percent and bid total.
 * @param {Page} page
 */
export async function readResultsFigures(page) {
  const results = page.locator("#view-results");
  /** @type {Record<string, string>} */
  const ratingCounts = {};
  for (const [label, filter] of Object.entries(RATING_FILTER_CHIPS)) {
    ratingCounts[label] = squashSpaces(await results.locator(`.filter-chips [data-filter="${filter}"] .filter-chip__count`).textContent({ timeout: 5_000 }));
  }
  return {
    ratingCounts,
    amountAboveFairRange: squashSpaces(await results.locator(".results-band__amount-above").textContent({ timeout: 5_000 })),
    amountAbovePercentOfBidTotal: squashSpaces(await results.locator(".results-band__percent-of-bid").textContent({ timeout: 5_000 })),
    bidTotal: squashSpaces(await results.locator(".results-band__figure").first().textContent({ timeout: 5_000 })),
  };
}

/**
 * Line 1's evidence panel: each market supplier's match and delivered price, and the figures.
 * @param {Page} page
 */
export async function readLineOneEvidence(page) {
  const panel = page.locator("#evidence-panel");
  const supplierRows = await panel.locator(".market-prices__row").evaluateAll((rows) =>
    rows.map((row) => ({
      supplierName: row.querySelector(".market-prices__supplier")?.textContent ?? "",
      matchedProduct: row.querySelector(".market-prices__detail")?.textContent ?? "",
      matchTag: row.querySelector(".match-tag")?.textContent ?? "",
      deliveredInclVat: row.querySelector(".market-prices__price")?.textContent ?? "",
    })),
  );
  const figures = await panel.locator(".evidence-figures dt").evaluateAll((terms) =>
    terms.map((term) => ({ term: term.textContent ?? "", value: term.nextElementSibling?.textContent ?? "" })),
  );
  const figureValue = (/** @type {RegExp} */ termPattern) => squashSpaces(figures.find((figure) => termPattern.test(figure.term))?.value);
  const verdict = squashSpaces(await panel.locator(".evidence__verdict").textContent({ timeout: 5_000 }));
  const [bidPrice = "", percentAboveTop = ""] = figureValue(/^Bid/).split(" · ");
  const amountAboveMatch = verdict.match(/^(R[\d,]+\.\d{2}) over across (\d+) units$/);
  const cleanRows = supplierRows.map((row) => ({
    supplierName: squashSpaces(row.supplierName),
    matchedProduct: squashSpaces(row.matchedProduct),
    matchTag: squashSpaces(row.matchTag),
    deliveredInclVat: squashSpaces(row.deliveredInclVat),
  }));
  return {
    heading: squashSpaces(await panel.locator("#evidence-heading").textContent({ timeout: 5_000 })),
    supplierRows: cleanRows,
    deliveredPricesLowestFirst: cleanRows
      .map((row) => row.deliveredInclVat)
      .filter((price) => price.startsWith("R"))
      .sort((first, second) => randToNumber(first) - randToNumber(second)),
    lowestDelivered: figureValue(/^Lowest/),
    medianDelivered: figureValue(/^Median/),
    topOfFairRange: figureValue(/^Top of fair range/),
    topOfFairRangeLabel: squashSpaces(figures.find((figure) => /^Top of fair range/.test(figure.term))?.term),
    bidPrice,
    percentAboveTop,
    amountAboveAcrossAllUnits: amountAboveMatch?.[1] ?? "",
    unitsInAmountAbove: amountAboveMatch?.[2] ?? "",
    verdict,
  };
}

/**
 * @param {Awaited<ReturnType<typeof readResultsFigures>>} resultsFigures
 * @param {Awaited<ReturnType<typeof readLineOneEvidence>>} lineOneEvidence
 * @returns {FigureComparison[]}
 */
export function compareWithScript(resultsFigures, lineOneEvidence) {
  const script = FIGURES_IN_THE_SCRIPT;
  /** @type {[string, string, string][]} */
  const pairs = [
    ...Object.entries(script.ratingCounts).map(([label, count]) => /** @type {[string, string, string]} */ ([`Lines "${label}"`, count, resultsFigures.ratingCounts[label] ?? "(missing)"])),
    ["Total above the fair range", script.amountAboveFairRange, resultsFigures.amountAboveFairRange],
    ["Percent of the bid total", script.percentOfBidTotal, resultsFigures.amountAbovePercentOfBidTotal],
    ["Line 1 delivered prices (lowest first)", script.lineOneDeliveredPricesLowestFirst.join(", "), lineOneEvidence.deliveredPricesLowestFirst.join(", ")],
    ["Line 1 median", script.lineOneMedian, lineOneEvidence.medianDelivered],
    ["Line 1 top of the fair range", script.lineOneTopOfRange, lineOneEvidence.topOfFairRange],
    ["Line 1 bid price", script.lineOneBidPrice, lineOneEvidence.bidPrice],
    ["Line 1 percent above the top", script.lineOnePercentAboveTop, lineOneEvidence.percentAboveTop],
    ["Line 1 amount above, all units", script.lineOneAmountAboveAcrossAllUnits, lineOneEvidence.amountAboveAcrossAllUnits],
  ];
  return pairs.map(([figure, inTheScript, onScreen]) => ({ figure, inTheScript, onScreen, matches: inTheScript === onScreen }));
}
