// @ts-check
/**
 * Screen 1 "Check a bid" (DESIGN.md screen 1, docs/design/screens/Start.dc.html) and the
 * pieces it shares with the first-visit screen: the pricing schedule loader, the step
 * section, the start panel with its checklist, and the "What happens" aside.
 *
 * Inputs the user types are kept as drafts in the UI state so the start checklist reacts
 * as they type. Drafts are committed to the store on `change` and again just before
 * `tl:start-check` fires, so the store never holds a changed setting or an excluded market
 * supplier without its reason.
 */

import { parsePricingSchedule } from "../csv.js";
import { sha256Hex } from "../fingerprint.js";
import { createElement, createIcon, dispatchUiEvent, formatPercentFromBasisPoints, formatRandFromCents, UI_EVENT_NAMES } from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").UiLocalState} UiLocalState */
/** @typedef {import("./shell.js").ViewUpdater} ViewUpdater */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Supplier} Supplier */
/** @typedef {import("../state.js").SettingField} SettingField */

export const PRIVACY_COPY =
  "Never stored on our servers. The AI model sees item lines and prices to explain them, never the bidder name or tender number.";
export const TEMPLATE_FILE_PATH = "samples/pricing_schedule_template.csv";
const SAMPLES_DIRECTORY = "samples/";
const MAXIMUM_SCHEDULE_FILE_BYTES = 2 * 1024 * 1024;
const SAMPLE_FETCH_TIMEOUT_MILLISECONDS = 10000;
const MAXIMUM_PERCENT_BASIS_POINTS = 100000;
const MINIMUM_INCLUDED_MARKET_SUPPLIERS = 2;

/** @type {ReadonlyArray<{sampleId: 'bid-a' | 'bid-b', label: string, fileName: string}>} */
export const SAMPLE_BIDS = Object.freeze([
  { sampleId: "bid-a", label: "Bid A", fileName: "bid_A_thandeka.csv" },
  { sampleId: "bid-b", label: "Bid B", fileName: "bid_B_goldline.csv" },
]);

/** @type {ReadonlyArray<{field: SettingField, label: string, unitText: (state: TenderLensState) => string, help: string}>} */
export const ALLOWANCE_FIELDS = Object.freeze([
  { field: "paymentDelayAllowanceBp", label: "Payment-delay allowance", unitText: () => "%", help: "Covers late government payment" },
  { field: "handlingAllowanceBp", label: "Handling & admin", unitText: () => "%", help: "Packing, paperwork, compliance" },
  {
    field: "smallOrderAllowanceBp",
    label: "Small-order uplift",
    unitText: (state) => `% under ${state.settings.smallOrderBelowQuantity} units`,
    help: "Small quantities cost more",
  },
  { field: "significantlyAboveThresholdBp", label: "“Significantly above” from", unitText: () => "% over top", help: "Below this: “above range”" },
]);

/** Setting names as printed in sentences ("… changed from 5% to 7%") on results, report and verify. */
export const SETTING_LABELS = /** @type {Readonly<Record<string, string>>} */ (
  Object.freeze({
    paymentDelayAllowanceBp: "Payment-delay allowance",
    handlingAllowanceBp: "Handling & admin allowance",
    smallOrderAllowanceBp: "Small-order uplift",
    smallOrderBelowQuantity: "Small-order quantity",
    significantlyAboveThresholdBp: "“Significantly above” threshold",
    vatBp: "VAT",
  })
);

/** Short descriptions per market supplier id (DESIGN.md screen 1). */
const MARKET_SUPPLIER_DESCRIPTIONS = /** @type {Record<string, string>} */ ({
  bulkline: "National wholesaler · cheap in bulk, charges delivery",
  "umzimvelo-hardware": "Local store · pricier, free local delivery",
  cartwheel: "Online retailer · mid price, delivery fees",
  "halo-hygiene": "Hygiene specialist · widest range",
});

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

/**
 * Percentage text ("10", "12.5", "7.25%") to basis points, or null when it isn't one.
 * @param {string} text
 * @returns {number | null}
 */
export function parsePercentToBasisPoints(text) {
  const match = /^\s*(\d{1,4})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!match) return null;
  const basisPoints = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return basisPoints <= MAXIMUM_PERCENT_BASIS_POINTS ? basisPoints : null;
}

/**
 * The user's draft for one allowance, or the stored value when untouched.
 * @param {UiLocalState} ui
 * @param {TenderLensState} state
 * @param {SettingField} field
 * @returns {{text: string, reason: string}}
 */
export function settingDraftFor(ui, state, field) {
  return (
    ui.settingDrafts[field] ?? {
      text: formatPercentFromBasisPoints(state.settings[field]),
      reason: state.settings.changes.find((change) => change.setting === field)?.reason ?? "",
    }
  );
}

/**
 * The user's include/exclude draft for one market supplier, or the stored choice.
 * @param {UiLocalState} ui
 * @param {Supplier} supplier
 * @returns {{included: boolean, reason: string}}
 */
export function supplierDraftFor(ui, supplier) {
  return ui.supplierDrafts[supplier.id] ?? { included: supplier.included, reason: supplier.excludeReason ?? "" };
}

/**
 * Writes valid drafts to the store (tender, allowances with reasons, market supplier
 * exclusions with reasons). Drafts that are still incomplete stay drafts.
 * @param {UiContext} context
 */
export function commitDraftsToStore({ store, ui, requestRecalculation }) {
  const uiState = ui.get();
  const draft = uiState.tenderDraft;
  const state = store.getState();
  const trimmedTender = {
    tenderNumber: draft.tenderNumber.trim(),
    deliveryTown: draft.deliveryTown.trim(),
    bidderName: draft.bidderName.trim(),
    municipality: draft.municipality.trim(),
  };
  if (trimmedTender.tenderNumber && trimmedTender.deliveryTown && trimmedTender.bidderName) {
    const current = state.tender;
    const tenderChanged =
      !current ||
      current.tenderNumber !== trimmedTender.tenderNumber ||
      current.deliveryTown !== trimmedTender.deliveryTown ||
      current.bidderName !== trimmedTender.bidderName ||
      (current.municipality ?? "") !== trimmedTender.municipality;
    if (tenderChanged) {
      store.setTender({
        tenderNumber: trimmedTender.tenderNumber,
        deliveryTown: trimmedTender.deliveryTown,
        bidderName: trimmedTender.bidderName,
        ...(trimmedTender.municipality ? { municipality: trimmedTender.municipality } : {}),
        ...(current?.tenderDescription ? { tenderDescription: current.tenderDescription } : {}),
      });
    }
  }

  let settingChanged = false;
  for (const { field } of ALLOWANCE_FIELDS) {
    const settingDraft = uiState.settingDrafts[field];
    if (!settingDraft) continue;
    const basisPoints = parsePercentToBasisPoints(settingDraft.text);
    if (basisPoints === null) continue;
    const latest = store.getState();
    const reason = settingDraft.reason.trim();
    const storedReason = latest.settings.changes.find((change) => change.setting === field)?.reason ?? "";
    if (basisPoints === latest.policySettings[field]) {
      if (latest.settings[field] !== basisPoints) {
        store.updateSetting(field, basisPoints);
        settingChanged = true;
      }
    } else if (reason !== "" && (latest.settings[field] !== basisPoints || storedReason !== reason)) {
      store.updateSetting(field, basisPoints, reason);
      settingChanged = true;
    }
  }

  let supplierChanged = false;
  for (const supplier of store.getState().suppliers) {
    const supplierDraft = uiState.supplierDrafts[supplier.id];
    if (!supplierDraft) continue;
    const reason = supplierDraft.reason.trim();
    if (supplierDraft.included && !supplier.included) {
      store.setSupplierIncluded(supplier.id, true);
      supplierChanged = true;
    } else if (!supplierDraft.included && reason !== "" && (supplier.included || supplier.excludeReason !== reason)) {
      store.setSupplierIncluded(supplier.id, false, reason);
      supplierChanged = true;
    }
  }
  if (settingChanged) requestRecalculation("setting");
  if (supplierChanged) requestRecalculation("market_supplier");
}

/**
 * What still stops "Start price check", in the order the page asks for it. Empty = ready.
 * @param {TenderLensState} state
 * @param {UiLocalState} ui
 * @returns {string[]}
 */
export function listStartProblems(state, ui) {
  /** @type {string[]} */
  const problems = [];
  if (state.run.status === "awaiting_consent" || state.run.status === "running") {
    problems.push("Wait for the running price check to finish");
  }
  if (!ui.tenderDraft.tenderNumber.trim()) problems.push("Tender number");
  if (!ui.tenderDraft.deliveryTown.trim()) problems.push("Delivery town");
  if (!ui.tenderDraft.bidderName.trim()) problems.push("Bidder name");
  if (state.schedule === null || ui.scheduleFileErrors.length > 0) problems.push("Pricing schedule file");
  if (ui.scheduleSource !== "sample" && !ui.signedScheduleConfirmed) problems.push("Confirm it matches the signed schedule");
  for (const { field, label } of ALLOWANCE_FIELDS) {
    const settingDraft = settingDraftFor(ui, state, field);
    const basisPoints = parsePercentToBasisPoints(settingDraft.text);
    if (basisPoints === null) problems.push(`A valid ${label} percentage`);
    else if (basisPoints !== state.policySettings[field] && settingDraft.reason.trim() === "") problems.push(`A reason for changing the ${label}`);
  }
  let includedCount = 0;
  for (const supplier of state.suppliers) {
    const supplierDraft = supplierDraftFor(ui, supplier);
    if (supplierDraft.included) includedCount += 1;
    else if (supplierDraft.reason.trim() === "") problems.push(`A reason for leaving out ${supplier.name}`);
  }
  if (state.suppliers.length === 0) problems.push("The market supplier list (still loading)");
  else if (includedCount < MINIMUM_INCLUDED_MARKET_SUPPLIERS) problems.push(`At least ${MINIMUM_INCLUDED_MARKET_SUPPLIERS} market suppliers`);
  return problems;
}

// ---------------------------------------------------------------------------
// Loading a pricing schedule
// ---------------------------------------------------------------------------

/**
 * Parses a pricing schedule and, when valid, stores tender and schedule. A new bid after an
 * earlier run starts a new check. Parse errors are kept in the UI state, shown as-is.
 * @param {UiContext} context
 * @param {{bytes: Uint8Array, fileName: string, source: 'sample' | 'upload', sampleId?: string}} file
 * @returns {Promise<boolean>} true when loaded
 */
export async function loadPricingScheduleFile(context, { bytes, fileName, source, sampleId }) {
  const { store, ui } = context;
  const result = parsePricingSchedule(bytes, { fileName });
  if (!result.ok) {
    ui.update({ scheduleFileErrors: result.errors, scheduleFileName: fileName });
    return false;
  }
  const fileSha256 = await sha256Hex(bytes);
  if (store.getState().run.id !== null) context.startNewCheck();
  store.setTender(result.tender);
  store.setSchedule({ fileName, fileSha256, lines: result.lines });
  ui.update({
    scheduleSource: source,
    selectedSampleId: sampleId ?? null,
    signedScheduleConfirmed: false,
    scheduleFileErrors: [],
    scheduleFileName: fileName,
    tenderDraft: {
      tenderNumber: result.tender.tenderNumber,
      municipality: result.tender.municipality ?? "",
      deliveryTown: result.tender.deliveryTown,
      bidderName: result.tender.bidderName,
    },
  });
  return true;
}

/**
 * @param {UiContext} context
 * @param {File} file
 */
async function loadUploadedFile(context, file) {
  if (file.size > MAXIMUM_SCHEDULE_FILE_BYTES) {
    context.ui.update({
      scheduleFileName: file.name,
      scheduleFileErrors: [{ code: "not_a_csv", rowNumber: null, message: "The file is larger than 2 MB, so it can't be a pricing schedule. Upload the CSV file." }],
    });
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  await loadPricingScheduleFile(context, { bytes, fileName: file.name, source: "upload" });
}

/**
 * @typedef {object} SampleSummary
 * @property {Uint8Array} bytes
 * @property {string} bidderName
 * @property {number} lineCount
 * @property {number} bidTotalCents
 */

/** @type {Map<string, Promise<SampleSummary>>} */
const sampleSummaryRequests = new Map();

/**
 * Fetches and parses a bundled sample bid once.
 * @param {{sampleId: string, fileName: string}} sample
 * @returns {Promise<SampleSummary>}
 */
function fetchSampleSummary(sample) {
  let request = sampleSummaryRequests.get(sample.sampleId);
  if (!request) {
    request = (async () => {
      const response = await fetch(`${SAMPLES_DIRECTORY}${sample.fileName}`, { signal: AbortSignal.timeout(SAMPLE_FETCH_TIMEOUT_MILLISECONDS) });
      if (!response.ok) throw new Error(`The sample bid ${sample.fileName} could not be loaded (HTTP ${response.status}).`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const result = parsePricingSchedule(bytes, { fileName: sample.fileName });
      if (!result.ok) throw new Error(`The sample bid ${sample.fileName} is not a valid pricing schedule: ${result.errors[0].message}`);
      const bidTotalCents = result.lines.reduce((total, line) => total + line.quantity * line.unitPriceInclVatCents, 0);
      return { bytes, bidderName: result.tender.bidderName, lineCount: result.lines.length, bidTotalCents };
    })();
    request.catch(() => sampleSummaryRequests.delete(sample.sampleId));
    sampleSummaryRequests.set(sample.sampleId, request);
  }
  return request;
}

/**
 * Loads a bundled sample bid (used by the bid choice and "Try it with a sample bid").
 * @param {UiContext} context
 * @param {'bid-a' | 'bid-b'} sampleId
 * @returns {Promise<boolean>} true when loaded
 */
export async function loadSampleBid(context, sampleId) {
  const sample = SAMPLE_BIDS.find((candidate) => candidate.sampleId === sampleId);
  if (!sample) throw new Error(`loadSampleBid: unknown sample "${sampleId}".`);
  try {
    const summary = await fetchSampleSummary(sample);
    return await loadPricingScheduleFile(context, { bytes: summary.bytes, fileName: sample.fileName, source: "sample", sampleId });
  } catch (error) {
    context.ui.update({
      scheduleFileName: sample.fileName,
      scheduleFileErrors: [{ code: "empty_file", rowNumber: null, message: `${error instanceof Error ? error.message : String(error)} Reload the page and try again.` }],
    });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

/**
 * A numbered step card with an h2 (DESIGN.md "Step section").
 * @param {{stepNumber: number, headingId: string, headingText: string, headingExtra?: Node, compact?: boolean}} options
 * @param {Array<Node | null | false>} children
 * @returns {HTMLElement}
 */
export function createStepSection({ stepNumber, headingId, headingText, headingExtra, compact = false }, children) {
  return createElement("section", { className: compact ? "card step step--compact" : "card step", attributes: { "aria-labelledby": headingId } }, [
    createElement("div", { className: "step__header" }, [
      createElement("span", { className: "step__number num", text: String(stepNumber), attributes: { "aria-hidden": "true" } }),
      createElement("h2", { className: "step__title", attributes: { id: headingId, tabindex: "-1" } }, [
        createElement("span", { className: "visually-hidden", text: `Step ${stepNumber}: ` }),
        headingText,
      ]),
      headingExtra ?? null,
    ]),
    ...children,
  ]);
}

/**
 * File input, its error list, the loaded-file line and the "matches signed schedule"
 * tick-box, wired to the loader. The tick-box is required for any file except a bundled
 * sample bid.
 * @param {UiContext} context
 * @param {string} idPrefix unique per view
 * @param {{labelText: string}} options
 */
export function createScheduleUploadControls(context, idPrefix, { labelText }) {
  const inputId = `${idPrefix}-schedule-file`;
  const errorsId = `${idPrefix}-schedule-errors`;
  const statusId = `${idPrefix}-schedule-status`;
  const label = createElement("label", { className: "upload__label", text: labelText, attributes: { for: inputId } });
  const fileInput = /** @type {HTMLInputElement} */ (
    createElement("input", {
      className: "upload__input",
      attributes: { id: inputId, type: "file", accept: ".csv,text/csv", "aria-describedby": `${statusId} ${errorsId}` },
      listeners: {
        change: () => {
          const file = fileInput.files?.[0];
          if (file) void loadUploadedFile(context, file);
        },
      },
    })
  );
  const loadedStatus = createElement("p", { className: "upload__status", attributes: { id: statusId } });
  const errorList = createElement("ul", { className: "file-errors__list" });
  const errorHeading = createElement("p", { className: "file-errors__heading" });
  const errors = createElement("div", { className: "file-errors", attributes: { id: errorsId, role: "alert" } }, [errorHeading, errorList]);

  const signedCheckboxId = `${idPrefix}-signed-schedule`;
  const signedCheckbox = /** @type {HTMLInputElement} */ (
    createElement("input", {
      attributes: { id: signedCheckboxId, type: "checkbox", "aria-required": "true" },
      listeners: { change: () => context.ui.update({ signedScheduleConfirmed: signedCheckbox.checked }) },
    })
  );
  const signedLabel = createElement("label", { className: "checkbox-row", attributes: { for: signedCheckboxId } }, [
    signedCheckbox,
    createElement("span", {}, [
      "I have checked that this file matches the bidder's signed pricing schedule ",
      createElement("span", { className: "required-mark", text: "*", attributes: { "aria-hidden": "true" } }),
    ]),
  ]);

  /** @param {TenderLensState} state @param {UiLocalState} ui */
  function update(state, ui) {
    const hasErrors = ui.scheduleFileErrors.length > 0;
    errors.hidden = !hasErrors;
    if (hasErrors) {
      const headingText = `${ui.scheduleFileName ?? "This file"} couldn't be loaded. Fix these in the file and upload it again:`;
      if (errorHeading.textContent !== headingText || errorList.childElementCount !== ui.scheduleFileErrors.length) {
        errorHeading.textContent = headingText;
        errorList.replaceChildren(...ui.scheduleFileErrors.map((error) => createElement("li", { text: error.message })));
      }
    } else if (errorList.childElementCount > 0) {
      errorList.replaceChildren();
      errorHeading.textContent = "";
    }
    const loadedText =
      state.schedule && ui.scheduleSource === "upload" && !hasErrors ? `Loaded ${state.schedule.fileName} · ${state.schedule.lines.length} lines` : "";
    loadedStatus.textContent = loadedText;
    loadedStatus.hidden = loadedText === "";
    if (ui.scheduleSource !== "upload" && fileInput.value !== "" && !hasErrors) fileInput.value = "";
    signedLabel.hidden = ui.scheduleSource === "sample";
    signedCheckbox.checked = ui.signedScheduleConfirmed;
  }

  return { label, fileInput, loadedStatus, errors, signedLabel, update };
}

/**
 * "Start price check" with the checklist of what is still missing.
 * @param {UiContext} context
 * @param {string} idPrefix
 * @param {{note?: string}} [options]
 */
export function createStartPanel(context, idPrefix, { note } = {}) {
  const checklistId = `${idPrefix}-start-checklist`;
  const readyLineId = `${idPrefix}-start-ready`;
  const startButton = /** @type {HTMLButtonElement} */ (
    createElement("button", {
      className: "button button--primary button--large",
      text: "Start price check",
      attributes: { type: "button", id: `${idPrefix}-start-button`, "aria-describedby": `${readyLineId} ${checklistId}` },
      listeners: {
        click: () => {
          commitDraftsToStore(context);
          if (listStartProblems(context.store.getState(), context.ui.get()).length > 0) return;
          dispatchUiEvent(UI_EVENT_NAMES.startCheck, {});
        },
      },
    })
  );
  const checklistItems = createElement("ul", { className: "start-checklist__items" });
  const checklist = createElement("div", { className: "start-checklist", attributes: { id: checklistId } }, [
    createElement("p", { className: "start-checklist__title", text: "To start, add:" }),
    checklistItems,
  ]);
  // Read with the button when focus moves to it after a sample loads (no live region, so it
  // isn't announced twice).
  const readyLine = createElement("p", { className: "start-panel__ready", attributes: { id: readyLineId } });
  const element = createElement("div", { className: "start-panel" }, [
    startButton,
    createElement("div", { className: "start-panel__aside" }, [readyLine, checklist, note ? createElement("p", { className: "start-panel__note", text: note }) : null]),
  ]);

  let previousProblemsText = "";
  /** @param {TenderLensState} state @param {UiLocalState} ui */
  function update(state, ui) {
    const problems = listStartProblems(state, ui);
    startButton.disabled = problems.length > 0;
    checklist.hidden = problems.length === 0;
    const readyText = problems.length === 0 && state.schedule !== null ? `Ready: ${describeLoadedSchedule(state, ui)} loaded` : "";
    readyLine.textContent = readyText;
    readyLine.hidden = readyText === "";
    const problemsText = problems.join("\n");
    if (problemsText !== previousProblemsText) {
      previousProblemsText = problemsText;
      checklistItems.replaceChildren(
        ...problems.map((problem) =>
          createElement("li", {}, [
            createElement("span", { className: "start-checklist__marker", text: "○", attributes: { "aria-hidden": "true" } }),
            createElement("span", { className: "visually-hidden", text: "Missing: " }),
            problem,
          ]),
        ),
      );
    }
  }
  return { element, update };
}

/**
 * "Bid B" for a bundled sample, the file name for an upload.
 * @param {TenderLensState} state
 * @param {UiLocalState} ui
 */
function describeLoadedSchedule(state, ui) {
  const sample = ui.scheduleSource === "sample" ? SAMPLE_BIDS.find((candidate) => candidate.sampleId === ui.selectedSampleId) : undefined;
  return sample ? sample.label : (state.schedule?.fileName ?? "the pricing schedule");
}

/**
 * After a sample bid loads, the start button can be a screen or more below: scrolls it into
 * view (smoothly unless the visitor prefers reduced motion) and moves focus to it, so the
 * button and its "Ready: …" line are read next.
 * @param {string} startButtonId
 */
export function bringStartButtonIntoView(startButtonId) {
  const startButton = document.getElementById(startButtonId);
  if (!(startButton instanceof HTMLButtonElement)) throw new Error(`bringStartButtonIntoView: #${startButtonId} is missing.`);
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  startButton.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "center" });
  startButton.focus({ preventScroll: true });
}

/** The dark "What happens" card and the shared / never shared lists. */
export function createWhatHappensAside() {
  return createElement("aside", { className: "page-columns__aside", attributes: { "aria-label": "How the check works" } }, [
    createElement("div", { className: "card card--dark" }, [
      createElement("h2", { className: "card__title", text: "What happens" }),
      createElement("ol", { className: "what-happens" }, [
        createElement("li", { text: "The bid checker agent asks each market supplier site's agent for its price on every item." }),
        createElement("li", { text: "Each market supplier agent matches the descriptions to its own catalogue and quotes delivery to your town." }),
        createElement("li", { text: "Fixed rules, not the AI, work out a fair range for each line and rate it." }),
        createElement("li", { text: "You get an evidence report and a draft clarification request. Nothing is sent without your approval." }),
      ]),
    ]),
    createElement("div", { className: "card" }, [
      createElement("h2", { className: "card__title card__title--small", text: "What market suppliers see" }),
      createElement("div", { className: "shared-lists" }, [
        createElement("div", {}, [
          createElement("p", { className: "shared-lists__title shared-lists__title--shared", text: "Shared" }),
          createElement("ul", {}, [createElement("li", { text: "Item descriptions" }), createElement("li", { text: "Quantities" }), createElement("li", { text: "Delivery town" })]),
        ]),
        createElement("div", {}, [
          createElement("p", { className: "shared-lists__title shared-lists__title--never", text: "Never shared" }),
          createElement("ul", {}, [createElement("li", { text: "Bidder name" }), createElement("li", { text: "Bid prices" }), createElement("li", { text: "Tender number" })]),
        ]),
      ]),
      createElement("p", { className: "field-help", text: PRIVACY_COPY }),
    ]),
  ]);
}

/**
 * A labelled reason field that appears when a change needs one.
 * @param {{id: string, labelText: string, onInput: (value: string) => void, onCommit: () => void}} options
 */
function createReasonField({ id, labelText, onInput, onCommit }) {
  const textarea = /** @type {HTMLTextAreaElement} */ (
    createElement("textarea", {
      className: "text-input text-input--reason",
      attributes: { id, rows: "2", "aria-required": "true", maxlength: "500" },
      listeners: { input: () => onInput(textarea.value), change: onCommit },
    })
  );
  const element = createElement("div", { className: "reason-field" }, [
    createElement("label", { className: "field-label", attributes: { for: id } }, [
      labelText,
      " ",
      createElement("span", { className: "required-mark", text: "*", attributes: { "aria-hidden": "true" } }),
    ]),
    textarea,
    createElement("p", { className: "field-help", text: "Printed on the report and recorded in the fingerprint." }),
  ]);
  return { element, textarea };
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

/**
 * @param {HTMLElement} container `#view-check`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountCheckView(container, context) {
  const { store, ui, showView } = context;

  const resultsNotice = createElement("div", { className: "notice notice--info" }, [
    createElement("p", { text: "Changes to allowances or market suppliers here update the current results." }),
    createElement("button", { className: "button button--secondary", text: "Back to results", attributes: { type: "button" }, listeners: { click: () => showView("results") } }),
  ]);

  // Step 1: tender summary
  const tenderSummary = createElement("dl", { className: "detail-grid" });
  const tenderEmpty = createElement("p", { className: "field-help", text: "Choose a sample bid or upload a pricing schedule in step 2; its tender details fill in here." });
  const changeDetailsButton = createElement("button", {
    className: "link-button",
    text: "Enter or change the tender details",
    attributes: { type: "button" },
    listeners: { click: () => showView("first-visit") },
  });
  const stepTender = createStepSection({ stepNumber: 1, headingId: "check-step-1-heading", headingText: "Tender" }, [tenderSummary, tenderEmpty, changeDetailsButton]);

  // Step 2: choose a bid
  /** @type {Map<string, {radio: HTMLInputElement, title: HTMLElement, total: HTMLElement, caption: HTMLElement}>} */
  const sampleOptions = new Map();
  const bidOptions = SAMPLE_BIDS.map((sample) => {
    const radio = /** @type {HTMLInputElement} */ (
      createElement("input", {
        className: "bid-option__radio",
        attributes: { type: "radio", name: "check-bid-choice", value: sample.sampleId, id: `check-bid-${sample.sampleId}` },
        listeners: { change: () => { if (radio.checked) void loadSampleBid(context, sample.sampleId); } },
      })
    );
    const title = createElement("span", { className: "bid-option__title", text: `${sample.label} — loading…` });
    const total = createElement("span", { className: "bid-option__total num", text: "" });
    const caption = createElement("span", { className: "bid-option__caption", text: "" });
    sampleOptions.set(sample.sampleId, { radio, title, total, caption });
    return createElement("label", { className: "bid-option", attributes: { for: radio.id } }, [
      radio,
      createElement("span", { className: "bid-option__body" }, [title, createElement("span", { className: "bid-option__caption", text: "Sample · fictional" }), total, caption]),
    ]);
  });
  for (const sample of SAMPLE_BIDS) {
    fetchSampleSummary(sample).then(
      (summary) => {
        const option = /** @type {NonNullable<ReturnType<typeof sampleOptions.get>>} */ (sampleOptions.get(sample.sampleId));
        option.title.textContent = `${sample.label} — ${summary.bidderName}`;
        option.total.textContent = formatRandFromCents(summary.bidTotalCents);
        option.caption.textContent = `${summary.lineCount} lines · incl. VAT, delivered`;
      },
      () => {
        const option = /** @type {NonNullable<ReturnType<typeof sampleOptions.get>>} */ (sampleOptions.get(sample.sampleId));
        option.title.textContent = `${sample.label} — sample not available`;
        option.caption.textContent = "Reload the page to try again.";
      },
    );
  }
  const upload = createScheduleUploadControls(context, "check", { labelText: "Upload a bidder's pricing schedule (CSV)" });
  const uploadCard = createElement("div", { className: "upload upload--compact" }, [
    createIcon("upload", 24),
    upload.label,
    upload.fileInput,
    createElement("a", { className: "upload__link", text: "Download the CSV template", attributes: { href: TEMPLATE_FILE_PATH, download: "pricing_schedule_template.csv" } }),
    upload.loadedStatus,
    upload.signedLabel,
  ]);
  const stepBid = createStepSection({ stepNumber: 2, headingId: "check-step-2-heading", headingText: "Choose a bid" }, [
    createElement("div", { className: "bid-choice" }, [
      createElement("fieldset", { className: "bid-choice__samples", attributes: { "aria-labelledby": "check-step-2-heading" } }, bidOptions),
      uploadCard,
    ]),
    upload.errors,
    createElement("p", { className: "field-help step__footnote" }, [
      "The CSV template has fields for ",
      createElement("strong", { text: "tender number, bidder name and delivery town" }),
      " (they fill in step 1 automatically), then one row per line: ",
      createElement("span", { className: "num", text: "line, description, quantity, unit, unit_price_incl_vat" }),
      `. ${PRIVACY_COPY}`,
    ]),
  ]);

  // Step 3: allowances
  /** @type {Array<{field: SettingField, unitText: (state: TenderLensState) => string, input: HTMLInputElement, unit: HTMLElement, error: HTMLElement, reason: ReturnType<typeof createReasonField>}>} */
  const allowanceControls = [];
  const allowanceGrid = createElement(
    "div",
    { className: "allowance-grid" },
    ALLOWANCE_FIELDS.map(({ field, label, help, unitText }) => {
      const inputId = `check-allowance-${field}`;
      const updateDraft = (/** @type {Partial<{text: string, reason: string}>} */ changes) => {
        const uiState = ui.get();
        const current = settingDraftFor(uiState, store.getState(), field);
        ui.update({ settingDrafts: { ...uiState.settingDrafts, [field]: { ...current, ...changes } } });
      };
      const input = /** @type {HTMLInputElement} */ (
        createElement("input", {
          className: "text-input text-input--percent num",
          attributes: { id: inputId, type: "text", inputmode: "decimal", autocomplete: "off", "aria-describedby": `${inputId}-help ${inputId}-error` },
          listeners: { input: () => updateDraft({ text: input.value }), change: () => commitDraftsToStore(context) },
        })
      );
      const unit = createElement("span", { className: "allowance__unit" });
      const error = createElement("p", { className: "field-error", text: "Enter a percentage, for example 10 or 12.5.", attributes: { id: `${inputId}-error` } });
      const reason = createReasonField({
        id: `${inputId}-reason`,
        labelText: `Reason for changing the ${label}`,
        onInput: (value) => updateDraft({ reason: value }),
        onCommit: () => commitDraftsToStore(context),
      });
      allowanceControls.push({ field, unitText, input, unit, error, reason });
      return createElement("div", { className: "allowance" }, [
        createElement("label", { className: "field-label", text: label, attributes: { for: inputId } }),
        createElement("div", { className: "allowance__input-row" }, [input, unit]),
        createElement("p", { className: "field-help", text: help, attributes: { id: `${inputId}-help` } }),
        error,
        reason.element,
      ]);
    }),
  );
  const deliveryNote = createElement("p", { className: "notice notice--paper" });
  const stepAllowances = createStepSection(
    {
      stepNumber: 3,
      headingId: "check-step-3-heading",
      headingText: "Fair-range allowances",
      headingExtra: createElement("span", { className: "step__aside-text", text: "Policy defaults, generous to bidders." }),
    },
    [
      allowanceGrid,
      deliveryNote,
      createElement("div", { className: "notice notice--info notice--with-icon" }, [
        createIcon("shield", 18),
        createElement("p", {}, [
          createElement("strong", { text: "Tamper-evident:" }),
          " any change from the policy defaults is printed on the report, with the reason you give.",
        ]),
      ]),
    ],
  );

  // Step 4: market suppliers and start
  const supplierGrid = createElement("div", { className: "market-supplier-grid" });
  /** @type {Map<string, {checkbox: HTMLInputElement, reason: ReturnType<typeof createReasonField>}>} */
  const supplierControls = new Map();
  let renderedSupplierKey = "";
  const startPanel = createStartPanel(context, "check", {
    note: "You'll approve each market supplier site before anything is sent. Leaving a market supplier out needs a reason, shown on the report.",
  });
  const stepSuppliers = createStepSection({ stepNumber: 4, headingId: "check-step-4-heading", headingText: "Market supplier sites to ask" }, [
    supplierGrid,
    startPanel.element,
  ]);

  /** @param {Supplier} supplier */
  function createSupplierCard(supplier) {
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
    return createElement("div", { className: "market-supplier-card" }, [
      createElement("label", { className: "checkbox-row checkbox-row--strong", attributes: { for: checkboxId } }, [checkbox, createElement("span", { text: supplier.name })]),
      createElement("p", { className: "market-supplier-card__host num", text: hostOf(supplier.origin) }),
      createElement("p", { className: "market-supplier-card__description", text: MARKET_SUPPLIER_DESCRIPTIONS[supplier.id] ?? "Market supplier site" }),
      reason.element,
    ]);
  }

  container.replaceChildren(
    createElement("div", { className: "page-columns" }, [
      createElement("div", { className: "page-columns__main" }, [
        createElement("div", { className: "page-intro" }, [
          createElement("h1", { className: "page-title", text: "Is every line priced fairly?" }),
          createElement("p", {
            className: "page-lead",
            text: "Check a bid's unit prices against four market supplier agents before the committee decides. Lines priced above a fair range are flagged, with the evidence behind them.",
          }),
        ]),
        resultsNotice,
        stepTender,
        stepBid,
        stepAllowances,
        stepSuppliers,
      ]),
      createWhatHappensAside(),
    ]),
  );

  return (state, uiState) => {
    resultsNotice.hidden = state.results === null;

    const tender = state.tender;
    tenderEmpty.hidden = tender !== null;
    tenderSummary.hidden = tender === null;
    if (tender) {
      const fictionalSuffix = uiState.scheduleSource === "sample" ? " (fictional)" : "";
      const details = [
        ["Tender number", tender.tenderNumber, true],
        ["Municipality", tender.municipality ? `${tender.municipality}${fictionalSuffix}` : "Not given", false],
        ["Goods", `${tender.tenderDescription ?? "Not given"}${state.schedule ? ` · ${state.schedule.lines.length} lines` : ""}`, false],
        ["Delivery to", tender.deliveryTown, false],
      ];
      const detailsText = JSON.stringify(details);
      if (tenderSummary.dataset.rendered !== detailsText) {
        tenderSummary.dataset.rendered = detailsText;
        tenderSummary.replaceChildren(
          ...details.map(([term, value, isNumber]) =>
            createElement("div", { className: "detail-grid__item" }, [
              createElement("dt", { text: String(term) }),
              createElement("dd", { className: isNumber ? "num" : "", text: String(value) }),
            ]),
          ),
        );
      }
    }

    for (const [sampleId, option] of sampleOptions) option.radio.checked = uiState.scheduleSource === "sample" && uiState.selectedSampleId === sampleId;
    upload.update(state, uiState);

    for (const control of allowanceControls) {
      const { field, unitText } = control;
      const draft = settingDraftFor(uiState, state, field);
      if (document.activeElement !== control.input && control.input.value !== draft.text) control.input.value = draft.text;
      if (document.activeElement !== control.reason.textarea && control.reason.textarea.value !== draft.reason) control.reason.textarea.value = draft.reason;
      control.unit.textContent = unitText(state);
      const basisPoints = parsePercentToBasisPoints(draft.text);
      control.error.hidden = basisPoints !== null;
      control.input.setAttribute("aria-invalid", String(basisPoints === null));
      control.reason.element.hidden = basisPoints === null || basisPoints === state.policySettings[field];
    }
    deliveryNote.textContent = `Delivery is not estimated: each market supplier quotes its real delivery charge to ${
      tender?.deliveryTown ?? "the delivery town"
    }, and every price is compared delivered and VAT-inclusive, like the bid.`;

    const supplierKey = state.suppliers.map((supplier) => supplier.id).join("|");
    if (supplierKey !== renderedSupplierKey) {
      renderedSupplierKey = supplierKey;
      supplierControls.clear();
      supplierGrid.replaceChildren(...state.suppliers.map(createSupplierCard));
    }
    for (const supplier of state.suppliers) {
      const controls = supplierControls.get(supplier.id);
      if (!controls) continue;
      const draft = supplierDraftFor(uiState, supplier);
      controls.checkbox.checked = draft.included;
      controls.reason.element.hidden = draft.included;
      if (document.activeElement !== controls.reason.textarea && controls.reason.textarea.value !== draft.reason) controls.reason.textarea.value = draft.reason;
    }
    startPanel.update(state, uiState);
  };
}

/** @param {string} origin */
export function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}
