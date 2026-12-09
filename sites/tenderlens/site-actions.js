// @ts-check
/**
 * TenderLens site actions (agent-manifest.json "actions.module"; spec §3.1). Only names in
 * "actions.agentTools" become website_* tools.
 *
 * - load_schedule, get_supplier_request, compute_fair_range, get_results: reads.
 * - build_report: a read by design (plan "Site actions"): it only stores the letter's two
 *   prose paragraphs as a draft in page state for the committee to review; nothing leaves
 *   the browser and the runtime would not confirm a write anyway.
 * - export_files: irreversible; site.js's onActionConfirm shows origin, action and the full
 *   arguments first. Exactly one file per call, so each approval starts at most one
 *   download, and the chat exports one file per visitor request. The report view's per-file
 *   download buttons call the same js/agent/export.js.
 *
 * Privacy: every model-visible result is built from selectModelSafeView or from the
 * request text, so the bidder name and tender number never reach the AI model. Prices come
 * only from the receipts the tap captured; the model never supplies numbers.
 *
 * site.js binds the page (store and orchestrator) with bindSiteActionsToPage before boot;
 * the runtime imports this module by the same URL, so both share one module instance.
 */

import { EXPORT_FILE_NAMES, downloadTextFile, exportReportFiles } from "./js/agent/export.js";
import { checkLetterProseParagraph, formatRandFromCents, renderClarificationLetter, selectLinesNeedingExplanation } from "./js/agent/letter.js";
import { SUPPLIER_REQUEST_PLACEHOLDER } from "./js/agent/request-placeholder.js";
import { computeResultsFromState } from "./js/agent/turns.js";
import { formatAmountAbovePercentOfBidTotal, formatPercentAboveTopOfRange } from "./js/fair-range.js";
import { selectModelSafeView } from "./js/state.js";

/** @typedef {import("./js/state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("./js/state.js").TenderLensState} TenderLensState */
/** @typedef {import("./js/state.js").Supplier} Supplier */
/** @typedef {import("./js/fair-range.js").FairRangeResult} FairRangeResult */

/** Lines whose market supplier evidence get_results gives in one call (keeps it under MAXIMUM_RESULTS_CHARACTERS_FOR_MODEL). */
export const MAXIMUM_DETAILED_LINE_COUNT = 10;

/**
 * @typedef {object} SiteActionsPage
 * @property {TenderLensStore} store
 * @property {() => Supplier[]} suppliersToAskThisTurn market suppliers the running price-check turn may ask
 * @property {(runId: string) => string | null} requestTextForRun the exact text sent in a run
 * @property {import("./js/agent/export.js").SaveFile} [saveFile] defaults to a browser download
 */

/** @type {Required<SiteActionsPage> | null} */
let boundPage = null;
/** build_report calls refused by the wording check, so a failed draft can name the real cause. */
let reportWordingRefusalCount = 0;
/** export_files calls that started a download, so the page can tell a true "download started" reply from a copied one. */
let chatDownloadsStartedCount = 0;

/** @returns {number} how many build_report calls the wording check has refused on this page */
export function countReportWordingRefusals() {
  return reportWordingRefusalCount;
}

/** @returns {number} how many export_files calls have started a download on this page (js/agent/download-claim.js) */
export function countChatDownloadsStarted() {
  return chatDownloadsStartedCount;
}

/**
 * Connects the actions to the page's store and turn orchestrator. Call before boot().
 * @param {SiteActionsPage} page
 */
export function bindSiteActionsToPage(page) {
  if (!page?.store || typeof page.suppliersToAskThisTurn !== "function" || typeof page.requestTextForRun !== "function") {
    throw new Error("bindSiteActionsToPage needs the store, suppliersToAskThisTurn and requestTextForRun.");
  }
  boundPage = { saveFile: downloadTextFile, ...page };
}

/** @returns {Required<SiteActionsPage>} */
function requirePage() {
  if (boundPage === null) throw new Error("TenderLens site actions ran before site.js bound the page (bindSiteActionsToPage).");
  return boundPage;
}

/**
 * @param {string} reason
 * @param {string} [field]
 */
function refuse(reason, field) {
  return field === undefined ? { ok: false, reason } : { ok: false, reason, field };
}

// ---------------------------------------------------------------------------
// Model-safe views
// ---------------------------------------------------------------------------

/** The model copies amounts; it never converts, adds, ranks or counts (a real-model run got all of these wrong). */
const AMOUNTS_FOR_MODEL_ARE = "rand, incl. VAT, delivered. TenderLens did all the arithmetic, ranking and counting: copy amounts, line numbers and counts exactly as written.";

/**
 * Size limits for what the model reads. The runtime refuses action results over 65,536
 * characters (runtime/actions.js cloneData), and a 200-line schedule with long
 * descriptions would pass that if every line were described in full.
 */
const MAXIMUM_RESULTS_CHARACTERS_FOR_MODEL = 60_000;
/** The results put before every chat message (js/agent/results-context.js) stay smaller still. */
export const MAXIMUM_CHAT_CONTEXT_RESULTS_CHARACTERS = 40_000;
/** The ranked list of lines above the fair range names at most this many lines; the summary has the full count. */
export const MAXIMUM_RANKED_LINES_FOR_MODEL = 10;

const STALE_RESULTS_NOTE =
  "An input changed after this check (a setting or an excluded market supplier product), so its figures are out of date. Give no figures; tell the visitor to recalculate or run the price check again.";
const RESULTS_TOO_LONG_FOR_CHAT_NOTE =
  "The schedule is too long to list every line here. For a line's figures, call website_get_results with line_numbers.";
const LINES_SHOWN_WITHOUT_TEXT_NOTE =
  "The schedule is long, so lines show figures only. For a line's description and evidence, call website_get_results with line_numbers.";

/** @typedef {NonNullable<import("./js/state.js").ModelSafeView["results"]>} ModelSafeResults */
/** @typedef {ModelSafeResults["lines"][number]} ModelSafeResultLine */

/** @param {ModelSafeResultLine} resultLine @returns {resultLine is ModelSafeResultLine & { topCents: number, amountAboveCents: number }} */
function isAboveFairRange(resultLine) {
  return (resultLine.rating === "significantly_above" || resultLine.rating === "above_range") && resultLine.topCents !== null && resultLine.amountAboveCents !== null;
}

/** @param {unknown} value */
function countCharacters(value) {
  return JSON.stringify(value).length;
}

/**
 * A line's figures only, without bidder-written text: rating, bid, fair range and, above
 * the range, the rand amount above it for all units.
 * @param {ModelSafeResultLine} resultLine
 */
function describeLineFiguresForModel(resultLine) {
  const lineFigures = { line: resultLine.line, rating: resultLine.rating, bid_price_per_unit: formatRandFromCents(resultLine.bidUnitCents) };
  if (resultLine.bottomCents === null || resultLine.topCents === null) return lineFigures;
  const withFairRange = { ...lineFigures, fair_range_bottom_per_unit: formatRandFromCents(resultLine.bottomCents), fair_range_top_per_unit: formatRandFromCents(resultLine.topCents) };
  return isAboveFairRange(resultLine) ? { ...withFairRange, total_above_fair_range_for_all_units: formatRandFromCents(resultLine.amountAboveCents) } : withFairRange;
}

/**
 * One line in ready-to-quote rand: per-unit and whole-line figures are named apart, so
 * the model never has to multiply by the quantity (it confused them before).
 * @param {ModelSafeResultLine} resultLine
 */
function describeLineFullyForModel(resultLine) {
  const lineForModel = {
    line: resultLine.line,
    description: resultLine.description,
    unit: resultLine.unit,
    quantity: resultLine.qty,
    rating: resultLine.rating,
    bid_price_per_unit: formatRandFromCents(resultLine.bidUnitCents),
    bid_total_for_line: formatRandFromCents(resultLine.bidUnitCents * resultLine.qty),
  };
  if (resultLine.bottomCents === null || resultLine.topCents === null) return lineForModel;
  const fairRange = { fair_range_bottom_per_unit: formatRandFromCents(resultLine.bottomCents), fair_range_top_per_unit: formatRandFromCents(resultLine.topCents) };
  if (!isAboveFairRange(resultLine)) return { ...lineForModel, ...fairRange };
  return {
    ...lineForModel,
    ...fairRange,
    above_top_of_range_per_unit: formatRandFromCents(resultLine.bidUnitCents - resultLine.topCents),
    ...(resultLine.percentAbove === null ? {} : { above_top_of_range_percent: formatPercentAboveTopOfRange(resultLine.percentAbove) }),
    total_above_fair_range_for_all_units: formatRandFromCents(resultLine.amountAboveCents),
  };
}

/** Within-range lines need only their figures; lines above the range or not checked are described in full. @param {ModelSafeResultLine} resultLine */
function describeLineForOverview(resultLine) {
  return resultLine.rating === "within_range" ? describeLineFiguresForModel(resultLine) : describeLineFullyForModel(resultLine);
}

/** @param {ModelSafeResultLine["comparables"][number]} comparable */
function describeComparableForModel(comparable) {
  return {
    market_supplier: comparable.supplierId,
    product: comparable.productName,
    sku: comparable.sku,
    match: comparable.match,
    delivered_price_per_unit_incl_vat: formatRandFromCents(comparable.deliveredInclVatCents),
    price_per_unit_excl_vat: formatRandFromCents(comparable.unitPriceExclVatCents),
    delivery_per_unit: formatRandFromCents(comparable.deliveryPerUnitCents),
    delivery_fee_for_order: formatRandFromCents(comparable.deliveryCents),
  };
}

/**
 * Totals, counts and the lines above the fair range ranked by rand total (at most
 * MAXIMUM_RANKED_LINES_FOR_MODEL), all computed by code.
 * @param {ModelSafeResults} modelSafeResults
 * @param {{ withDescriptions: boolean }} options descriptions are bidder text of up to 200 characters each
 */
function summariseTotalsForModel(modelSafeResults, { withDescriptions }) {
  const { totals } = modelSafeResults;
  const linesAboveFairRangeBiggestTotalFirst = modelSafeResults.lines
    .filter(isAboveFairRange)
    .sort((first, second) => second.amountAboveCents - first.amountAboveCents || first.line - second.line);
  const rankedLines = linesAboveFairRangeBiggestTotalFirst.slice(0, MAXIMUM_RANKED_LINES_FOR_MODEL);
  return {
    bid_total: formatRandFromCents(totals.bidTotalCents),
    total_above_fair_range: formatRandFromCents(totals.amountAboveCents),
    total_above_fair_range_as_percent_of_bid_total: formatAmountAbovePercentOfBidTotal(totals),
    number_of_lines: modelSafeResults.lines.length,
    number_of_lines_above_fair_range: totals.linesAboveRange,
    number_of_lines_significantly_above: totals.ratingCounts.significantly_above,
    number_of_lines_above_range_but_not_significantly: totals.ratingCounts.above_range,
    number_of_lines_within_fair_range: totals.ratingCounts.within_range,
    number_of_lines_not_checked: totals.ratingCounts.not_checked,
    number_of_close_match_supplier_products_used: totals.closeMatchCount,
    lines_above_fair_range_biggest_total_first: rankedLines.map((resultLine) => ({
      line: resultLine.line,
      ...(withDescriptions ? { description: resultLine.description } : {}),
      rating: resultLine.rating,
      total_above_fair_range_for_all_units: formatRandFromCents(resultLine.amountAboveCents),
      quantity: resultLine.qty,
      above_top_of_range_per_unit: formatRandFromCents(resultLine.bidUnitCents - resultLine.topCents),
    })),
    ...(linesAboveFairRangeBiggestTotalFirst.length > rankedLines.length
      ? { ranked_list_shows_only_the_biggest: rankedLines.length }
      : {}),
  };
}

/**
 * @param {TenderLensState} state
 * @param {FairRangeResult} results
 * @returns {ModelSafeResults}
 */
function selectModelSafeResults(state, results) {
  return /** @type {ModelSafeResults} */ (selectModelSafeView({ ...state, results, resultsAreStale: false }).results);
}

/**
 * Results for the model as ready-to-quote facts: code formats every amount in rand and
 * computes the totals, counts and the ranking of lines above the fair range, so the model
 * only repeats them (with integer cents, unranked lines and per-unit and whole-line
 * amounts side by side, real-model replies mixed them up). The stored results keep their
 * shapes.
 *
 * - Without line numbers: every line, within-range lines as figures only. If that is over
 *   maxCharacters (long descriptions on a long schedule), every line as figures only and
 *   no bidder text at all, which stays under 40,000 characters even for 200 lines.
 * - With line numbers: only those lines, in full with the market supplier evidence.
 * @param {TenderLensState} state
 * @param {FairRangeResult} results
 * @param {number[]} detailedLineNumbers
 * @param {number} maxCharacters
 */
function summariseResultsForModel(state, results, detailedLineNumbers, maxCharacters = MAXIMUM_RESULTS_CHARACTERS_FOR_MODEL) {
  const modelSafeResults = selectModelSafeResults(state, results);
  const shared = { amounts_are: AMOUNTS_FOR_MODEL_ARE, market_supplier_statuses: modelSafeResults.supplierStatuses };
  if (detailedLineNumbers.length > 0) {
    return {
      ...shared,
      summary: summariseTotalsForModel(modelSafeResults, { withDescriptions: false }),
      lines: modelSafeResults.lines
        .filter((resultLine) => detailedLineNumbers.includes(resultLine.line))
        .map((resultLine) => ({ ...describeLineFullyForModel(resultLine), comparables: resultLine.comparables.map(describeComparableForModel) })),
    };
  }
  const overview = { ...shared, summary: summariseTotalsForModel(modelSafeResults, { withDescriptions: true }), lines: modelSafeResults.lines.map(describeLineForOverview) };
  if (countCharacters(overview) <= maxCharacters) return overview;
  return {
    ...shared,
    note: LINES_SHOWN_WITHOUT_TEXT_NOTE,
    summary: summariseTotalsForModel(modelSafeResults, { withDescriptions: false }),
    lines: modelSafeResults.lines.map(describeLineFiguresForModel),
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function loadSchedule() {
  const state = requirePage().store.getState();
  if (state.tender === null || state.schedule === null) return refuse("No pricing schedule is loaded. The visitor loads one on the Check a bid page.");
  const schedule = {
    ok: true,
    delivery_town: state.tender.deliveryTown,
    line_count: state.schedule.lines.length,
    amounts_are: AMOUNTS_FOR_MODEL_ARE,
    lines: selectModelSafeView(state).lines.map(({ line, description, quantity, unit, unitPriceInclVatCents }) => ({
      line,
      description,
      unit,
      quantity,
      bid_price_per_unit: formatRandFromCents(unitPriceInclVatCents),
    })),
  };
  return countCharacters(schedule) <= MAXIMUM_RESULTS_CHARACTERS_FOR_MODEL
    ? schedule
    : refuse("The schedule is too long to read at once. Use website_get_results with line_numbers for the lines you need.");
}

function getSupplierRequest() {
  const { store, suppliersToAskThisTurn } = requirePage();
  const state = store.getState();
  if (state.run.status !== "running") {
    return refuse("No price check is running. The visitor starts one with the page's Start price check button.");
  }
  const suppliers = suppliersToAskThisTurn();
  if (suppliers.length === 0) return refuse("No market supplier is to be asked in this turn.");
  return {
    ok: true,
    // Never the request text itself: copying ~20 lines took the model 10-30 s. Page code puts
    // the exact text the visitor approved in place of the placeholder (js/agent/request-placeholder.js).
    request: SUPPLIER_REQUEST_PLACEHOLDER,
    note: "Send request exactly as written here. TenderLens puts in the exact request text the visitor approved.",
    suppliers: suppliers.map((supplier) => ({ name: supplier.name, tool: supplier.agentName, link: supplier.origin })),
  };
}

function computeFairRangeAction() {
  const { store, requestTextForRun } = requirePage();
  const state = store.getState();
  const expectedRequestText = state.run.id === null ? null : requestTextForRun(state.run.id);
  if (expectedRequestText === null || (state.run.status !== "running" && state.run.status !== "done")) {
    return refuse("No price check is running.");
  }
  const results = computeResultsFromState(state, expectedRequestText);
  const modelSafeResults = selectModelSafeResults(state, results);
  return {
    ok: true,
    note: "TenderLens computed this from the market suppliers' own replies with fixed rules; the page shows the full results.",
    amounts_are: AMOUNTS_FOR_MODEL_ARE,
    summary: summariseTotalsForModel(modelSafeResults, { withDescriptions: false }),
    market_supplier_statuses: modelSafeResults.supplierStatuses,
    lines_needing_explanation: selectLinesNeedingExplanation(results).map((ratedLine) => ratedLine.line),
  };
}

/**
 * @param {TenderLensState} state
 * @param {FairRangeResult} results
 * @param {number[]} detailedLineNumbers
 * @param {number} [maxCharacters]
 */
function describeCurrentResultsForModel(state, results, detailedLineNumbers, maxCharacters) {
  return {
    results_are_stale: state.resultsAreStale,
    ...summariseResultsForModel(state, results, detailedLineNumbers, maxCharacters),
    lines_needing_explanation: selectLinesNeedingExplanation(results).map((ratedLine) => ratedLine.line),
  };
}

/**
 * @param {{ line_numbers?: number[] }} args
 */
function getResults({ line_numbers: lineNumbers = [] }) {
  const state = requirePage().store.getState();
  if (state.results === null) return refuse("There are no results yet. The visitor starts a price check on the page.");
  const currentResults = { ok: true, ...describeCurrentResultsForModel(state, state.results, lineNumbers) };
  // Only line details with unusually long, escaped text can get here; fail with a reason
  // the model can act on instead of the runtime's "Action data exceeds 64 KB".
  if (countCharacters(currentResults) > MAXIMUM_RESULTS_CHARACTERS_FOR_MODEL) {
    return refuse("These lines' details are too long to read at once. Ask for fewer line_numbers, for example one line at a time.");
  }
  return currentResults;
}

/**
 * What js/agent/results-context.js puts before every chat message; null without results.
 * - Out-of-date results: no figures at all, only a note to recalculate or re-check.
 * - Otherwise get_results without line numbers, when it is at most
 *   MAXIMUM_CHAT_CONTEXT_RESULTS_CHARACTERS; for a longer schedule only the summary and
 *   market supplier statuses, with a note to call website_get_results for a line.
 */
export function readResultsForChatContext() {
  const state = requirePage().store.getState();
  if (state.results === null) return null;
  if (state.resultsAreStale) return { results_are_stale: true, note: STALE_RESULTS_NOTE };
  const currentResults = describeCurrentResultsForModel(state, state.results, [], MAXIMUM_CHAT_CONTEXT_RESULTS_CHARACTERS);
  if (countCharacters(currentResults) <= MAXIMUM_CHAT_CONTEXT_RESULTS_CHARACTERS) return currentResults;
  const modelSafeResults = selectModelSafeResults(state, state.results);
  return {
    results_are_stale: false,
    note: RESULTS_TOO_LONG_FOR_CHAT_NOTE,
    amounts_are: AMOUNTS_FOR_MODEL_ARE,
    summary: summariseTotalsForModel(modelSafeResults, { withDescriptions: false }),
    market_supplier_statuses: modelSafeResults.supplierStatuses,
  };
}

/**
 * @param {{ opening_paragraph: string, closing_paragraph: string }} args
 */
function buildReport({ opening_paragraph: openingParagraph, closing_paragraph: closingParagraph }) {
  const { store } = requirePage();
  const state = store.getState();
  if (state.run.id === null || state.run.status !== "done" || state.results === null || state.resultsAreStale) {
    return refuse("There are no finished, up-to-date results to write about yet.");
  }
  const linesNeedingExplanation = selectLinesNeedingExplanation(state.results);
  if (linesNeedingExplanation.length === 0) return refuse("No line is above the fair range, so no clarification request is needed.");
  const openingCheck = checkLetterProseParagraph(openingParagraph, "opening_paragraph");
  if (!openingCheck.ok) {
    reportWordingRefusalCount += 1;
    return refuse(openingCheck.reason, "opening_paragraph");
  }
  const closingCheck = checkLetterProseParagraph(closingParagraph, "closing_paragraph");
  if (!closingCheck.ok) {
    reportWordingRefusalCount += 1;
    return refuse(closingCheck.reason, "closing_paragraph");
  }
  const reportDraft = { letterProseParagraphs: [openingCheck.paragraph, closingCheck.paragraph] };
  // Render once now so the draft is known to be printable before it is stored.
  renderClarificationLetter({ tender: /** @type {NonNullable<TenderLensState["tender"]>} */ (state.tender), results: state.results, reportDraft });
  if (!store.setReportDraft(state.run.id, reportDraft).applied) return refuse("The check changed while drafting; draft again.");
  return {
    ok: true,
    lines_listed: linesNeedingExplanation.map((ratedLine) => ratedLine.line),
    message: "The draft is on the page for the committee to review. TenderLens adds the addressee, the line list with bid prices, the reply date and the sign-off.",
  };
}

/** What the chat tells the visitor about the files it did not download, by the file it did. */
const OTHER_FILES_BUTTONS_BY_EXPORTED_FILE = {
  "check-record.json": "To get the clarification request or the report too, use the “Download clarification request” or “Save report (PDF)” button on the Evidence report & clarification screen.",
  "clarification-request.txt": "To get the check record or the report too, use the “Download check record” or “Save report (PDF)” button on the Evidence report & clarification screen.",
};

/**
 * One file per chat request (Chrome blocks a second download from one approval). On success
 * the result carries reply_to_visitor, the sentence the bid checker gives the visitor, so the
 * model names the file that really started and points to the report screen's buttons for
 * the others instead of inventing a second download.
 * @param {{ file_names: string[] }} args
 */
function exportFilesAction({ file_names: fileNames }) {
  const { store, saveFile } = requirePage();
  const exported = exportReportFiles({ store, fileNames, saveFile });
  if (!exported.ok) return exported;
  chatDownloadsStartedCount += 1;
  const exportedFileName = /** @type {keyof typeof OTHER_FILES_BUTTONS_BY_EXPORTED_FILE} */ (fileNames[0]);
  return {
    ...exported,
    reply_to_visitor: `Your download of ${exported.downloadStarted} has started; you'll find it in your Downloads folder. ${OTHER_FILES_BUTTONS_BY_EXPORTED_FILE[exportedFileName]}`,
  };
}

/**
 * @param {{ register: (definition: object) => unknown }} actions the runtime's registry facade
 */
export function registerActions(actions) {
  requirePage();
  const noArguments = { type: "object", properties: {}, additionalProperties: false };
  actions.register({
    name: "load_schedule",
    description:
      "Read the loaded pricing schedule: delivery town and each line's number, description, quantity, unit and bid price per unit (rand, incl. VAT, delivered). Never includes the bidder or tender number. Changes nothing.",
    effect: "read",
    inputSchema: noArguments,
    execute: loadSchedule,
  });
  actions.register({
    name: "get_supplier_request",
    description:
      "Read which market suppliers to ask now (their tool names and links) and the request value to send them, a placeholder TenderLens replaces with the exact request text the visitor approved. Call it once at the start of a price check. Changes nothing.",
    effect: "read",
    inputSchema: noArguments,
    execute: getSupplierRequest,
  });
  actions.register({
    name: "compute_fair_range",
    description:
      "After every market supplier you asked has replied, rate each schedule line against the fair range. TenderLens reads the prices from the suppliers' own replies; pass no numbers. Returns the totals, supplier statuses and lines needing explanation.",
    effect: "read",
    inputSchema: noArguments,
    execute: computeFairRangeAction,
  });
  actions.register({
    name: "get_results",
    description:
      "Read the current check results as ready-to-quote facts in rand (incl. VAT, delivered): the same facts the page adds to the chat before every visitor message (summary with totals, line counts and the lines above the fair range with the biggest rand total first; market supplier statuses; each line's bid, fair range and rating). Call it with line_numbers for the market supplier prices behind those lines (up to 10), or when the page data says to. Changes nothing.",
    effect: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        line_numbers: {
          type: "array",
          description: "Optional schedule line numbers whose full details and market supplier evidence you need; only these lines are returned.",
          maxItems: MAXIMUM_DETAILED_LINE_COUNT,
          items: { type: "integer", minimum: 1 },
        },
      },
    },
    execute: getResults,
  });
  actions.register({
    name: "build_report",
    description:
      "Save the clarification request's two prose paragraphs as a draft on the page for the committee to review. TenderLens adds the addressee, tender number, the list of lines above the fair range with bid prices, the reply date and the sign-off, so write no names, numbers or prices. Neutral wording only: prices are above the fair range and an explanation is requested. Returns ok false with a reason if the wording is refused; then rewrite and call it again once.",
    effect: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["opening_paragraph", "closing_paragraph"],
      properties: {
        opening_paragraph: {
          type: "string",
          description: "One paragraph: the committee is reviewing the bid and asks for clarification of the unit prices listed below, which are above the fair range from market suppliers.",
          minLength: 1,
          maxLength: 1200,
        },
        closing_paragraph: {
          type: "string",
          description: "One paragraph: for each line, ask for a price breakdown (product, delivery, other costs) and the product specification.",
          minLength: 1,
          maxLength: 1200,
        },
      },
    },
    execute: buildReport,
  });
  actions.register({
    name: "export_files",
    description:
      "Download ONE report file to this device, only when the visitor asks: the clarification request (.txt) or the check record (.json) for verifying the fingerprint. Exactly one file per visitor request; the report screen's buttons download the others. The browser asks the visitor to approve the call first. Returns downloadStarted, the name the file is saved under, and reply_to_visitor, what to tell the visitor.",
    effect: "irreversible",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["file_names"],
      properties: {
        file_names: {
          type: "array",
          description: 'Exactly one file name. For "the files", both files or no file named: ["check-record.json"].',
          minItems: 1,
          maxItems: 1,
          items: { type: "string", enum: [...EXPORT_FILE_NAMES] },
        },
      },
    },
    execute: exportFilesAction,
  });
}
