// @ts-check
// What the AI model reads stays within the runtime's 65,536-character action-data limit
// (runtime/actions.js cloneData) and the chat's 40,000-character results context, even for
// the largest schedule TenderLens accepts: 200 lines, 200-character descriptions, maximum
// prices and quantities, every line above the fair range.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MAXIMUM_DESCRIPTION_LENGTH, MAXIMUM_QUANTITY, MAXIMUM_SCHEDULE_LINE_COUNT, MAXIMUM_UNIT_PRICE_CENTS } from "../../sites/tenderlens/js/csv.js";
import { MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH, MAXIMUM_RECEIPT_SKU_LENGTH } from "../../sites/tenderlens/js/fair-range.js";
import {
  bindSiteActionsToPage,
  MAXIMUM_CHAT_CONTEXT_RESULTS_CHARACTERS,
  MAXIMUM_DETAILED_LINE_COUNT,
  MAXIMUM_RANKED_LINES_FOR_MODEL,
  readResultsForChatContext,
  registerActions,
} from "../../sites/tenderlens/site-actions.js";

const RUNTIME_ACTION_DATA_LIMIT = 65_536;
const GET_RESULTS_LIMIT = 60_000;
const SUPPLIER_IDS = ["bulkline", "umzimvelo-hardware", "cartwheel", "halo-hygiene"];
/** Quotes double in JSON, so this is the longest a 200-character description can encode to without control characters. */
const LONGEST_DESCRIPTION = '"'.repeat(MAXIMUM_DESCRIPTION_LENGTH);

/**
 * @param {number} lineNumber
 * @param {{ description: string, rating: "significantly_above" | "above_range" | "within_range" | "not_checked", productText?: string }} options
 */
function ratedLine(lineNumber, { description, rating, productText = "P".repeat(MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH) }) {
  const bidUnitCents = MAXIMUM_UNIT_PRICE_CENTS - lineNumber;
  const topCents = rating === "within_range" ? bidUnitCents + 1 : 1_000_000 + lineNumber;
  const comparables = SUPPLIER_IDS.map((supplierId) => ({
    supplierId,
    sku: "S".repeat(MAXIMUM_RECEIPT_SKU_LENGTH),
    productName: productText,
    match: /** @type {const} */ ("close"),
    unitPriceExclVatCents: 999_999_999,
    deliveryCents: 999_999_999,
    deliveryPerUnitCents: 99_999,
    deliveredInclVatCents: 999_999_999,
  }));
  if (rating === "not_checked") {
    return { line: lineNumber, description, unit: "U".repeat(200), qty: MAXIMUM_QUANTITY, bidUnitCents, comparables: [], bottomCents: null, topCents: null, rating, percentAbove: null, amountAboveCents: null };
  }
  const isAbove = rating !== "within_range";
  return {
    line: lineNumber,
    description,
    unit: "U".repeat(200),
    qty: MAXIMUM_QUANTITY,
    bidUnitCents,
    comparables,
    bottomCents: 999_999,
    topCents,
    rating,
    percentAbove: isAbove ? 99_999 : null,
    amountAboveCents: isAbove ? (bidUnitCents - topCents) * MAXIMUM_QUANTITY : 0,
  };
}

/** @param {ReturnType<typeof ratedLine>[]} lines */
function resultsFor(lines) {
  const ratingCounts = { significantly_above: 0, above_range: 0, within_range: 0, not_checked: 0 };
  for (const line of lines) ratingCounts[line.rating] += 1;
  return {
    lines,
    totals: {
      bidTotalCents: lines.reduce((sum, line) => sum + line.bidUnitCents * line.qty, 0),
      amountAboveCents: lines.reduce((sum, line) => sum + (line.amountAboveCents ?? 0), 0),
      amountAbovePercentOfBidTotal: 99,
      linesAboveRange: ratingCounts.significantly_above + ratingCounts.above_range,
      ratingCounts,
      closeMatchCount: 800,
    },
    supplierStatuses: SUPPLIER_IDS.map((supplierId) => ({ supplierId, origin: `https://${supplierId}.example`, status: "used", statusReason: null })),
  };
}

/**
 * Binds the site actions to a page whose store holds these results and returns the actions.
 * @param {ReturnType<typeof resultsFor>} results
 * @param {{ resultsAreStale?: boolean }} [options]
 */
function bindPageWithResults(results, { resultsAreStale = false } = {}) {
  const state = { tender: null, schedule: null, results, resultsAreStale, run: { id: "run-1", status: "done" } };
  bindSiteActionsToPage({ store: /** @type {any} */ ({ getState: () => state }), suppliersToAskThisTurn: () => [], requestTextForRun: () => null });
  /** @type {Map<string, (args: object) => any>} */
  const actions = new Map();
  registerActions({ register: (/** @type {any} */ definition) => actions.set(definition.name, definition.execute) });
  return /** @type {(args: object) => any} */ (actions.get("get_results"));
}

const worstCaseLines = () =>
  Array.from({ length: MAXIMUM_SCHEDULE_LINE_COUNT }, (_, index) =>
    ratedLine(index + 1, { description: LONGEST_DESCRIPTION, rating: index % 50 === 0 ? "not_checked" : index % 3 === 0 ? "within_range" : "significantly_above" }),
  );

describe("model-visible results size", () => {
  test("worst case without line numbers: get_results falls back to figures only, under 60,000 characters", () => {
    const getResults = bindPageWithResults(resultsFor(worstCaseLines()));
    const result = getResults({});
    const characters = JSON.stringify(result).length;
    assert.equal(result.ok, true);
    assert.ok(characters <= GET_RESULTS_LIMIT && characters < RUNTIME_ACTION_DATA_LIMIT, `${characters} characters`);
    assert.match(result.note, /lines show figures only/);
    assert.equal(result.lines.length, MAXIMUM_SCHEDULE_LINE_COUNT);
    assert.ok(!JSON.stringify(result).includes(LONGEST_DESCRIPTION.slice(0, 20)), "no bidder text in the fallback");
    assert.equal(result.summary.lines_above_fair_range_biggest_total_first.length, MAXIMUM_RANKED_LINES_FOR_MODEL);
    assert.equal(result.summary.ranked_list_shows_only_the_biggest, MAXIMUM_RANKED_LINES_FOR_MODEL);
    assert.equal(result.summary.number_of_lines_above_fair_range, result.lines.filter((/** @type {any} */ line) => line.rating === "significantly_above").length);
  });

  test("worst case: the chat context is the summary and statuses only, under 40,000 characters, with a pointer to get_results", () => {
    bindPageWithResults(resultsFor(worstCaseLines()));
    const context = /** @type {any} */ (readResultsForChatContext());
    const characters = JSON.stringify(context).length;
    assert.ok(characters <= MAXIMUM_CHAT_CONTEXT_RESULTS_CHARACTERS, `${characters} characters`);
    assert.match(context.note, /call website_get_results with line_numbers/);
    assert.equal(context.lines, undefined);
    assert.equal(context.summary.number_of_lines, MAXIMUM_SCHEDULE_LINE_COUNT);
    assert.equal(context.market_supplier_statuses.length, 4);
  });

  test("worst case with line numbers: the most lines allowed, with full evidence, stay under 60,000 characters", () => {
    const getResults = bindPageWithResults(resultsFor(worstCaseLines()));
    const lineNumbers = worstCaseLines().filter((line) => line.rating === "significantly_above").slice(0, MAXIMUM_DETAILED_LINE_COUNT).map((line) => line.line);
    const result = getResults({ line_numbers: lineNumbers });
    const characters = JSON.stringify(result).length;
    assert.equal(result.ok, true);
    assert.ok(characters <= GET_RESULTS_LIMIT, `${characters} characters`);
    assert.deepEqual(result.lines.map((/** @type {any} */ line) => line.line), lineNumbers);
    assert.equal(result.lines[0].comparables.length, 4);
    assert.equal(result.lines[0].description, LONGEST_DESCRIPTION);
  });

  test("details with text that encodes far longer (control characters) are refused with a reason, never over the limit", () => {
    const controlText = "\u0001".repeat(MAXIMUM_DESCRIPTION_LENGTH);
    const lines = Array.from({ length: MAXIMUM_DETAILED_LINE_COUNT }, (_, index) => ratedLine(index + 1, { description: controlText, rating: "above_range", productText: controlText }));
    const getResults = bindPageWithResults(resultsFor(lines));
    const result = getResults({ line_numbers: lines.map((line) => line.line) });
    assert.equal(result.ok, false);
    assert.match(result.reason, /Ask for fewer line_numbers/);
    assert.ok(JSON.stringify(getResults({})).length <= GET_RESULTS_LIMIT);
  });

  test("a short schedule keeps descriptions; within-range lines are figures only, above-range lines in full", () => {
    const lines = [ratedLine(1, { description: "Bucket", rating: "within_range" }), ratedLine(2, { description: "Mop", rating: "above_range" }), ratedLine(3, { description: "Gloves", rating: "not_checked" })];
    const result = bindPageWithResults(resultsFor(lines))({});
    assert.equal(result.note, undefined);
    assert.deepEqual(Object.keys(result.lines[0]), ["line", "rating", "bid_price_per_unit", "fair_range_bottom_per_unit", "fair_range_top_per_unit"]);
    assert.equal(result.lines[1].description, "Mop");
    assert.equal(result.lines[1].above_top_of_range_percent, "99999%");
    assert.equal(result.lines[2].description, "Gloves");
    assert.equal(result.lines[2].fair_range_top_per_unit, undefined);
    assert.equal(result.summary.lines_above_fair_range_biggest_total_first[0].description, "Mop");
    assert.equal(result.summary.ranked_list_shows_only_the_biggest, undefined);
  });

  test("an above-range line without a percentage never says 'null%'", () => {
    const line = { ...ratedLine(1, { description: "Bucket", rating: "above_range" }), percentAbove: null };
    const result = bindPageWithResults(resultsFor([line]))({});
    assert.ok(!JSON.stringify(result).includes("null%"));
    assert.equal(result.lines[0].above_top_of_range_percent, undefined);
  });

  test("a line above the range by under half a percent says '<1%' to the AI model, never '0%'", () => {
    const line = { ...ratedLine(1, { description: "Bucket", rating: "above_range" }), percentAbove: 0 };
    const result = bindPageWithResults(resultsFor([/** @type {ReturnType<typeof ratedLine>} */ (/** @type {unknown} */ (line))]))({});
    assert.equal(result.lines[0].above_top_of_range_percent, "<1%");
    assert.ok(!JSON.stringify(result).includes('"0%"'));
  });

  test("a total above the range under half a percent of the bid total says '<1%' to the AI model, never '0%'", () => {
    const results = resultsFor([ratedLine(1, { description: "Bucket", rating: "above_range" })]);
    const smallAmountResults = { ...results, totals: { ...results.totals, amountAboveCents: 8100, amountAbovePercentOfBidTotal: 0 } };
    const result = bindPageWithResults(smallAmountResults)({});
    assert.equal(result.summary.total_above_fair_range_as_percent_of_bid_total, "<1%");
    const nothingAboveResults = { ...results, totals: { ...results.totals, amountAboveCents: 0, amountAbovePercentOfBidTotal: 0 } };
    assert.equal(bindPageWithResults(nothingAboveResults)({}).summary.total_above_fair_range_as_percent_of_bid_total, "0%");
  });

  test("out-of-date results: the chat context carries no figures, only the note to recalculate or re-check", () => {
    bindPageWithResults(resultsFor([ratedLine(1, { description: "Bucket", rating: "above_range" })]), { resultsAreStale: true });
    const context = /** @type {any} */ (readResultsForChatContext());
    assert.deepEqual(Object.keys(context), ["results_are_stale", "note"]);
    assert.equal(context.results_are_stale, true);
    assert.match(context.note, /Give no figures; tell the visitor to recalculate or run the price check again/);
    assert.ok(!/R\d/.test(JSON.stringify(context)), "no rand amounts");
  });
});
