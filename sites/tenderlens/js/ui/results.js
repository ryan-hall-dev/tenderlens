// @ts-check
/**
 * Screen 3 "Results" (DESIGN.md v2, docs/design/screens/v2-03-results.html): a sticky
 * check-record strip, the dark verdict band with one primary action, the filterable bid lines
 * table (stacked cards below 700 px, by CSS), the evidence side panel with "Exclude a match",
 * and the compact "Ask about this bid" chat (the agent panel from index.html, moved into the
 * results aside while results are on screen, with suggested questions).
 * Everything is rendered from `state.results` (computeFairRange output); no number is worked
 * out here except the median shown in the evidence panel.
 */

import { formatAmountAbovePercentOfBidTotal, formatPercentAboveTopOfRange, roundHalfUpDivide } from "../fair-range.js";
import { SETTING_LABELS } from "./check.js";
import { describeMarketSupplierStatus } from "./progress.js";
import { openRulesEditor } from "./ready-view.js";
import {
  canDraftRequest,
  createElement,
  createIcon,
  describeBidForHeading,
  dispatchUiEvent,
  formatPercentFromBasisPoints,
  formatRandFromCents,
  requireElement,
  UI_EVENT_NAMES,
} from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").UiLocalState} UiLocalState */
/** @typedef {import("./shell.js").ViewUpdater} ViewUpdater */
/** @typedef {import("./shell.js").ResultsFilter} ResultsFilter */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Results} Results */
/** @typedef {import("../fair-range.js").RatedLine} RatedLine */
/** @typedef {import("../fair-range.js").LineRating} LineRating */

/** @type {Record<LineRating, {label: string, caption: string, tone: 'red' | 'amber' | 'green' | 'grey', icon: 'octagon' | 'triangle' | 'tick' | 'minusCircle'}>} */
export const RATING_PRESENTATION = {
  significantly_above: { label: "Significantly above", caption: "Explanation required", tone: "red", icon: "octagon" },
  above_range: { label: "Above range", caption: "Ask for an explanation", tone: "amber", icon: "triangle" },
  within_range: { label: "Within range", caption: "No action needed", tone: "green", icon: "tick" },
  not_checked: { label: "Not checked", caption: "No comparable product", tone: "grey", icon: "minusCircle" },
};

/** The chat's heading on results; it names the agent panel while the panel sits in <main>. */
const CHAT_HEADING_ID = "results-chat-heading";

/** Table order: lines needing an explanation first, then by % above, then by line number. */
const RATING_SORT_RANK = /** @type {Record<LineRating, number>} */ ({ significantly_above: 0, above_range: 0, within_range: 1, not_checked: 2 });

/**
 * The filter chips. `ResultsFilter` (shell.js) names the keys stored in `ui.resultsFilter`.
 * @type {Array<{filter: string, label: string, swatchRating: LineRating | null, includes: (rating: LineRating) => boolean}>}
 */
const FILTER_CHIPS = [
  { filter: "all", label: "All", swatchRating: null, includes: () => true },
  { filter: "needs_explanation", label: "Need an explanation", swatchRating: null, includes: (rating) => rating === "significantly_above" || rating === "above_range" },
  { filter: "significantly_above", label: "Significantly above", swatchRating: "significantly_above", includes: (rating) => rating === "significantly_above" },
  { filter: "above_range", label: "Above range", swatchRating: "above_range", includes: (rating) => rating === "above_range" },
  { filter: "within_range", label: "Within range", swatchRating: "within_range", includes: (rating) => rating === "within_range" },
  { filter: "not_checked", label: "Not checked", swatchRating: "not_checked", includes: (rating) => rating === "not_checked" },
];

/**
 * The line the evidence panel opens on: the first significantly-above line, else the first
 * above-range line, else none.
 * @param {Results | null} results
 * @returns {number | null}
 */
export function findDefaultSelectedLine(results) {
  if (!results) return null;
  const flagged =
    results.lines.find((line) => line.rating === "significantly_above") ?? results.lines.find((line) => line.rating === "above_range");
  return flagged?.line ?? null;
}

/**
 * Lines in table order: needing an explanation first (highest % above first), then within
 * range, then not checked; ties by line number.
 * @param {RatedLine[]} lines
 * @returns {RatedLine[]}
 */
function sortLinesForTable(lines) {
  return [...lines].sort(
    (first, second) =>
      RATING_SORT_RANK[first.rating] - RATING_SORT_RANK[second.rating] ||
      (second.percentAbove ?? -1) - (first.percentAbove ?? -1) ||
      first.line - second.line,
  );
}

/**
 * The verdict band headline.
 * @param {Results} results
 * @returns {string}
 */
function describeVerdictHeadline(results) {
  const { linesAboveRange, ratingCounts } = results.totals;
  if (linesAboveRange === 1) return "1 line needs an explanation";
  if (linesAboveRange > 1) return `${linesAboveRange} lines need an explanation`;
  if (ratingCounts.within_range === 0) return "No line could be checked";
  return ratingCounts.not_checked > 0 ? "Every checked line is within the fair range" : "Every line is within the fair range";
}

/**
 * @param {string} setting
 * @param {number} value
 */
function formatSettingValue(setting, value) {
  return setting === "smallOrderBelowQuantity" ? `${value} units` : `${formatPercentFromBasisPoints(value)}%`;
}

/** @param {number[]} sortedCents */
function medianCents(sortedCents) {
  const middle = Math.floor(sortedCents.length / 2);
  return sortedCents.length % 2 === 1 ? sortedCents[middle] : roundHalfUpDivide(sortedCents[middle - 1] + sortedCents[middle], 2);
}

/**
 * Rating chip: icon plus text, colours from the --color-verdict-* tokens (results.css).
 * @param {LineRating} rating
 * @returns {HTMLElement}
 */
function createRatingChip(rating) {
  const presentation = RATING_PRESENTATION[rating];
  return createElement("span", { className: "rating-chip", attributes: { "data-rating": rating } }, [createIcon(presentation.icon, 14), presentation.label]);
}

/**
 * @param {HTMLElement} container `#view-results`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountResultsView(container, context) {
  const { store, ui, showView, startNewCheck, requestRecalculation } = context;

  // ---- Check-record strip (sticky) ----
  const stripBid = createElement("span", { className: "results-strip__bid" });
  const stripSuppliers = createElement("span");
  const stripRules = createElement("span");
  const stripFingerprint = createElement("span", { className: "results-strip__fingerprint-value fingerprint num" });
  const strip = createElement("div", { className: "results-strip", attributes: { role: "region", "aria-label": "Check record" } }, [
    createElement("div", { className: "results-strip__inner num" }, [
      stripBid,
      stripSuppliers,
      createElement("span", { className: "results-strip__rules" }, [
        stripRules,
        createElement("button", {
          className: "link-button results-strip__rules-button",
          text: "Change rules",
          attributes: { type: "button" },
          listeners: { click: () => openRulesEditor(context) },
        }),
      ]),
      createElement("span", { className: "results-strip__fingerprint" }, [createIcon("shield", 15), "Fingerprint ", stripFingerprint]),
    ]),
  ]);

  // ---- Verdict band. One primary next step: draft the clarification request and open the
  // report (with a draft already there it just opens it); with no line above the range there
  // is nothing to draft, so "Evidence report" becomes the primary. ----
  const draftRequestButton = createElement("button", {
    className: "button button--primary results-band__primary",
    attributes: { type: "button", id: "results-draft-request-button" },
    listeners: {
      click: () => {
        const state = store.getState();
        if (state.reportDraft === null && canDraftRequest(state) && state.run.id !== null) {
          dispatchUiEvent(UI_EVENT_NAMES.draftRequest, { runId: state.run.id });
        }
        showView("report");
      },
    },
  });
  const evidenceReportButton = createElement("button", {
    text: "Evidence report",
    attributes: { type: "button", id: "results-evidence-report-button" },
    listeners: { click: () => showView("report") },
  });
  const bandHeading = createElement("h1", { className: "results-band__title", attributes: { id: "results-heading" } });
  const bandSubline = createElement("p", { className: "results-band__subline" });
  const band = createElement("section", { className: "results-band", attributes: { "aria-labelledby": "results-heading" } }, [
    createElement("div", { className: "results-band__inner" }, [
      createElement("p", { className: "results-band__eyebrow", text: "Price check result" }),
      bandHeading,
      bandSubline,
      createElement("div", { className: "results-band__actions" }, [
        draftRequestButton,
        evidenceReportButton,
        createElement("button", { className: "link-button results-band__new-check", text: "Check another bid", attributes: { type: "button" }, listeners: { click: startNewCheck } }),
      ]),
    ]),
  ]);

  // ---- Notices: recalculating, and every change from policy (tamper-evident) ----
  const staleNotice = createElement("p", { className: "notice notice--info", attributes: { role: "status" } });
  const changesList = createElement("ul", { className: "changes-list" });
  const changesNotice = createElement("section", { className: "notice notice--amber", attributes: { "aria-labelledby": "results-changes-heading" } }, [
    createElement("h2", { className: "notice__title", text: "Changes from policy and exclusions (printed on the report)", attributes: { id: "results-changes-heading" } }),
    changesList,
  ]);

  // ---- Bid lines: filter chips and table ----
  /** @type {Map<string, {button: HTMLButtonElement, count: HTMLElement}>} */
  const filterChipElements = new Map();
  const filterGroup = createElement(
    "div",
    { className: "filter-chips", attributes: { role: "group", "aria-label": "Filter lines" } },
    FILTER_CHIPS.map(({ filter, label, swatchRating }) => {
      const count = createElement("span", { className: "filter-chip__count num" });
      const button = /** @type {HTMLButtonElement} */ (
        createElement(
          "button",
          {
            className: "filter-chip",
            attributes: { type: "button", "aria-pressed": "false", "data-filter": filter },
            listeners: { click: () => ui.update({ resultsFilter: /** @type {ResultsFilter} */ (filter) }) },
          },
          [swatchRating ? createElement("span", { className: "filter-chip__swatch", attributes: { "data-rating": swatchRating, "aria-hidden": "true" } }) : null, label, " ", count],
        )
      );
      filterChipElements.set(filter, { button, count });
      return button;
    }),
  );
  const tableCaption = createElement("caption", { className: "visually-hidden" });
  const tableBody = createElement("tbody");
  const emptyFilterMessage = createElement("p", { className: "line-table-empty", text: "No lines match this filter." });
  const pricesNote = createElement("p", { className: "line-table-note" });
  /** @param {string} text @param {string} [className] */
  const columnHeader = (text, className) => createElement("th", { className, text, attributes: { scope: "col" } });
  const linesSection = createElement("section", { className: "results-lines", attributes: { "aria-labelledby": "results-lines-heading" } }, [
    createElement("div", { className: "results-lines__heading" }, [
      createElement("h2", { className: "results-section-title", text: "Bid lines", attributes: { id: "results-lines-heading", tabindex: "-1" } }),
      createElement("p", { className: "results-mono-label", text: "Select a line for its evidence" }),
    ]),
    filterGroup,
    createElement("div", { className: "line-table-frame", attributes: { role: "region", "aria-label": "Bid lines table", tabindex: "0" } }, [
      createElement("table", { className: "line-table" }, [
        tableCaption,
        createElement("thead", {}, [
          createElement("tr", {}, [
            columnHeader("Line"),
            columnHeader("Item"),
            columnHeader("Qty", "is-number"),
            columnHeader("Bid unit price", "is-number"),
            columnHeader("Fair range", "is-number"),
            columnHeader("% above", "is-number"),
            columnHeader("Rating"),
          ]),
        ]),
        tableBody,
      ]),
      emptyFilterMessage,
    ]),
    pricesNote,
  ]);

  // ---- Aside: evidence panel, then the chat (the agent panel, moved in while results show) ----
  const evidencePanel = createElement("section", { className: "evidence", attributes: { id: "evidence-panel", "aria-labelledby": "evidence-heading" } });
  const resultsAside = createElement("div", { className: "results-aside" }, [evidencePanel]);

  container.replaceChildren(
    strip,
    band,
    createElement("div", { className: "results-content" }, [
      staleNotice,
      changesNotice,
      createElement("div", { className: "results-columns" }, [linesSection, resultsAside]),
    ]),
  );

  const agentPanel = requireElement("#agent-panel");
  const mainElement = /** @type {HTMLElement} */ (container.closest("main") ?? requireElement("#main-content"));
  const suggestedQuestions = mountSuggestedQuestions(agentPanel);

  /**
   * The agent panel lives after `<main>` (index.html); while results are on screen it sits
   * in the results aside under the evidence, and goes back for the progress view.
   * @param {UiLocalState['activeView']} activeView
   */
  function placeAgentPanel(activeView) {
    if (activeView === "results") {
      if (agentPanel.parentElement === resultsAside) return;
      resultsAside.append(agentPanel);
      // Inside <main> an <aside> would be a nested complementary landmark: a named region instead.
      agentPanel.setAttribute("role", "region");
      agentPanel.setAttribute("aria-labelledby", CHAT_HEADING_ID);
    } else {
      if (agentPanel.parentElement !== resultsAside) return;
      mainElement.after(agentPanel);
      agentPanel.removeAttribute("role");
      agentPanel.setAttribute("aria-labelledby", "agent-panel-title");
    }
    // Moving the panel resets the chat's scroll position: show the latest messages again.
    const chatMessages = agentPanel.querySelector(".ns-msgs");
    if (chatMessages) chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  /** @type {Map<number, {row: HTMLElement, button: HTMLElement}>} */
  const tableRows = new Map();
  /** @type {unknown[]} */
  let renderedTableInputs = [];
  /** @type {unknown[]} */
  let renderedEvidenceInputs = [];

  /**
   * Phones ("Back to lines" in the evidence panel): back to the line's card, or to the lines
   * heading when the filter now hides it.
   * @param {number} line
   */
  function returnToLine(line) {
    const target = tableRows.get(line)?.button ?? requireElement("#results-lines-heading", container);
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }

  /** @param {number} line */
  function selectLine(line) {
    ui.update({ selectedLine: line });
    // Focus moves to the evidence (scrolling to it when the aside is stacked below the table).
    document.getElementById("evidence-heading")?.focus();
  }

  /**
   * @param {Results} results
   * @param {string} filter
   */
  function renderTable(results, filter) {
    tableRows.clear();
    const chip = FILTER_CHIPS.find((candidate) => candidate.filter === filter) ?? FILTER_CHIPS[0];
    const visibleLines = sortLinesForTable(results.lines).filter((line) => chip.includes(line.rating));
    emptyFilterMessage.hidden = visibleLines.length > 0;
    tableBody.replaceChildren(
      ...visibleLines.map((line) => {
        const button = createElement("button", {
          className: "line-button",
          text: line.description,
          attributes: { type: "button", "aria-controls": "evidence-panel", "aria-pressed": "false", "data-line": line.line },
          listeners: { click: () => selectLine(line.line) },
        });
        const isRated = line.bottomCents !== null && line.topCents !== null;
        const row = createElement("tr", { attributes: { "data-rating": line.rating, "data-line": line.line } }, [
          createElement("th", { className: "num line-table__number", attributes: { scope: "row" } }, [
            createElement("span", { className: "line-table__card-label", text: "Line " }),
            String(line.line),
          ]),
          createElement("td", { className: "line-table__item" }, [button]),
          createElement("td", { className: "num is-number line-table__qty", text: String(line.qty) }),
          createElement("td", { className: "num is-number is-strong line-table__bid" }, [
            formatRandFromCents(line.bidUnitCents),
            createElement("span", { className: "line-table__card-label", text: " bid unit price" }),
          ]),
          createElement("td", {
            className: "num is-number is-muted line-table__range",
            text: isRated ? `${formatRandFromCents(/** @type {number} */ (line.bottomCents))} – ${formatRandFromCents(/** @type {number} */ (line.topCents))}` : "—",
          }),
          createElement("td", { className: "num is-number is-strong line-table__above", text: describePercentAbove(line) }),
          createElement("td", { className: "line-table__rating" }, [createRatingChip(line.rating)]),
        ]);
        tableRows.set(line.line, { row, button });
        return row;
      }),
    );
  }

  return (state, uiState) => {
    placeAgentPanel(uiState.activeView);
    const results = state.results;
    if (!results) return;
    const tender = state.tender;
    const totals = results.totals;

    // Strip
    const bidderName = `${tender?.bidderName ?? "Bidder not named"}${uiState.scheduleSource === "sample" ? " (fictional)" : ""}`;
    stripBid.replaceChildren(createElement("strong", { text: tender?.tenderNumber ?? "" }), ` · ${bidderName}`);
    const usedCount = results.supplierStatuses.filter((supplierStatus) => supplierStatus.status === "used").length;
    const supplierCount = results.supplierStatuses.length;
    stripSuppliers.textContent =
      usedCount === supplierCount ? `${usedCount} of ${supplierCount} market suppliers replied` : `${usedCount} of ${supplierCount} market suppliers used`;
    stripRules.textContent = `Rules: ${results.settingsChanges.length > 0 ? "adjusted" : "defaults"} `;
    stripFingerprint.textContent = state.fingerprint?.shortCode ?? "Recalculating…";

    // Band
    bandHeading.textContent = describeVerdictHeadline(results);
    const bidTotalText = formatRandFromCents(totals.bidTotalCents);
    if (totals.linesAboveRange > 0) {
      bandSubline.replaceChildren(
        createElement("strong", { className: "results-band__amount-above num", text: formatRandFromCents(totals.amountAboveCents) }),
        " above the fair range, ",
        createElement("strong", { className: "results-band__percent-of-bid num", text: formatAmountAbovePercentOfBidTotal(totals) }),
        " of the ",
        createElement("strong", { className: "results-band__figure num", text: bidTotalText }),
        " bid",
      );
    } else {
      bandSubline.replaceChildren("Bid total ", createElement("strong", { className: "results-band__figure num", text: bidTotalText }), ", incl. VAT, delivered");
    }
    const hasLinesToExplain = totals.linesAboveRange > 0;
    draftRequestButton.hidden = !hasLinesToExplain;
    draftRequestButton.textContent = state.reportDraft === null ? "Draft clarification request" : "View clarification request";
    evidenceReportButton.className = hasLinesToExplain ? "button button--secondary button--secondary-on-dark" : "button button--primary results-band__primary";

    // Notices
    staleNotice.hidden = !state.resultsAreStale;
    staleNotice.textContent = state.resultsAreStale ? "Your change is recorded. The fair ranges below are being recalculated." : "";
    const changeTexts = describeChangesFromPolicy(state);
    changesNotice.hidden = changeTexts.length === 0;
    if (changesList.dataset.rendered !== JSON.stringify(changeTexts)) {
      changesList.dataset.rendered = JSON.stringify(changeTexts);
      changesList.replaceChildren(...changeTexts.map((text) => createElement("li", { text })));
    }

    // Filters and table
    for (const { filter, includes } of FILTER_CHIPS) {
      const { button, count } = /** @type {{button: HTMLButtonElement, count: HTMLElement}} */ (filterChipElements.get(filter));
      count.textContent = String(results.lines.filter((line) => includes(line.rating)).length);
      button.setAttribute("aria-pressed", String(uiState.resultsFilter === filter));
    }
    tableCaption.textContent = `Bid lines for ${describeBidForHeading(state, uiState)}, lines needing an explanation first`;
    pricesNote.textContent = `Unit prices incl. VAT, delivered to ${tender?.deliveryTown ?? "the delivery town"}.`;

    const tableInputs = [results, uiState.resultsFilter];
    if (tableInputs.some((input, index) => input !== renderedTableInputs[index])) {
      renderedTableInputs = tableInputs;
      renderTable(results, uiState.resultsFilter);
    }
    for (const [line, { row, button }] of tableRows) {
      const isSelected = line === uiState.selectedLine;
      row.classList.toggle("is-selected", isSelected);
      button.setAttribute("aria-pressed", String(isSelected));
    }

    const evidenceInputs = [results, uiState.selectedLine, state.excludedMatches, state.receipts, state.suppliers, state.settings];
    if (evidenceInputs.some((input, index) => input !== renderedEvidenceInputs[index])) {
      renderedEvidenceInputs = evidenceInputs;
      renderEvidencePanel(evidencePanel, state, uiState.selectedLine, { store, requestRecalculation, returnToLine });
    }

    suggestedQuestions.update(results, uiState.activeView === "results");
  };
}

/**
 * The chat's visible heading on results, and suggested-question buttons under the
 * conversation (just above the chat box). Say it once: on results the heading also names the
 * chat box, and index.html's own "Ask about this bid" label is hidden (results.css).
 * A button sends its question through the runtime's own Send, so nothing is left unsent in the
 * chat box (an unsent text blocks the page's own turns, js/agent/turns.js). Text the visitor
 * has typed is never overwritten, and nothing is sent while the agent is still answering: the
 * button focuses the chat box instead.
 * @param {HTMLElement} agentPanel
 * @returns {{update: (results: Results, isVisible: boolean) => void}}
 */
function mountSuggestedQuestions(agentPanel) {
  const heading = createElement("h2", { className: "chat-heading", text: "Ask about this bid", attributes: { id: CHAT_HEADING_ID } });
  const list = createElement("div", { className: "chat-suggestions", attributes: { role: "group", "aria-label": "Suggested questions" } });
  requireElement(".agent-panel__chat-label", agentPanel).before(heading);
  const chatSlot = requireElement('[data-ns-slot="chat"]', agentPanel);
  let renderedQuestionsKey = "";

  /**
   * Keeps the suggestions between the conversation and the chat box (the runtime fills the
   * chat slot after boot), and names the chat box with the heading while results show.
   * @param {boolean} isVisible
   */
  function placeSuggestionsAndNameChatBox(isVisible) {
    const inputBar = chatSlot.querySelector(".ns-inputbar");
    if (inputBar && list.nextElementSibling !== inputBar) inputBar.before(list);
    else if (!inputBar && list.parentElement !== chatSlot.parentElement) chatSlot.after(list);
    const input = document.getElementById("ns-input");
    if (!input) return;
    if (isVisible) input.setAttribute("aria-labelledby", CHAT_HEADING_ID);
    else input.removeAttribute("aria-labelledby");
  }

  /** @param {string} question */
  function askQuestion(question) {
    const input = /** @type {HTMLInputElement} */ (requireElement("#ns-input"));
    const agentIsAnswering = document.querySelector('.ns-inputbar[data-turn-active="true"]') !== null || input.disabled;
    if (input.value.trim() !== "" || agentIsAnswering) {
      input.focus();
      return;
    }
    input.value = question;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    requireElement("#ns-send").click();
    input.focus();
  }

  return {
    update(results, isVisible) {
      list.hidden = !isVisible;
      heading.hidden = !isVisible;
      placeSuggestionsAndNameChatBox(isVisible);
      const topFlaggedLine = sortLinesForTable(results.lines).find((line) => line.rating === "significantly_above" || line.rating === "above_range");
      const firstNotCheckedLine = results.lines.find((line) => line.rating === "not_checked");
      const questions = [
        topFlaggedLine ? `Why is line ${topFlaggedLine.line} flagged?` : null,
        "Summarise for the minutes",
        firstNotCheckedLine ? `Why was line ${firstNotCheckedLine.line} not checked?` : null,
      ].filter((question) => question !== null);
      const questionsKey = questions.join("\n");
      if (questionsKey === renderedQuestionsKey) return;
      renderedQuestionsKey = questionsKey;
      list.replaceChildren(
        ...questions.map((question) =>
          createElement("button", { className: "chat-suggestion", text: question, attributes: { type: "button" }, listeners: { click: () => askQuestion(question) } }),
        ),
      );
    },
  };
}

/**
 * @param {RatedLine} line
 * @returns {string}
 */
function describePercentAbove(line) {
  if (line.percentAbove === null) return "—";
  return `+${formatPercentAboveTopOfRange(line.percentAbove)}`;
}

/**
 * Every change from policy and every exclusion, as printed on the report.
 * @param {TenderLensState} state
 * @returns {string[]}
 */
function describeChangesFromPolicy(state) {
  const results = /** @type {Results} */ (state.results);
  const supplierName = (/** @type {string} */ supplierId) => state.suppliers.find((supplier) => supplier.id === supplierId)?.name ?? supplierId;
  return [
    ...results.settingsChanges.map(
      (change) =>
        `${SETTING_LABELS[change.setting] ?? change.setting} changed from ${formatSettingValue(change.setting, change.policyValue)} to ${formatSettingValue(
          change.setting,
          change.settingValue,
        )}. Reason: ${change.reason}`,
    ),
    ...state.suppliers.filter((supplier) => !supplier.included).map((supplier) => `${supplier.name} left out. Reason: ${supplier.excludeReason}`),
    ...results.supplierStatuses
      .filter((supplierStatus) => supplierStatus.status === "declined")
      .map((supplierStatus) => `${supplierName(supplierStatus.supplierId)} declined on the permission card, not asked.`),
    ...state.excludedMatches.map(
      (excludedMatch) => `Line ${excludedMatch.line}: ${supplierName(excludedMatch.supplierId)}'s match ${excludedMatch.sku} excluded. Reason: ${excludedMatch.reason}`,
    ),
    ...results.staleExcludedMatches.map(
      (staleMatch) =>
        `Line ${staleMatch.line}: the excluded match ${staleMatch.sku} from ${supplierName(staleMatch.supplierId)} no longer applies, because that market supplier now returns ${
          staleMatch.returnedSku ?? "no product"
        }. That product stays in the range.`,
    ),
  ];
}

/**
 * @param {HTMLElement} panel
 * @param {TenderLensState} state
 * @param {number | null} selectedLine
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'> & {returnToLine: (line: number) => void}} actions
 */
function renderEvidencePanel(panel, state, selectedLine, actions) {
  const results = /** @type {Results} */ (state.results);
  const line = results.lines.find((candidate) => candidate.line === selectedLine);
  if (!line) {
    panel.dataset.rating = "none";
    panel.replaceChildren(
      createElement("h2", { className: "evidence__title", attributes: { id: "evidence-heading", tabindex: "-1" } }, [
        createElement("span", { className: "evidence__eyebrow", text: "Evidence" }),
      ]),
      createElement("p", { className: "evidence__verdict-text", text: "Select a line to see each market supplier's matched product and the numbers behind its rating." }),
    );
    return;
  }
  panel.dataset.rating = line.rating;

  const heading = createElement("h2", { className: "evidence__title", attributes: { id: "evidence-heading", tabindex: "-1" } }, [
    createElement("span", { className: "evidence__eyebrow", text: `Evidence · Line ${line.line}` }),
    createElement("span", { className: "visually-hidden", text: ": " }),
    createElement("span", { className: "evidence__item", text: line.description }),
  ]);
  // Shown on phones only (results.css), where the evidence sits far below the line cards.
  const backToLinesButton = createElement("button", {
    className: "link-button evidence__back",
    attributes: { type: "button" },
    listeners: { click: () => actions.returnToLine(line.line) },
  }, [createElement("span", { text: "←", attributes: { "aria-hidden": "true" } }), "Back to lines"]);
  const header = createElement("div", { className: "evidence__header" }, [backToLinesButton, heading, createRatingChip(line.rating)]);

  if (line.rating === "not_checked") {
    panel.replaceChildren(
      header,
      createElement("p", { className: "evidence__verdict-text", text: "Fewer than 2 market suppliers had a comparable product, so this line has no fair range." }),
      createMarketPriceList(state, line, actions),
    );
    return;
  }

  const sortedDelivered = line.comparables.map((comparable) => comparable.deliveredInclVatCents).sort((first, second) => first - second);
  const allowanceBasisPoints =
    state.settings.paymentDelayAllowanceBp + state.settings.handlingAllowanceBp + (line.qty < state.settings.smallOrderBelowQuantity ? state.settings.smallOrderAllowanceBp : 0);
  /** @param {string} term @param {string} value @param {boolean} [isBid] */
  const figure = (term, value, isBid = false) => [
    createElement("dt", { className: isBid ? "is-bid" : undefined, text: term }),
    createElement("dd", { className: `num${isBid ? " is-bid" : ""}`, text: value }),
  ];
  const isAboveRange = line.rating === "significantly_above" || line.rating === "above_range";

  panel.replaceChildren(
    header,
    createMarketPriceList(state, line, actions),
    createElement("dl", { className: "evidence-figures" }, [
      ...figure("Lowest", formatRandFromCents(/** @type {number} */ (line.bottomCents))),
      ...figure("Median", sortedDelivered.length >= 2 ? formatRandFromCents(medianCents(sortedDelivered)) : "—"),
      ...figure(`Top of fair range (median + ${formatPercentFromBasisPoints(allowanceBasisPoints)}%)`, formatRandFromCents(/** @type {number} */ (line.topCents))),
      ...figure("Bid", `${formatRandFromCents(line.bidUnitCents)}${line.percentAbove !== null ? ` · +${formatPercentAboveTopOfRange(line.percentAbove)}` : ""}`, true),
    ]),
    isAboveRange
      ? createElement("p", { className: "evidence__verdict" }, [
          createElement("strong", { className: "num", text: `${formatRandFromCents(/** @type {number} */ (line.amountAboveCents))} over` }),
          ` across ${line.qty} units`,
        ])
      : null,
    createExcludeMatchControls(state, line, actions),
  );
}

/**
 * "Market prices, delivered": one row per market supplier, from its receipt for this line.
 * @param {TenderLensState} state
 * @param {RatedLine} line
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'>} actions
 */
function createMarketPriceList(state, line, actions) {
  return createElement("div", { className: "market-prices" }, [
    createElement("p", { className: "results-mono-label", text: "Market prices, delivered" }),
    createElement(
      "ul",
      { className: "market-prices__list", attributes: { "aria-label": `Market supplier prices for line ${line.line}` } },
      state.suppliers.map((supplier) => createMarketPriceRow(state, line, supplier, actions)),
    ),
  ]);
}

/**
 * @param {TenderLensState} state
 * @param {RatedLine} line
 * @param {import("../state.js").Supplier} supplier
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'>} actions
 */
function createMarketPriceRow(state, line, supplier, { store, requestRecalculation }) {
  const results = /** @type {Results} */ (state.results);
  const supplierName = createElement("span", { className: "market-prices__supplier", text: supplier.name });
  const usedStatus = results.supplierStatuses.find((supplierStatus) => supplierStatus.supplierId === supplier.id);
  const item = state.receipts[supplier.origin]?.items.find((receiptItem) => receiptItem.line === line.line);
  /** @param {string} detail */
  const mutedRow = (detail) =>
    createElement("li", { className: "market-prices__row is-muted" }, [
      createElement("span", { className: "market-prices__product" }, [supplierName, createElement("span", { className: "market-prices__detail", text: detail })]),
      createElement("span", { className: "market-prices__price num", text: "—" }),
    ]);

  if (usedStatus?.status !== "used") return mutedRow(describeMarketSupplierStatus(supplier, state, null).text);
  if (!item || item.match === "none" || item.sku === null) return mutedRow("No comparable product");

  const excludedMatch = state.excludedMatches.find((candidate) => candidate.line === line.line && candidate.supplierId === supplier.id && candidate.sku === item.sku);
  const product = createElement("span", { className: "market-prices__product" }, [
    supplierName,
    createElement("span", { className: "market-prices__detail" }, [
      item.productName ?? "",
      " ",
      createElement("span", { className: "market-prices__sku num", text: item.sku }),
    ]),
  ]);
  const price = createElement("span", { className: "market-prices__price num", text: formatRandFromCents(/** @type {number} */ (item.deliveredInclVatCents)) });
  const matchTag = createElement("span", { className: "match-tag", text: item.match === "exact" ? "Exact" : "Close", attributes: { "data-match": item.match } });

  if (excludedMatch) {
    return createElement("li", { className: "market-prices__row is-excluded" }, [
      product,
      createElement("span", { className: "market-prices__figures" }, [price]),
      createElement("span", { className: "market-prices__excluded" }, [
        createElement("span", { text: `Excluded. Reason: ${excludedMatch.reason}` }),
        " ",
        createElement("button", {
          className: "link-button",
          text: "Use this match again",
          attributes: { type: "button" },
          listeners: {
            click: () => {
              store.removeExcludedMatch(line.line, supplier.id);
              requestRecalculation("excluded_match");
              document.getElementById("evidence-heading")?.focus();
            },
          },
        }),
      ]),
    ]);
  }
  return createElement("li", { className: "market-prices__row" }, [product, createElement("span", { className: "market-prices__figures" }, [matchTag, price])]);
}

/**
 * "Exclude a match" link and its form: pick one market supplier's match for this line and
 * give a reason. The exclusion is recorded in the store and printed on the report.
 * @param {TenderLensState} state
 * @param {RatedLine} line
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'>} actions
 */
function createExcludeMatchControls(state, line, { store, requestRecalculation }) {
  if (line.comparables.length === 0) return null;
  const formId = `exclude-match-form-${line.line}`;
  const reasonId = `${formId}-reason`;
  const errorText = createElement("p", { className: "field-error", attributes: { id: `${formId}-error` } });
  errorText.hidden = true;
  const reasonInput = /** @type {HTMLTextAreaElement} */ (
    createElement("textarea", { className: "text-input text-input--reason", attributes: { id: reasonId, rows: "2", maxlength: "500", "aria-required": "true", "aria-describedby": `${formId}-error` } })
  );
  const supplierName = (/** @type {string} */ supplierId) => state.suppliers.find((supplier) => supplier.id === supplierId)?.name ?? supplierId;
  const choices = line.comparables.map((comparable, index) => {
    const radioId = `${formId}-choice-${index}`;
    const radio = /** @type {HTMLInputElement} */ (createElement("input", { attributes: { id: radioId, type: "radio", name: `${formId}-choice`, value: comparable.supplierId } }));
    return {
      comparable,
      radio,
      element: createElement("label", { className: "checkbox-row", attributes: { for: radioId } }, [
        radio,
        createElement("span", { text: `${supplierName(comparable.supplierId)} — ${comparable.productName} (${comparable.sku})` }),
      ]),
    };
  });

  const toggleButton = createElement("button", {
    className: "link-button evidence__exclude-link",
    text: "Exclude a match",
    attributes: { type: "button", "aria-expanded": "false", "aria-controls": formId },
  });
  const form = createElement(
    "form",
    {
      className: "exclude-form",
      attributes: { id: formId, novalidate: true },
      listeners: {
        submit: (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
          const chosen = choices.find((choice) => choice.radio.checked);
          const reason = reasonInput.value.trim();
          const problem = !chosen ? "Choose the match to exclude." : reason === "" ? "Give a reason; it is printed on the report." : "";
          errorText.textContent = problem;
          errorText.hidden = problem === "";
          if (problem || !chosen) return;
          store.addExcludedMatch({ line: line.line, supplierId: chosen.comparable.supplierId, sku: chosen.comparable.sku, reason });
          requestRecalculation("excluded_match");
          document.getElementById("evidence-heading")?.focus();
        },
      },
    },
    [
      createElement("fieldset", { className: "exclude-form__choices" }, [
        createElement("legend", { className: "field-label", text: "Which market supplier's match should be left out of this line's range?" }),
        ...choices.map((choice) => choice.element),
      ]),
      createElement("label", { className: "field-label", attributes: { for: reasonId } }, [
        "Reason ",
        createElement("span", { className: "required-mark", text: "*", attributes: { "aria-hidden": "true" } }),
      ]),
      reasonInput,
      createElement("p", { className: "field-help", text: "Printed on the report and recorded in the fingerprint." }),
      errorText,
      createElement("div", { className: "button-row" }, [
        // Secondary: the verdict band holds the one primary action on this screen.
        createElement("button", { className: "button button--secondary", text: "Exclude this match", attributes: { type: "submit" } }),
        createElement("button", {
          className: "link-button",
          text: "Cancel",
          attributes: { type: "button" },
          listeners: {
            click: () => {
              form.hidden = true;
              toggleButton.setAttribute("aria-expanded", "false");
              toggleButton.focus();
            },
          },
        }),
      ]),
    ],
  );
  form.hidden = true;
  toggleButton.addEventListener("click", () => {
    const opening = form.hidden;
    form.hidden = !opening;
    toggleButton.setAttribute("aria-expanded", String(opening));
    if (opening) choices[0]?.radio.focus();
  });
  return createElement("div", { className: "evidence__actions" }, [toggleButton, form]);
}
