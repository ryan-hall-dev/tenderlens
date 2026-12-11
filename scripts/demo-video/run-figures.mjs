// @ts-check
// Reads the figures the narration quotes from the page as the run shows them, and compares
// them with the script, so a changed number is caught before the voiceover is recorded.

import { FIGURES_IN_THE_SCRIPT } from "./beat-script.mjs";

/** @typedef {import("playwright").Page} Page */
/** @typedef {{figure: string, inTheScript: string, onScreen: string, matches: boolean}} FigureComparison */

/** @param {string | null | undefined} text */
function squashSpaces(text) {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Summary cards, the amount above the fair range and the bid total on the results view.
 * @param {Page} page
 */
export async function readResultsFigures(page) {
  const summaryCards = await page.locator("#view-results .summary-card").evaluateAll((cards) =>
    cards.map((card) => ({ label: card.querySelector(".summary-card__label")?.textContent ?? "", count: card.querySelector(".summary-card__count")?.textContent ?? "" })),
  );
  if (summaryCards.length !== 4) throw new Error(`Expected 4 summary cards on the results, found ${summaryCards.length}.`);
  return {
    summaryCardCounts: Object.fromEntries(summaryCards.map((card) => [squashSpaces(card.label), squashSpaces(card.count)])),
    amountAboveFairRange: squashSpaces(await page.locator("#view-results .amount-card__value").textContent({ timeout: 5_000 })),
    amountAbovePercentOfBidTotal: squashSpaces(await page.locator("#view-results .amount-card__percent").textContent({ timeout: 5_000 })),
    bidTotal: squashSpaces(await page.locator("#view-results .results-band__figure").textContent({ timeout: 5_000 })),
  };
}

/**
 * Line 1's evidence panel: each market supplier's delivered price and the tiles.
 * @param {Page} page
 */
export async function readLineOneEvidence(page) {
  const panel = page.locator("#evidence-panel");
  const supplierRows = await panel.locator(".evidence-table tbody tr").evaluateAll((rows) =>
    rows.map((row) => ({
      supplierName: row.querySelector(".evidence-table__supplier .is-strong")?.textContent ?? "",
      matchedProduct: row.querySelector("td:nth-child(2) span")?.textContent ?? row.querySelector("td:nth-child(2)")?.textContent ?? "",
      deliveredInclVat: row.querySelector("td.is-strong")?.textContent ?? null,
    })),
  );
  const tiles = await panel.locator(".evidence-tile").evaluateAll((tileElements) =>
    tileElements.map((tile) => ({ label: tile.querySelector(".evidence-tile__label")?.textContent ?? "", value: tile.querySelector(".evidence-tile__value")?.textContent ?? "" })),
  );
  const verdict = squashSpaces(await panel.locator(".evidence__verdict").textContent({ timeout: 5_000 }));
  const tileValue = (/** @type {RegExp} */ labelPattern) => squashSpaces(tiles.find((tile) => labelPattern.test(tile.label))?.value);
  const bidTile = tileValue(/^Bid price/);
  const amountAboveMatch = verdict.match(/\((R[\d,]+\.\d{2}) across (\d+) units\)/);
  return {
    heading: squashSpaces(await panel.locator("h2").textContent({ timeout: 5_000 })),
    supplierRows: supplierRows.map((row) => ({ supplierName: squashSpaces(row.supplierName), matchedProduct: squashSpaces(row.matchedProduct), deliveredInclVat: row.deliveredInclVat === null ? null : squashSpaces(row.deliveredInclVat) })),
    deliveredPricesLowestFirst: supplierRows
      .map((row) => (row.deliveredInclVat === null ? null : squashSpaces(row.deliveredInclVat)))
      .filter((price) => price !== null && price !== "—")
      .sort((first, second) => Number(String(first).replace(/[R,]/g, "")) - Number(String(second).replace(/[R,]/g, ""))),
    lowestDelivered: tileValue(/^Lowest/),
    medianDelivered: tileValue(/^Median/),
    topOfFairRange: tileValue(/allowances/).replace(/ top$/, ""),
    allowancesTileLabel: squashSpaces(tiles.find((tile) => /allowances/.test(tile.label))?.label),
    bidPrice: bidTile.split(" · ")[0] ?? "",
    percentAboveTop: bidTile.split(" · ")[1] ?? "",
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
    ...Object.entries(script.summaryCardCounts).map(([label, count]) => /** @type {[string, string, string]} */ ([`Summary card "${label}"`, count, resultsFigures.summaryCardCounts[label] ?? "(missing)"])),
    ["Total above the fair range", script.amountAboveFairRange, resultsFigures.amountAboveFairRange],
    ["Percent of the bid total", script.percentOfBidTotal, resultsFigures.amountAbovePercentOfBidTotal.split(" ")[0] ?? ""],
    ["Line 1 delivered prices (lowest first)", script.lineOneDeliveredPricesLowestFirst.join(", "), lineOneEvidence.deliveredPricesLowestFirst.join(", ")],
    ["Line 1 median", script.lineOneMedian, lineOneEvidence.medianDelivered],
    ["Line 1 top of the fair range", script.lineOneTopOfRange, lineOneEvidence.topOfFairRange],
    ["Line 1 bid price", script.lineOneBidPrice, lineOneEvidence.bidPrice],
    ["Line 1 percent above the top", script.lineOnePercentAboveTop, lineOneEvidence.percentAboveTop],
    ["Line 1 amount above, all units", script.lineOneAmountAboveAcrossAllUnits, lineOneEvidence.amountAboveAcrossAllUnits],
  ];
  return pairs.map(([figure, inTheScript, onScreen]) => ({ figure, inTheScript, onScreen, matches: inTheScript === onScreen }));
}
