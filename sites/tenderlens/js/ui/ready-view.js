// @ts-check
/**
 * "Ready to check" (DESIGN.md screen 2, docs/design/screens/v2-02-ready-to-check.html): shown
 * after a bid file is read or the sample is chosen. The details read from the file (with
 * inline inputs for any the file left out), "Wrong file? Choose another", the market
 * suppliers to ask, the collapsible fair-range rules and the gold "Check prices" button.
 *
 * openRulesEditor() brings the same view up from results with the rules row open; while
 * results exist, rule and supplier changes recalculate them (commitDraftsToStore →
 * requestRecalculation), the title reads "Adjust the rules", "Wrong file?" is hidden and
 * "Back to results" replaces "Check prices".
 */

import {
  ALLOWANCE_FIELDS,
  commitDraftsToStore,
  createProblemChecklist,
  createScheduleUploadControls,
  createStartPanel,
  listRuleAndSupplierProblems,
  parsePercentToBasisPoints,
  settingDraftFor,
  supplierDraftFor,
} from "./check.js";
import { createElement, formatPercentFromBasisPoints, formatRandFromCents } from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").UiLocalState} UiLocalState */
/** @typedef {import("./shell.js").ViewUpdater} ViewUpdater */
/** @typedef {import("./shell.js").TenderDraft} TenderDraft */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Supplier} Supplier */
/** @typedef {import("../state.js").SettingField} SettingField */
/** @typedef {import("../csv.js").RequiredTenderFieldName} RequiredTenderFieldName */

/**
 * The required tender details, in the order the summary shows them.
 * @type {ReadonlyArray<{fileFieldName: RequiredTenderFieldName, draftKey: 'tenderNumber' | 'deliveryTown' | 'bidderName', term: string, inputLabel: string, isNumber: boolean}>}
 */
const REQUIRED_TENDER_DETAILS = [
  { fileFieldName: "tender_number", draftKey: "tenderNumber", term: "Tender", inputLabel: "Tender number", isNumber: true },
  { fileFieldName: "delivery_town", draftKey: "deliveryTown", term: "Delivery town", inputLabel: "Delivery town", isNumber: false },
  { fileFieldName: "bidder_name", draftKey: "bidderName", term: "Bidder", inputLabel: "Bidder name", isNumber: false },
];

/** Short rule names for the collapsed rules row ("Small orders +10% under 20 units"). */
const RULE_SUMMARY_TEXT = /** @type {Readonly<Record<string, (percentText: string, state: TenderLensState) => string>>} */ ({
  paymentDelayAllowanceBp: (percentText) => `Payment delay ${percentText}%`,
  handlingAllowanceBp: (percentText) => `Handling ${percentText}%`,
  smallOrderAllowanceBp: (percentText, state) => `Small orders +${percentText}% under ${state.settings.smallOrderBelowQuantity} units`,
  significantlyAboveThresholdBp: (percentText) => `Significant from ${percentText}%`,
});

const RULES_PANEL_ID = "ready-rules-panel";

/** Set by mountReadyView: opens the rules row and focuses its first field. */
/** @type {null | (() => void)} */
let expandRulesRowAndFocus = null;

/**
 * Shows "Ready to check" with the fair-range rules row expanded (from results' "Adjust
 * allowances"). With results on screen it offers "Back to results" and recalculates on change.
 * @param {UiContext} context
 */
export function openRulesEditor(context) {
  if (!expandRulesRowAndFocus) throw new Error("openRulesEditor: mountReadyView has not run yet.");
  context.showView("ready", { moveFocus: false });
  expandRulesRowAndFocus();
}

/**
 * A labelled one-line reason input that appears when a change needs one (printed on the report).
 * @param {{id: string, labelText: string, onInput: (value: string) => void, onCommit: () => void}} options
 */
function createReasonField({ id, labelText, onInput, onCommit }) {
  const input = /** @type {HTMLInputElement} */ (
    createElement("input", {
      className: "text-input ready-reason__input",
      attributes: { id, type: "text", autocomplete: "off", "aria-required": "true", maxlength: "500" },
      listeners: { input: () => onInput(input.value), change: onCommit },
    })
  );
  const element = createElement("div", { className: "ready-reason" }, [
    createElement("label", { className: "field-label", attributes: { for: id } }, [
      labelText,
      " ",
      createElement("span", { className: "required-mark", text: "*", attributes: { "aria-hidden": "true" } }),
    ]),
    input,
  ]);
  return { element, input };
}

/**
 * Keeps an input showing its draft without overwriting what the user is typing.
 * @param {HTMLInputElement} input
 * @param {string} draftValue
 */
function syncInputValue(input, draftValue) {
  if (document.activeElement !== input && input.value !== draftValue) input.value = draftValue;
}

/**
 * @param {HTMLElement} container `#view-ready`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountReadyView(container, context) {
  const { store, ui, showView } = context;

  // ---- Read from the bid file ----
  /** @type {Map<string, {valueElement: HTMLElement, input: HTMLInputElement, valueWrapper: HTMLElement, inputWrapper: HTMLElement, termText: HTMLElement, inputLabelElement: HTMLElement}>} */
  const tenderDetailControls = new Map();
  const tenderDetailItems = REQUIRED_TENDER_DETAILS.map(({ draftKey, term, inputLabel, isNumber }) => {
    const inputId = `ready-${draftKey}`;
    const input = /** @type {HTMLInputElement} */ (
      createElement("input", {
        className: isNumber ? "text-input ready-summary__input num" : "text-input ready-summary__input",
        attributes: { id: inputId, type: "text", autocomplete: "off", required: true },
        listeners: {
          input: () => {
            const uiState = ui.get();
            ui.update({ tenderDraft: { ...uiState.tenderDraft, [draftKey]: input.value } });
          },
        },
      })
    );
    const termText = createElement("span", { text: term });
    const valueElement = createElement("span", { className: isNumber ? "ready-summary__value ready-summary__value--code num" : "ready-summary__value" });
    const valueWrapper = createElement("dd", {}, [valueElement]);
    const inputWrapper = createElement("dd", {}, [input]);
    const inputLabelElement = createElement("label", { attributes: { for: inputId } }, [
      inputLabel,
      " ",
      createElement("span", { className: "required-mark", text: "*", attributes: { "aria-hidden": "true" } }),
    ]);
    tenderDetailControls.set(draftKey, { valueElement, input, valueWrapper, inputWrapper, termText, inputLabelElement });
    return createElement("div", { className: "ready-summary__item", attributes: { "data-detail": draftKey } }, [
      createElement("dt", {}, [termText, inputLabelElement]),
      valueWrapper,
      inputWrapper,
    ]);
  });
  const lineCountValue = createElement("span", { className: "ready-summary__value num" });
  const bidTotalValue = createElement("span", { className: "ready-summary__value num" });
  const summaryTitle = createElement("p", { className: "ready-summary__title", attributes: { id: "ready-summary-title" } });
  const summary = createElement("div", { className: "ready-summary", attributes: { id: "ready-summary", role: "group", "aria-labelledby": "ready-summary-title" } }, [
    summaryTitle,
    createElement("dl", { className: "ready-summary__grid" }, [
      ...tenderDetailItems,
      createElement("div", { className: "ready-summary__item" }, [createElement("dt", { text: "Lines" }), createElement("dd", {}, [lineCountValue])]),
      createElement("div", { className: "ready-summary__item" }, [
        createElement("dt", {}, ["Bid total", createElement("span", { className: "visually-hidden", text: " (incl. VAT, delivered)" })]),
        createElement("dd", {}, [bidTotalValue]),
      ]),
    ]),
  ]);

  const upload = createScheduleUploadControls(context, "ready", {
    labelText: "Wrong file? Choose another",
    // A new file after an earlier run starts a new check, which may change the view.
    onScheduleLoaded: () => {
      if (ui.get().activeView !== "ready") showView("ready", { moveFocus: false });
    },
  });
  upload.label.className = "ready-band__file-link";
  upload.fileInput.className = "visually-hidden";
  upload.label.append(upload.fileInput);

  const pageTitle = createElement("h1", { className: "ready-band__title", attributes: { id: "ready-heading", tabindex: "-1" } });
  const band = createElement("section", { className: "ready-band", attributes: { "aria-labelledby": "ready-heading" } }, [
    createElement("div", { className: "ready-container ready-band__inner" }, [
      pageTitle,
      summary,
      upload.label,
      upload.errors,
    ]),
  ]);

  // ---- Market suppliers to ask ----
  const supplierList = createElement("ul", { className: "ready-suppliers__list" });
  /** @type {Map<string, {checkbox: HTMLInputElement, reason: ReturnType<typeof createReasonField>}>} */
  const supplierControls = new Map();
  let renderedSupplierKey = "";
  const suppliersFieldset = createElement("fieldset", { className: "ready-suppliers" }, [
    createElement("legend", { className: "ready-section-heading" }, [
      createElement("h2", { className: "ready-section-heading__title" }, [
        "Market suppliers to ask ",
        createElement("span", { className: "ready-section-heading__fictional", text: "(fictional)" }),
      ]),
      createElement("span", { className: "ready-section-heading__tag", text: "Set by your municipality" }),
    ]),
    supplierList,
  ]);

  /** @param {Supplier} supplier */
  function createSupplierRow(supplier) {
    const checkboxId = `check-market-supplier-${supplier.id}`;
    const updateDraft = (/** @type {Partial<{included: boolean, reason: string}>} */ changes) => {
      const uiState = ui.get();
      const latestSupplier = store.getState().suppliers.find((candidate) => candidate.id === supplier.id) ?? supplier;
      ui.update({ supplierDrafts: { ...uiState.supplierDrafts, [supplier.id]: { ...supplierDraftFor(uiState, latestSupplier), ...changes } } });
    };
    const checkbox = /** @type {HTMLInputElement} */ (
      createElement("input", {
        attributes: { id: checkboxId, type: "checkbox", "data-market-supplier-id": supplier.id },
        listeners: {
          change: () => {
            updateDraft({ included: checkbox.checked });
            commitDraftsToStore(context);
          },
        },
      })
    );
    const reason = createReasonField({
      id: `${checkboxId}-reason`,
      labelText: `Reason for leaving out ${supplier.name}`,
      onInput: (value) => updateDraft({ reason: value }),
      onCommit: () => commitDraftsToStore(context),
    });
    supplierControls.set(supplier.id, { checkbox, reason });
    return createElement("li", { className: "ready-suppliers__item" }, [
      createElement("label", { className: "ready-suppliers__row", attributes: { for: checkboxId } }, [checkbox, createElement("span", { text: supplier.name })]),
      reason.element,
    ]);
  }

  // ---- Fair-range rules ----
  const rulesStateText = createElement("span", { className: "ready-rules__state" });
  const rulesToggle = /** @type {HTMLButtonElement} */ (
    createElement(
      "button",
      {
        className: "ready-rules__toggle",
        attributes: { type: "button", id: "ready-rules-toggle", "aria-expanded": "false", "aria-controls": RULES_PANEL_ID },
        listeners: { click: () => setRulesExpanded(rulesToggle.getAttribute("aria-expanded") !== "true") },
      },
      [
        createElement("span", { className: "ready-rules__label", text: "Fair-range rules" }),
        createElement("span", { className: "ready-rules__state-row" }, [rulesStateText, createElement("span", { className: "ready-rules__chevron", attributes: { "aria-hidden": "true" } })]),
      ],
    )
  );
  const rulesHeading = createElement("h2", { className: "ready-rules__heading" }, [rulesToggle]);
  const rulesSummaryText = createElement("p", { className: "ready-rules__summary" });

  /** @type {Array<{field: SettingField, input: HTMLInputElement, unit: HTMLElement, error: HTMLElement, reason: ReturnType<typeof createReasonField>}>} */
  const allowanceControls = ALLOWANCE_FIELDS.map(({ field }) => {
    const inputId = `check-allowance-${field}`;
    const updateDraft = (/** @type {Partial<{text: string, reason: string}>} */ changes) => {
      const uiState = ui.get();
      const current = settingDraftFor(uiState, store.getState(), field);
      ui.update({ settingDrafts: { ...uiState.settingDrafts, [field]: { ...current, ...changes } } });
    };
    const input = /** @type {HTMLInputElement} */ (
      createElement("input", {
        className: "text-input text-input--percent num",
        attributes: { id: inputId, type: "text", inputmode: "decimal", autocomplete: "off", "aria-describedby": `${inputId}-unit ${inputId}-error` },
        listeners: { input: () => updateDraft({ text: input.value }), change: () => commitDraftsToStore(context) },
      })
    );
    const unit = createElement("span", { className: "ready-rule__unit", attributes: { id: `${inputId}-unit` } });
    const error = createElement("p", { className: "field-error", text: "Enter a percentage, for example 10 or 12.5.", attributes: { id: `${inputId}-error` } });
    const reason = createReasonField({
      id: `${inputId}-reason`,
      labelText: "Reason for the change",
      onInput: (value) => updateDraft({ reason: value }),
      onCommit: () => commitDraftsToStore(context),
    });
    return { field, input, unit, error, reason };
  });
  const rulesPanel = createElement(
    "div",
    { className: "ready-rules__panel", attributes: { id: RULES_PANEL_ID, hidden: true } },
    allowanceControls.map(({ field, input, unit, error, reason }) => {
      const { label } = /** @type {(typeof ALLOWANCE_FIELDS)[number]} */ (ALLOWANCE_FIELDS.find((candidate) => candidate.field === field));
      return createElement("div", { className: "ready-rule" }, [
        createElement("label", { className: "field-label", text: label, attributes: { for: input.id } }),
        createElement("div", { className: "ready-rule__input-row" }, [input, unit]),
        error,
        reason.element,
      ]);
    }),
  );
  const rulesBox = createElement("div", { className: "ready-rules" }, [rulesHeading, rulesSummaryText, rulesPanel]);

  /** @param {boolean} expanded */
  function setRulesExpanded(expanded) {
    rulesToggle.setAttribute("aria-expanded", String(expanded));
    rulesPanel.hidden = !expanded;
    rulesSummaryText.hidden = expanded;
  }
  expandRulesRowAndFocus = () => {
    setRulesExpanded(true);
    const firstRuleInput = allowanceControls[0].input;
    firstRuleInput.focus({ preventScroll: true });
    rulesBox.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  // ---- Check prices / Back to results ----
  const startPanel = createStartPanel(context, "check");
  // A rule or supplier draft that can't be committed yet would leave the stored results out
  // of step with the screen, so "Back to results" waits for it (the list says what's missing).
  const backToResultsChecklist = createProblemChecklist("ready-back-to-results-checklist", "To update the results, add:");
  const backToResultsButton = /** @type {HTMLButtonElement} */ (createElement("button", {
    className: "button button--primary button--large",
    text: "Back to results",
    attributes: { type: "button", id: "ready-back-to-results-button", "aria-describedby": backToResultsChecklist.element.id },
    listeners: {
      click: () => {
        commitDraftsToStore(context);
        if (listRuleAndSupplierProblems(store.getState(), ui.get()).length > 0) return;
        showView("results");
      },
    },
  }));
  const backToResultsPanel = createElement("div", { className: "start-panel" }, [backToResultsButton, backToResultsChecklist.element]);
  upload.signedLabel.classList.add("ready-signed");

  container.replaceChildren(
    createElement("div", { className: "ready-view" }, [
      band,
      createElement("div", { className: "ready-section" }, [
        createElement("div", { className: "ready-container ready-body" }, [
          suppliersFieldset,
          createElement("div", { className: "ready-actions" }, [rulesBox, upload.signedLabel, startPanel.element, backToResultsPanel]),
        ]),
      ]),
    ]),
  );

  return (state, uiState) => {
    // Inputs for missing details only before a check has started: after that the tender is
    // in the store and part of the check record.
    const canEditTender = state.run.id === null;
    const sampleSuffix = uiState.scheduleSource === "sample" ? " (fictional)" : "";
    let askedDetailCount = 0;
    for (const { fileFieldName, draftKey } of REQUIRED_TENDER_DETAILS) {
      const controls = /** @type {NonNullable<ReturnType<typeof tenderDetailControls.get>>} */ (tenderDetailControls.get(draftKey));
      const asksForValue = canEditTender && uiState.missingTenderFields.includes(fileFieldName);
      if (asksForValue) askedDetailCount += 1;
      controls.valueWrapper.hidden = asksForValue;
      controls.inputWrapper.hidden = !asksForValue;
      controls.termText.hidden = asksForValue;
      controls.inputLabelElement.hidden = !asksForValue;
      const draftValue = uiState.tenderDraft[draftKey];
      if (asksForValue) syncInputValue(controls.input, draftValue);
      else controls.valueElement.textContent = draftValue === "" ? "Not given" : `${draftValue}${draftKey === "bidderName" ? sampleSuffix : ""}`;
    }
    summaryTitle.textContent =
      askedDetailCount === REQUIRED_TENDER_DETAILS.length
        ? "Add the tender details (not in the file)"
        : askedDetailCount > 0
          ? "Read from the bid file · add what's missing"
          : "Read from the bid file";
    const lines = state.schedule?.lines ?? [];
    lineCountValue.textContent = String(lines.length);
    bidTotalValue.textContent = formatRandFromCents(lines.reduce((total, line) => total + line.quantity * line.unitPriceInclVatCents, 0));
    upload.update(state, uiState);

    const supplierKey = state.suppliers.map((supplier) => supplier.id).join("|");
    if (supplierKey !== renderedSupplierKey) {
      renderedSupplierKey = supplierKey;
      supplierControls.clear();
      supplierList.replaceChildren(...state.suppliers.map(createSupplierRow));
    }
    for (const supplier of state.suppliers) {
      const controls = supplierControls.get(supplier.id);
      if (!controls) continue;
      const draft = supplierDraftFor(uiState, supplier);
      controls.checkbox.checked = draft.included;
      controls.reason.element.hidden = draft.included;
      syncInputValue(controls.reason.input, draft.reason);
    }

    let rulesAreAdjusted = false;
    /** @type {string[]} */
    const ruleSummaries = [];
    for (const control of allowanceControls) {
      const { field } = control;
      const draft = settingDraftFor(uiState, state, field);
      syncInputValue(control.input, draft.text);
      syncInputValue(control.reason.input, draft.reason);
      control.unit.textContent = /** @type {(typeof ALLOWANCE_FIELDS)[number]} */ (ALLOWANCE_FIELDS.find((candidate) => candidate.field === field)).unitText(state);
      const basisPoints = parsePercentToBasisPoints(draft.text);
      control.error.hidden = basisPoints !== null;
      control.input.setAttribute("aria-invalid", String(basisPoints === null));
      control.reason.element.hidden = basisPoints === null || basisPoints === state.policySettings[field];
      if (basisPoints !== state.policySettings[field]) rulesAreAdjusted = true;
      ruleSummaries.push(RULE_SUMMARY_TEXT[field](formatPercentFromBasisPoints(basisPoints ?? state.settings[field]), state));
    }
    rulesStateText.textContent = rulesAreAdjusted ? "Adjusted" : "Defaults";
    rulesSummaryText.textContent = ruleSummaries.join(" · ");

    // With results on screen this view edits them; starting another check is "Check another bid".
    const resultsExist = state.results !== null;
    pageTitle.textContent = resultsExist ? "Adjust the rules" : "Ready to check";
    upload.label.hidden = resultsExist;
    startPanel.element.hidden = resultsExist;
    if (resultsExist) upload.signedLabel.hidden = true;
    backToResultsPanel.hidden = !resultsExist;
    startPanel.update(state, uiState);
    if (resultsExist) {
      const ruleAndSupplierProblems = listRuleAndSupplierProblems(state, uiState);
      backToResultsButton.disabled = ruleAndSupplierProblems.length > 0;
      backToResultsChecklist.update(ruleAndSupplierProblems);
    }
  };
}
