// @ts-check
/**
 * Screen 3 "Results" (DESIGN.md screen 3, docs/design/screens/Main.dc.html): results header
 * with total and fingerprint, summary cards, amount above range, changes from policy,
 * filter pills, the line table and the evidence panel with "Exclude a match".
 * Everything is rendered from `state.results` (computeFairRange output); no number is
 * worked out here except the median shown in the evidence tiles.
 */

import { formatAmountAbovePercentOfBidTotal, formatPercentAboveTopOfRange, roundHalfUpDivide } from "../fair-range.js";
import { SETTING_LABELS, hostOf } from "./check.js";
import { describeMarketSupplierStatus } from "./progress.js";
import { canDraftRequest, createElement, createIcon, describeBidForHeading, dispatchUiEvent, formatPercentFromBasisPoints, formatRandFromCents, UI_EVENT_NAMES } from "./shell.js";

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
const RATING_ORDER = /** @type {LineRating[]} */ (["significantly_above", "above_range", "within_range", "not_checked"]);

/** @type {Record<ResultsFilter, {label: string, includes: (rating: LineRating) => boolean}>} */
const FILTERS = {
  all: { label: "All", includes: () => true },
  needs_explanation: { label: "Needs explanation", includes: (rating) => rating === "significantly_above" || rating === "above_range" },
  within_range: { label: "Within range", includes: (rating) => rating === "within_range" },
  not_checked: { label: "Not checked", includes: (rating) => rating === "not_checked" },
};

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
 * @param {LineRating} rating
 * @returns {HTMLElement}
 */
function createStatusBadge(rating) {
  const presentation = RATING_PRESENTATION[rating];
  return createElement("span", { className: "status-badge", text: presentation.label, attributes: { "data-tone": presentation.tone } });
}

/**
 * @param {HTMLElement} container `#view-results`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountResultsView(container, context) {
  const { store, ui, showView, startNewCheck, requestRecalculation } = context;

  // Header band. One primary next step: draft the clarification request (same as the agent
  // panel's button) and open the report. With a draft already there it just opens it; with
  // no line above the range there is nothing to draft, so "Evidence report" is the primary.
  const draftRequestButton = createElement("button", {
    className: "button button--primary",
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
    className: "button button--secondary",
    text: "Evidence report",
    attributes: { type: "button", id: "results-evidence-report-button" },
    listeners: { click: () => showView("report") },
  });
  const bandEyebrow = createElement("p", { className: "eyebrow" });
  const bandHeading = createElement("h1", { className: "page-title page-title--results" });
  const bandSubtitle = createElement("p", { className: "results-band__subtitle" });
  const bidTotal = createElement("p", { className: "results-band__figure num" });
  const checkedText = createElement("p", { className: "results-band__value" });
  const fingerprintLabel = createElement("p", { className: "results-band__label" });
  const fingerprintValue = createElement("p", { className: "results-band__value fingerprint" });
  const band = createElement("section", { className: "results-band", attributes: { "aria-labelledby": "results-heading" } }, [
    createElement("div", { className: "results-band__title" }, [bandEyebrow, bandHeading, bandSubtitle]),
    createElement("div", { className: "results-band__figures" }, [
      createElement("div", {}, [createElement("p", { className: "results-band__label", text: "Bid total (incl. VAT, delivered)" }), bidTotal]),
      createElement("div", {}, [createElement("p", { className: "results-band__label", text: "Checked" }), checkedText]),
      createElement("div", {}, [fingerprintLabel, fingerprintValue]),
    ]),
    createElement("div", { className: "button-row" }, [
      draftRequestButton,
      evidenceReportButton,
      createElement("button", { className: "button button--secondary", text: "Check another bid", attributes: { type: "button" }, listeners: { click: startNewCheck } }),
    ]),
  ]);
  bandHeading.id = "results-heading";

  const staleNotice = createElement("p", { className: "notice notice--info", attributes: { role: "status" } });

  // Summary cards
  /** @type {Map<LineRating, HTMLElement>} */
  const summaryCountElements = new Map();
  const summaryCards = createElement(
    "div",
    { className: "summary-cards" },
    RATING_ORDER.map((rating) => {
      const presentation = RATING_PRESENTATION[rating];
      const count = createElement("p", { className: "summary-card__count num" });
      summaryCountElements.set(rating, count);
      return createElement("div", { className: "summary-card", attributes: { "data-tone": presentation.tone } }, [
        createElement("p", { className: "summary-card__label" }, [createIcon(presentation.icon, 16), presentation.label]),
        count,
        createElement("p", { className: "summary-card__caption", text: presentation.caption }),
      ]);
    }),
  );

  // Amount above range
  const amountLabel = createElement("p", { className: "amount-card__label" });
  const amountValue = createElement("span", { className: "amount-card__value num" });
  const amountPercent = createElement("span", { className: "amount-card__percent" });
  const rangeExplanation = createElement("span");
  const amountCard = createElement("div", { className: "card amount-card" }, [
    createElement("div", { className: "amount-card__main" }, [amountLabel, createElement("p", { className: "amount-card__figures" }, [amountValue, amountPercent])]),
    createElement("p", { className: "amount-card__explanation" }, [
      rangeExplanation,
      " ",
      createElement("button", {
        className: "link-button",
        text: "Adjust allowances",
        attributes: { type: "button" },
        listeners: {
          click: () => {
            showView("check", { moveFocus: false });
            document.getElementById("check-step-3-heading")?.focus();
          },
        },
      }),
    ]),
  ]);

  // Changes from policy and exclusions
  const changesList = createElement("ul", { className: "changes-list" });
  const changesNotice = createElement("section", { className: "notice notice--amber", attributes: { "aria-labelledby": "results-changes-heading" } }, [
    createElement("h2", { className: "notice__title", text: "Changes from policy and exclusions (printed on the report)", attributes: { id: "results-changes-heading" } }),
    changesList,
  ]);

  // Filter pills and table
  /** @type {Map<ResultsFilter, HTMLButtonElement>} */
  const filterButtons = new Map();
  const filterGroup = createElement(
    "div",
    { className: "filter-pills", attributes: { role: "group", "aria-label": "Show lines" } },
    /** @type {ResultsFilter[]} */ (Object.keys(FILTERS)).map((filter) => {
      const button = /** @type {HTMLButtonElement} */ (
        createElement("button", {
          className: "filter-pill",
          attributes: { type: "button", "aria-pressed": "false", "data-filter": filter },
          listeners: { click: () => ui.update({ resultsFilter: filter }) },
        })
      );
      filterButtons.set(filter, button);
      return button;
    }),
  );
  const pricesCaption = createElement("p", { className: "table-card__caption" });
  const tableCaption = createElement("caption", { className: "visually-hidden" });
  const tableBody = createElement("tbody");
  const emptyFilterMessage = createElement("p", { className: "table-card__empty", text: "No lines match this filter." });
  const tableCard = createElement("div", { className: "card table-card" }, [
    createElement("div", { className: "table-card__toolbar" }, [filterGroup, pricesCaption]),
    createElement("div", { className: "table-scroll", attributes: { role: "region", "aria-labelledby": "results-table-label", tabindex: "0" } }, [
      createElement("span", { className: "visually-hidden", text: "Line ratings", attributes: { id: "results-table-label" } }),
      createElement("table", { className: "line-table" }, [
        tableCaption,
        createElement("thead", {}, [
          createElement("tr", {}, [
            createElement("th", { text: "#", attributes: { scope: "col" } }),
            createElement("th", { text: "Item (as described in bid)", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "Qty", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "Bid unit price", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "Fair range", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "vs top of range", attributes: { scope: "col" } }),
            createElement("th", { text: "Rating", attributes: { scope: "col" } }),
          ]),
        ]),
        tableBody,
      ]),
    ]),
    emptyFilterMessage,
  ]);

  const evidencePanel = createElement("section", { className: "evidence", attributes: { id: "evidence-panel", "aria-labelledby": "evidence-heading" } });

  container.replaceChildren(
    band,
    createElement("div", { className: "results-content" }, [staleNotice, summaryCards, amountCard, changesNotice, tableCard, evidencePanel]),
  );

  /** @type {Map<number, {row: HTMLElement, button: HTMLElement}>} */
  const tableRows = new Map();
  /** @type {unknown[]} */
  let renderedTableInputs = [];
  /** @type {unknown[]} */
  let renderedEvidenceInputs = [];

  /** @param {number} line */
  function selectLine(line) {
    ui.update({ selectedLine: line });
    const heading = document.getElementById("evidence-heading");
    heading?.focus();
  }

  /**
   * @param {Results} results
   * @param {ResultsFilter} filter
   */
  function renderTable(results, filter) {
    tableRows.clear();
    const visibleLines = results.lines.filter((line) => FILTERS[filter].includes(line.rating));
    emptyFilterMessage.hidden = visibleLines.length > 0;
    tableBody.replaceChildren(
      ...visibleLines.map((line) => {
        const presentation = RATING_PRESENTATION[line.rating];
        const button = createElement("button", {
          className: "line-button",
          text: line.description,
          attributes: { type: "button", "aria-controls": "evidence-panel", "aria-expanded": "false", "data-line": line.line },
          listeners: { click: () => selectLine(line.line) },
        });
        const row = createElement("tr", { attributes: { "data-tone": presentation.tone, "data-line": line.line } }, [
          createElement("td", { className: "num line-table__number", text: String(line.line) }),
          createElement("td", {}, [button]),
          createElement("td", { className: "num is-number", text: String(line.qty) }),
          createElement("td", { className: "num is-number is-strong", text: formatRandFromCents(line.bidUnitCents) }),
          createElement("td", {
            className: "num is-number is-muted",
            text: line.bottomCents === null || line.topCents === null ? "—" : `${formatRandFromCents(line.bottomCents)} – ${formatRandFromCents(line.topCents)}`,
          }),
          createElement("td", { className: "num is-number is-strong", text: describeVersusTop(line) }),
          createElement("td", {}, [createStatusBadge(line.rating)]),
        ]);
        tableRows.set(line.line, { row, button });
        return row;
      }),
    );
  }

  return (state, uiState) => {
    const results = state.results;
    if (!results) return;
    const tender = state.tender;
    const isSample = uiState.scheduleSource === "sample";

    bandEyebrow.textContent = `Tender ${tender?.tenderNumber ?? ""}${tender?.municipality ? ` · ${tender.municipality}${isSample ? " (fictional)" : ""}` : ""}`;
    bandHeading.textContent = describeBidForHeading(state, uiState);
    bandSubtitle.textContent = [tender?.tenderDescription, `${results.lines.length} lines`, `delivered to ${tender?.deliveryTown ?? "the delivery town"}`]
      .filter(Boolean)
      .join(" · ");
    bidTotal.textContent = formatRandFromCents(results.totals.bidTotalCents);
    const hasLinesToExplain = results.totals.linesAboveRange > 0;
    draftRequestButton.hidden = !hasLinesToExplain;
    draftRequestButton.textContent = state.reportDraft === null ? "Draft clarification request" : "View clarification request";
    evidenceReportButton.className = hasLinesToExplain ? "button button--secondary" : "button button--primary";
    const usedCount = results.supplierStatuses.filter((supplierStatus) => supplierStatus.status === "used").length;
    checkedText.textContent = `${uiState.resultsCheckedAtText ? `Today ${uiState.resultsCheckedAtText} · ` : ""}${usedCount} of ${results.supplierStatuses.length} market supplier agents used`;
    const changeTexts = describeChangesFromPolicy(state);
    // "Policy defaults" only when nothing (settings, suppliers, matches) differs from policy.
    const changedFromPolicy = changeTexts.length > 0;
    fingerprintLabel.textContent = `Fingerprint · ${changedFromPolicy ? "changed from policy" : "policy defaults"}`;
    fingerprintLabel.classList.toggle("is-amber", changedFromPolicy);
    fingerprintValue.textContent = state.fingerprint?.shortCode ?? "Not yet calculated";
    fingerprintValue.classList.toggle("num", state.fingerprint !== null);

    staleNotice.hidden = !state.resultsAreStale;
    staleNotice.textContent = state.resultsAreStale ? "Your change is recorded. The fair ranges below are being recalculated." : "";

    for (const rating of RATING_ORDER) {
      /** @type {HTMLElement} */ (summaryCountElements.get(rating)).textContent = String(results.totals.ratingCounts[rating]);
    }

    amountLabel.textContent = `Amount above the top of the fair range, across ${results.totals.linesAboveRange} ${results.totals.linesAboveRange === 1 ? "line" : "lines"}`;
    amountValue.textContent = formatRandFromCents(results.totals.amountAboveCents);
    amountPercent.textContent = `${formatAmountAbovePercentOfBidTotal(results.totals)} of the bid total`;
    const settings = state.settings;
    rangeExplanation.textContent = `Fair range = lowest delivered market supplier price → median delivered price + ${formatPercentFromBasisPoints(
      settings.paymentDelayAllowanceBp,
    )}% payment-delay + ${formatPercentFromBasisPoints(settings.handlingAllowanceBp)}% handling allowance (+${formatPercentFromBasisPoints(
      settings.smallOrderAllowanceBp,
    )}% under ${settings.smallOrderBelowQuantity} units).`;

    changesNotice.hidden = changeTexts.length === 0;
    if (changesList.dataset.rendered !== JSON.stringify(changeTexts)) {
      changesList.dataset.rendered = JSON.stringify(changeTexts);
      changesList.replaceChildren(...changeTexts.map((text) => createElement("li", { text })));
    }

    const counts = results.totals.ratingCounts;
    /** @type {Record<ResultsFilter, number>} */
    const filterCounts = {
      all: results.lines.length,
      needs_explanation: counts.significantly_above + counts.above_range,
      within_range: counts.within_range,
      not_checked: counts.not_checked,
    };
    for (const [filter, button] of filterButtons) {
      button.textContent = `${FILTERS[filter].label} ${filterCounts[filter]}`;
      button.setAttribute("aria-pressed", String(uiState.resultsFilter === filter));
    }
    pricesCaption.textContent = `Prices are per unit, incl. VAT, delivered to ${tender?.deliveryTown ?? "the delivery town"}`;
    tableCaption.textContent = `Line ratings for ${describeBidForHeading(state, uiState)}`;

    const tableInputs = [results, uiState.resultsFilter];
    if (tableInputs.some((input, index) => input !== renderedTableInputs[index])) {
      renderedTableInputs = tableInputs;
      renderTable(results, uiState.resultsFilter);
    }
    for (const [line, { row, button }] of tableRows) {
      const isSelected = line === uiState.selectedLine;
      row.classList.toggle("is-selected", isSelected);
      button.setAttribute("aria-expanded", String(isSelected));
    }

    const evidenceInputs = [results, uiState.selectedLine, state.excludedMatches, state.receipts, state.suppliers, state.settings];
    if (evidenceInputs.some((input, index) => input !== renderedEvidenceInputs[index])) {
      renderedEvidenceInputs = evidenceInputs;
      renderEvidencePanel(evidencePanel, state, uiState.selectedLine, { store, requestRecalculation });
    }
  };
}

/**
 * @param {RatedLine} line
 * @returns {string}
 */
function describeVersusTop(line) {
  if (line.rating === "not_checked") return "—";
  if (line.rating === "within_range") return "within";
  return `+${formatPercentAboveTopOfRange(/** @type {number} */ (line.percentAbove))}`;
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
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'>} actions
 */
function renderEvidencePanel(panel, state, selectedLine, actions) {
  const results = /** @type {Results} */ (state.results);
  const line = results.lines.find((candidate) => candidate.line === selectedLine);
  if (!line) {
    panel.dataset.tone = "none";
    panel.replaceChildren(
      createElement("h2", { className: "evidence__title", text: "Evidence", attributes: { id: "evidence-heading", tabindex: "-1" } }),
      createElement("p", { className: "field-help", text: "Choose an item in the table to see each market supplier's matched product and the numbers behind its rating." }),
    );
    return;
  }
  const presentation = RATING_PRESENTATION[line.rating];
  panel.dataset.tone = presentation.tone;

  const evidenceRows = state.suppliers.map((supplier) => createEvidenceRow(state, line, supplier, actions));
  const sortedDelivered = line.comparables.map((comparable) => comparable.deliveredInclVatCents).sort((first, second) => first - second);
  const allowanceBasisPoints =
    state.settings.paymentDelayAllowanceBp + state.settings.handlingAllowanceBp + (line.qty < state.settings.smallOrderBelowQuantity ? state.settings.smallOrderAllowanceBp : 0);
  const isRated = line.bottomCents !== null && line.topCents !== null;

  panel.replaceChildren(
    createElement("div", { className: "evidence__header" }, [
      createElement("h2", { className: "evidence__title", text: `Evidence · Line ${line.line} · ${line.description}`, attributes: { id: "evidence-heading", tabindex: "-1" } }),
      createElement("p", { className: "evidence__subtitle", text: `Qty ${line.qty} · matched by each market supplier's agent` }),
    ]),
    createElement("div", { className: "table-scroll", attributes: { role: "region", "aria-label": `Market supplier evidence for line ${line.line}`, tabindex: "0" } }, [
      createElement("table", { className: "evidence-table" }, [
        createElement("thead", {}, [
          createElement("tr", {}, [
            createElement("th", { text: "Market supplier site", attributes: { scope: "col" } }),
            createElement("th", { text: "Matched product", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "Unit (excl. VAT)", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "Delivery / unit", attributes: { scope: "col" } }),
            createElement("th", { className: "is-number", text: "Delivered incl. VAT", attributes: { scope: "col" } }),
            createElement("th", { text: "Match", attributes: { scope: "col" } }),
          ]),
        ]),
        createElement("tbody", {}, evidenceRows),
      ]),
    ]),
    createElement("div", { className: "evidence-tiles" }, [
      createEvidenceTile("Lowest delivered", isRated ? formatRandFromCents(/** @type {number} */ (line.bottomCents)) : "—"),
      createEvidenceTile("Median delivered", sortedDelivered.length >= 2 ? formatRandFromCents(medianCents(sortedDelivered)) : "—"),
      createEvidenceTile(`+ allowances (${formatPercentFromBasisPoints(allowanceBasisPoints)}%)`, isRated ? `${formatRandFromCents(/** @type {number} */ (line.topCents))} top` : "—"),
      createEvidenceTile(
        "Bid price",
        `${formatRandFromCents(line.bidUnitCents)}${line.percentAbove !== null ? ` · +${formatPercentAboveTopOfRange(line.percentAbove)}` : ""}`,
        presentation.tone,
      ),
    ]),
    createElement("p", { className: "evidence__verdict" }, describeVerdict(line)),
    createExcludeMatchControls(state, line, actions),
  );
}

/**
 * @param {string} label
 * @param {string} value
 * @param {string} [tone]
 */
function createEvidenceTile(label, value, tone = "neutral") {
  return createElement("div", { className: "evidence-tile", attributes: { "data-tone": tone } }, [
    createElement("p", { className: "evidence-tile__label", text: label }),
    createElement("p", { className: "evidence-tile__value num", text: value }),
  ]);
}

/**
 * @param {RatedLine} line
 * @returns {Array<Node | string>}
 */
function describeVerdict(line) {
  if (line.rating === "not_checked") {
    return ["Fewer than 2 market suppliers returned a comparable product for this line, so it is not rated. TenderLens never guesses a price."];
  }
  if (line.rating === "within_range") return ["The bid price is within the fair range. No action needed."];
  const perUnitAbove = line.bidUnitCents - /** @type {number} */ (line.topCents);
  return [
    "The bid price is ",
    createElement("strong", {
      text: `${formatRandFromCents(perUnitAbove)} per unit above the top of the fair range`,
    }),
    ` (${formatRandFromCents(/** @type {number} */ (line.amountAboveCents))} across ${line.qty} units). `,
    line.rating === "significantly_above" ? "Explanation required from the bidder." : "Ask the bidder for an explanation.",
  ];
}

/**
 * One market supplier's row in the evidence table, from its receipt for this line.
 * @param {TenderLensState} state
 * @param {RatedLine} line
 * @param {import("../state.js").Supplier} supplier
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'>} actions
 */
function createEvidenceRow(state, line, supplier, { store, requestRecalculation }) {
  const results = /** @type {Results} */ (state.results);
  const supplierCell = createElement("td", { className: "evidence-table__supplier" }, [
    createElement("span", { className: "is-strong", text: supplier.name }),
    createElement("span", { className: "evidence-table__host num", text: hostOf(supplier.origin) }),
  ]);
  const usedStatus = results.supplierStatuses.find((supplierStatus) => supplierStatus.supplierId === supplier.id);
  const item = state.receipts[supplier.origin]?.items.find((receiptItem) => receiptItem.line === line.line);
  const emptyCells = () => [
    createElement("td", { className: "num is-number", text: "—" }),
    createElement("td", { className: "num is-number", text: "—" }),
    createElement("td", { className: "num is-number", text: "—" }),
  ];

  if (usedStatus?.status !== "used") {
    return createElement("tr", { className: "is-muted" }, [
      supplierCell,
      createElement("td", { text: describeMarketSupplierStatus(supplier, state, null).text }),
      ...emptyCells(),
      createElement("td", { text: "Not used" }),
    ]);
  }
  if (!item || item.match === "none" || item.sku === null) {
    return createElement("tr", { className: "is-muted" }, [
      supplierCell,
      createElement("td", { text: "No comparable product" }),
      ...emptyCells(),
      createElement("td", { text: "None" }),
    ]);
  }
  const excludedMatch = state.excludedMatches.find(
    (candidate) => candidate.line === line.line && candidate.supplierId === supplier.id && candidate.sku === item.sku,
  );
  const productCell = createElement("td", {}, [
    createElement("span", { text: item.productName ?? "" }),
    createElement("span", { className: "evidence-table__sku num", text: item.sku }),
  ]);
  const priceCells = [
    createElement("td", { className: "num is-number", text: formatRandFromCents(/** @type {number} */ (item.unitPriceExclVatCents)) }),
    createElement("td", { className: "num is-number", text: item.deliveryPerUnitCents === 0 ? "Free" : formatRandFromCents(/** @type {number} */ (item.deliveryPerUnitCents)) }),
    createElement("td", { className: "num is-number is-strong", text: formatRandFromCents(/** @type {number} */ (item.deliveredInclVatCents)) }),
  ];
  if (excludedMatch) {
    return createElement("tr", { className: "is-excluded" }, [
      supplierCell,
      productCell,
      ...priceCells,
      createElement("td", {}, [
        createElement("span", { className: "evidence-table__excluded", text: `Excluded. Reason: ${excludedMatch.reason}` }),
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
  return createElement("tr", {}, [
    supplierCell,
    productCell,
    ...priceCells,
    createElement("td", { className: "evidence-table__match", text: item.match === "exact" ? "Exact" : "Close" }),
  ]);
}

/**
 * "Exclude a match" button and its form: pick one market supplier's match for this line and
 * give a reason. The exclusion is recorded in the store and printed on the report.
 * @param {TenderLensState} state
 * @param {RatedLine} line
 * @param {Pick<UiContext, 'store' | 'requestRecalculation'>} actions
 */
function createExcludeMatchControls(state, line, { store, requestRecalculation }) {
  if (line.comparables.length === 0) return createElement("div");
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
    className: "button button--secondary",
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
      createElement("p", { className: "field-help", text: "Excluded matches are printed on the report with your reason and recorded in the fingerprint." }),
      errorText,
      createElement("div", { className: "button-row" }, [
        createElement("button", { className: "button button--primary", text: "Exclude this match", attributes: { type: "submit" } }),
        createElement("button", {
          className: "button button--secondary",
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
  return createElement("div", { className: "evidence__actions" }, [createElement("div", { className: "button-row" }, [toggleButton]), form]);
}
