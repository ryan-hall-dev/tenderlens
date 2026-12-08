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
import { checkLetterProseParagraph, renderClarificationLetter, selectLinesNeedingExplanation } from "./js/agent/letter.js";
import { buildSupplierRequestText, computeResultsFromState } from "./js/agent/turns.js";
import { selectModelSafeView } from "./js/state.js";

/** @typedef {import("./js/state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("./js/state.js").TenderLensState} TenderLensState */
/** @typedef {import("./js/state.js").Supplier} Supplier */
/** @typedef {import("./js/fair-range.js").FairRangeResult} FairRangeResult */

const MAXIMUM_DETAILED_LINE_COUNT = 20;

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

/**
 * Results for the model without per-supplier evidence: totals, supplier statuses and one
 * compact row per line. Comparables only for the lines asked for (bounded), so even a
 * 200-line schedule stays far below the runtime's 64 KB result limit.
 * Field names are spelled out for the model (e.g. percentAboveTopOfRange instead of the
 * record's percentAbove), so it needs no glossary; the stored results keep their shapes.
 * @param {TenderLensState} state
 * @param {FairRangeResult} results
 * @param {number[]} detailedLineNumbers
 */
function summariseResultsForModel(state, results, detailedLineNumbers) {
  const modelSafeResults = /** @type {NonNullable<ReturnType<typeof selectModelSafeView>["results"]>} */ (
    selectModelSafeView({ ...state, results, resultsAreStale: false }).results
  );
  const { totals } = modelSafeResults;
  return {
    amounts_are: "integer cents, VAT-inclusive, delivered, per unit unless the name says Total",
    totals: {
      bidTotalCents: totals.bidTotalCents,
      amountAboveTopOfRangeTotalCents: totals.amountAboveCents,
      amountAboveTopOfRangeAsPercentOfBidTotal: totals.amountAbovePercentOfBidTotal,
      linesAboveRange: totals.linesAboveRange,
      ratingCounts: totals.ratingCounts,
      closeMatchCount: totals.closeMatchCount,
    },
    market_supplier_statuses: modelSafeResults.supplierStatuses,
    lines: modelSafeResults.lines.map((resultLine) => {
      const lineForModel = {
        line: resultLine.line,
        description: resultLine.description,
        unit: resultLine.unit,
        quantity: resultLine.qty,
        bidUnitPriceCents: resultLine.bidUnitCents,
        fairRangeBottomCents: resultLine.bottomCents,
        fairRangeTopCents: resultLine.topCents,
        rating: resultLine.rating,
        percentAboveTopOfRange: resultLine.percentAbove,
        amountAboveTopOfRangeTotalCents: resultLine.amountAboveCents,
      };
      return detailedLineNumbers.includes(resultLine.line) ? { ...lineForModel, comparables: resultLine.comparables } : lineForModel;
    }),
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function loadSchedule() {
  const state = requirePage().store.getState();
  if (state.tender === null || state.schedule === null) return refuse("No pricing schedule is loaded. The visitor loads one on the Check a bid page.");
  return {
    ok: true,
    delivery_town: state.tender.deliveryTown,
    line_count: state.schedule.lines.length,
    amounts_are: "integer cents, VAT-inclusive, delivered, per unit",
    lines: selectModelSafeView(state).lines,
  };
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
    request_text: buildSupplierRequestText(state),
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
  const linesNeedingExplanation = selectLinesNeedingExplanation(results).map((ratedLine) => ratedLine.line);
  return {
    ok: true,
    note: "TenderLens computed this from the market suppliers' own replies with fixed rules; the page shows the full results.",
    ...summariseResultsForModel(state, results, []),
    lines_needing_explanation: linesNeedingExplanation,
  };
}

/**
 * @param {{ line_numbers?: number[] }} args
 */
function getResults({ line_numbers: lineNumbers = [] }) {
  const state = requirePage().store.getState();
  if (state.results === null) return refuse("There are no results yet. The visitor starts a price check on the page.");
  return {
    ok: true,
    results_are_stale: state.resultsAreStale,
    ...summariseResultsForModel(state, state.results, lineNumbers),
    lines_needing_explanation: selectLinesNeedingExplanation(state.results).map((ratedLine) => ratedLine.line),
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
      "Read the loaded pricing schedule: delivery town and each line's number, description, quantity, unit and bid unit price (cents, incl. VAT, delivered). Never includes the bidder or tender number. Changes nothing.",
    effect: "read",
    inputSchema: noArguments,
    execute: loadSchedule,
  });
  actions.register({
    name: "get_supplier_request",
    description:
      "Read the exact TENDERLENS-QUOTE/1 request_text to send to market suppliers and which ones to ask now (their tool names and links). Call it once at the start of a price check. Changes nothing.",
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
      "Read the current check results: totals, market supplier statuses and each line's bid, fair range (bottom and top), rating and how far it is above the top of the range (cents, incl. VAT, delivered). Pass line_numbers to also get the market supplier prices behind those lines. Changes nothing.",
    effect: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        line_numbers: {
          type: "array",
          description: "Optional schedule line numbers whose market supplier evidence you need.",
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
