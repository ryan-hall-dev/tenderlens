// @ts-check
/**
 * Shared check logic for the first page and "Ready to check" (ready-view.js): the pricing
 * schedule loader, the drafts the user types, the start checklist and the start button.
 *
 * Inputs the user types are kept as drafts in the UI state so the start checklist reacts
 * as they type. A loaded file fills only the drafts (its tender details may be missing);
 * drafts are committed to the store on `change` and again just before `tl:start-check`
 * fires, so the store never holds an incomplete tender, a changed setting or an excluded
 * market supplier without its reason.
 */

import { parsePricingSchedule } from "../csv.js";
import { sha256Hex } from "../fingerprint.js";
import { createElement, dispatchUiEvent, formatPercentFromBasisPoints, UI_EVENT_NAMES } from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").UiLocalState} UiLocalState */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Supplier} Supplier */
/** @typedef {import("../state.js").SettingField} SettingField */

export const TEMPLATE_FILE_PATH = "samples/pricing_schedule_template.csv";
export const EXCEL_TEMPLATE_FILE_PATH = "samples/pricing_schedule_template.xlsx";
/** `accept` for every pricing schedule file input. */
export const SCHEDULE_FILE_ACCEPT = ".csv,.xlsx";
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
 * Writes valid drafts to the store (allowances with reasons, market supplier exclusions with
 * reasons and, only from the "Check prices" start path, the tender). Drafts that are still
 * incomplete stay drafts: a tender with a blank tender number, delivery town or bidder name
 * is never passed to `store.setTender`. Committing the tender only when a check starts means
 * a later file can never leave an earlier file's tender in the store.
 * @param {UiContext} context
 * @param {{includeTender?: boolean}} [options]
 */
export function commitDraftsToStore({ store, ui, requestRecalculation }, { includeTender = false } = {}) {
  const uiState = ui.get();
  const draft = uiState.tenderDraft;
  const state = store.getState();
  const trimmedTender = {
    tenderNumber: draft.tenderNumber.trim(),
    deliveryTown: draft.deliveryTown.trim(),
    bidderName: draft.bidderName.trim(),
    municipality: draft.municipality.trim(),
    tenderDescription: draft.tenderDescription.trim(),
  };
  if (includeTender && trimmedTender.tenderNumber && trimmedTender.deliveryTown && trimmedTender.bidderName) {
    const current = state.tender;
    const tenderChanged =
      !current ||
      current.tenderNumber !== trimmedTender.tenderNumber ||
      current.deliveryTown !== trimmedTender.deliveryTown ||
      current.bidderName !== trimmedTender.bidderName ||
      (current.municipality ?? "") !== trimmedTender.municipality ||
      (current.tenderDescription ?? "") !== trimmedTender.tenderDescription;
    if (tenderChanged) {
      store.setTender({
        tenderNumber: trimmedTender.tenderNumber,
        deliveryTown: trimmedTender.deliveryTown,
        bidderName: trimmedTender.bidderName,
        ...(trimmedTender.municipality ? { municipality: trimmedTender.municipality } : {}),
        ...(trimmedTender.tenderDescription ? { tenderDescription: trimmedTender.tenderDescription } : {}),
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

/** Start problems for the tender details, which "Ready to check" asks for in place. */
const TENDER_DETAIL_PROBLEMS = Object.freeze({ tenderNumber: "Tender number", deliveryTown: "Delivery town", bidderName: "Bidder name" });
const SIGNED_SCHEDULE_PROBLEM = "Confirm it matches the signed schedule";

/**
 * What still stops "Check prices", in the order the page asks for it. Empty = ready.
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
  if (state.schedule === null || ui.scheduleFileErrors.length > 0) problems.push("Pricing schedule file");
  if (!ui.tenderDraft.tenderNumber.trim()) problems.push(TENDER_DETAIL_PROBLEMS.tenderNumber);
  if (!ui.tenderDraft.deliveryTown.trim()) problems.push(TENDER_DETAIL_PROBLEMS.deliveryTown);
  if (!ui.tenderDraft.bidderName.trim()) problems.push(TENDER_DETAIL_PROBLEMS.bidderName);
  if (ui.scheduleSource === "upload" && !ui.signedScheduleConfirmed) problems.push(SIGNED_SCHEDULE_PROBLEM);
  problems.push(...listRuleAndSupplierProblems(state, ui));
  return problems;
}

/**
 * What still stops the fair-range rule and market supplier drafts being committed (a valid
 * percentage, a reason for each change or exclusion, enough market suppliers). Empty = ready.
 * @param {TenderLensState} state
 * @param {UiLocalState} ui
 * @returns {string[]}
 */
export function listRuleAndSupplierProblems(state, ui) {
  /** @type {string[]} */
  const problems = [];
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
 * Parses a pricing schedule (CSV or .xlsx) and, when valid, stores the schedule and fills
 * the tender drafts from the file (details the file leaves out stay "" and are listed in
 * `missingTenderFields`, for "Ready to check" to ask for). The tender reaches the store only
 * in commitDraftsToStore. A new bid after an earlier run starts a new check. Parse errors
 * are kept in the UI state, shown as-is. Never changes the view.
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
  store.setSchedule({ fileName, fileSha256, lines: result.lines });
  ui.update({
    scheduleSource: source,
    selectedSampleId: sampleId ?? null,
    signedScheduleConfirmed: false,
    scheduleFileErrors: [],
    scheduleFileName: fileName,
    missingTenderFields: [...result.missingTenderFields],
    tenderDraft: {
      tenderNumber: result.tender.tenderNumber,
      municipality: result.tender.municipality ?? "",
      tenderDescription: result.tender.tenderDescription ?? "",
      deliveryTown: result.tender.deliveryTown,
      bidderName: result.tender.bidderName,
    },
  });
  return true;
}

/**
 * Loads a file the user chose or dropped. Files over 2 MB are refused before reading.
 * @param {UiContext} context
 * @param {File} file
 * @returns {Promise<boolean>} true when loaded
 */
export async function loadUploadedFile(context, file) {
  if (file.size > MAXIMUM_SCHEDULE_FILE_BYTES) {
    context.ui.update({
      scheduleFileName: file.name,
      scheduleFileErrors: [{ code: "not_a_csv", rowNumber: null, message: "The file is larger than 2 MB, so it can't be a pricing schedule. Upload the CSV or Excel file." }],
    });
    return false;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return loadPricingScheduleFile(context, { bytes, fileName: file.name, source: "upload" });
}

/** @type {Map<string, Promise<Uint8Array>>} */
const sampleBytesRequests = new Map();

/**
 * Fetches a bundled sample bid once (a failed fetch is retried on the next call).
 * @param {{sampleId: string, fileName: string}} sample
 * @returns {Promise<Uint8Array>}
 */
function fetchSampleBytes(sample) {
  let request = sampleBytesRequests.get(sample.sampleId);
  if (!request) {
    request = (async () => {
      const response = await fetch(`${SAMPLES_DIRECTORY}${sample.fileName}`, { signal: AbortSignal.timeout(SAMPLE_FETCH_TIMEOUT_MILLISECONDS) });
      if (!response.ok) throw new Error(`The sample bid ${sample.fileName} could not be loaded (HTTP ${response.status}).`);
      return new Uint8Array(await response.arrayBuffer());
    })();
    request.catch(() => sampleBytesRequests.delete(sample.sampleId));
    sampleBytesRequests.set(sample.sampleId, request);
  }
  return request;
}

/**
 * Loads a bundled sample bid. Never changes the view.
 * @param {UiContext} context
 * @param {'bid-a' | 'bid-b'} sampleId
 * @returns {Promise<boolean>} true when loaded
 */
export async function loadSampleBid(context, sampleId) {
  const sample = SAMPLE_BIDS.find((candidate) => candidate.sampleId === sampleId);
  if (!sample) throw new Error(`loadSampleBid: unknown sample "${sampleId}".`);
  try {
    const bytes = await fetchSampleBytes(sample);
    return await loadPricingScheduleFile(context, { bytes, fileName: sample.fileName, source: "sample", sampleId });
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
 * File input, its error list, the loaded-file line and the "matches signed schedule"
 * tick-box, wired to the loader. The tick-box is required for any file except a bundled
 * sample bid.
 * @param {UiContext} context
 * @param {string} idPrefix unique per view
 * @param {{labelText: string, onScheduleLoaded?: () => void}} options `onScheduleLoaded`
 *   runs after a chosen file loads (e.g. to show "Ready to check")
 */
export function createScheduleUploadControls(context, idPrefix, { labelText, onScheduleLoaded }) {
  const inputId = `${idPrefix}-schedule-file`;
  const errorsId = `${idPrefix}-schedule-errors`;
  const statusId = `${idPrefix}-schedule-status`;
  const label = createElement("label", { className: "upload__label", text: labelText, attributes: { for: inputId } });
  const fileInput = /** @type {HTMLInputElement} */ (
    createElement("input", {
      className: "upload__input",
      attributes: { id: inputId, type: "file", accept: SCHEDULE_FILE_ACCEPT, "aria-describedby": `${statusId} ${errorsId}` },
      listeners: {
        change: async () => {
          const file = fileInput.files?.[0];
          // Cleared first, so choosing the same file again still fires `change`.
          fileInput.value = "";
          if (file && (await loadUploadedFile(context, file))) onScheduleLoaded?.();
        },
      },
    })
  );
  const loadedStatus = createElement("p", { className: "upload__status", attributes: { id: statusId } });
  const errorBox = createScheduleErrorBox(errorsId);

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
    errorBox.update(ui);
    const loadedText =
      state.schedule && ui.scheduleSource === "upload" && !hasErrors ? `Loaded ${state.schedule.fileName} · ${state.schedule.lines.length} lines` : "";
    loadedStatus.textContent = loadedText;
    loadedStatus.hidden = loadedText === "";
    signedLabel.hidden = ui.scheduleSource !== "upload";
    signedCheckbox.checked = ui.signedScheduleConfirmed;
  }

  return { label, fileInput, loadedStatus, errors: errorBox.element, signedLabel, update };
}

/**
 * The last file's load errors, shown as-is (csv.js and xlsx.js messages never echo cell
 * values). One whole-file error (wrong type, empty, too large) reads as a sentence under
 * "<file> couldn't be loaded."; row errors are listed for fixing in the file.
 * @param {string} id
 */
export function createScheduleErrorBox(id) {
  const heading = createElement("p", { className: "file-errors__heading" });
  const message = createElement("p", { className: "file-errors__message" });
  const list = createElement("ul", { className: "file-errors__list" });
  const element = createElement("div", { className: "file-errors", attributes: { id, role: "alert", hidden: true } }, [heading, message, list]);
  let shownErrorsKey = "";

  /** @param {UiLocalState} ui */
  function update(ui) {
    const errors = ui.scheduleFileErrors;
    const fileName = ui.scheduleFileName ?? "This file";
    const errorsKey = errors.length === 0 ? "" : JSON.stringify([fileName, errors.map((error) => error.message)]);
    if (errorsKey === shownErrorsKey) return;
    shownErrorsKey = errorsKey;
    element.hidden = errors.length === 0;
    const isOneWholeFileError = errors.length === 1 && errors[0].rowNumber === null;
    heading.textContent =
      errors.length === 0 ? "" : isOneWholeFileError ? `${fileName} couldn't be loaded.` : `${fileName} couldn't be loaded. Fix these in the file and upload it again:`;
    message.hidden = !isOneWholeFileError;
    message.textContent = isOneWholeFileError ? errors[0].message : "";
    list.hidden = isOneWholeFileError || errors.length === 0;
    list.replaceChildren(...(isOneWholeFileError ? [] : errors.map((error) => createElement("li", { text: error.message }))));
  }
  return { element, update };
}

/**
 * "To check prices, add:" style list of what is still missing, described by its button.
 * @param {string} id
 * @param {string} titleText
 */
export function createProblemChecklist(id, titleText) {
  const items = createElement("ul", { className: "start-checklist__items" });
  const element = createElement("div", { className: "start-checklist", attributes: { id } }, [
    createElement("p", { className: "start-checklist__title", text: titleText }),
    items,
  ]);
  let previousProblemsText = "";
  /** @param {string[]} problems */
  function update(problems) {
    element.hidden = problems.length === 0;
    const problemsText = problems.join("\n");
    if (problemsText === previousProblemsText) return;
    previousProblemsText = problemsText;
    items.replaceChildren(
      ...problems.map((problem) => createElement("li", {}, [createElement("span", { className: "visually-hidden", text: "Missing: " }), problem])),
    );
  }
  return { element, update };
}

/**
 * One short pointer for what "Ready to check" already asks for in place (the empty detail
 * inputs and the signed-schedule tick-box), so the checklist doesn't list it again. "" = none.
 * @param {string[]} problems from listStartProblems
 */
function describeProblemsAskedAbove(problems) {
  const tenderDetailsMissing = Object.values(TENDER_DETAIL_PROBLEMS).some((problem) => problems.includes(problem));
  const signedScheduleUnticked = problems.includes(SIGNED_SCHEDULE_PROBLEM);
  if (tenderDetailsMissing && signedScheduleUnticked) return "Fill in the details and tick the box above.";
  if (tenderDetailsMissing) return "Fill in the details above.";
  if (signedScheduleUnticked) return "Tick the box above.";
  return "";
}

/**
 * The gold "Check prices" button (`#${idPrefix}-start-button`) with what is still missing
 * next to it: one pointer for what the page asks for in place, a list for the rest.
 * Clicking commits the drafts, tender included, and fires `tl:start-check`.
 * @param {UiContext} context
 * @param {string} idPrefix
 */
export function createStartPanel(context, idPrefix) {
  const checklist = createProblemChecklist(`${idPrefix}-start-checklist`, "To check prices, add:");
  const askedAboveHint = createElement("p", { className: "start-panel__hint", attributes: { id: `${idPrefix}-start-hint`, hidden: true } });
  const startButton = /** @type {HTMLButtonElement} */ (
    createElement("button", {
      className: "button button--primary button--large",
      text: "Check prices",
      attributes: { type: "button", id: `${idPrefix}-start-button`, "aria-describedby": `${askedAboveHint.id} ${checklist.element.id}` },
      listeners: {
        click: () => {
          commitDraftsToStore(context, { includeTender: true });
          if (listStartProblems(context.store.getState(), context.ui.get()).length > 0) return;
          dispatchUiEvent(UI_EVENT_NAMES.startCheck, {});
        },
      },
    })
  );
  const element = createElement("div", { className: "start-panel" }, [startButton, askedAboveHint, checklist.element]);

  const problemsAskedAbove = new Set([...Object.values(TENDER_DETAIL_PROBLEMS), SIGNED_SCHEDULE_PROBLEM]);
  /** @param {TenderLensState} state @param {UiLocalState} ui */
  function update(state, ui) {
    const problems = listStartProblems(state, ui);
    startButton.disabled = problems.length > 0;
    const hintText = describeProblemsAskedAbove(problems);
    askedAboveHint.textContent = hintText;
    askedAboveHint.hidden = hintText === "";
    checklist.update(problems.filter((problem) => !problemsAskedAbove.has(problem)));
  }
  return { element, update };
}

/** @param {string} origin */
export function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}
