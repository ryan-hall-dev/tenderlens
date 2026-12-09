// @ts-check
/**
 * TenderLens in-memory state store (plan "Interface contracts → State").
 *
 * Pure ES module (it imports only the dependency-free policy.js and fair-range.js), so it
 * runs unchanged in the browser and under node --test. Every action replaces the state with a new deep-frozen object (inputs are cloned first,
 * so callers' objects are never frozen or aliased), then notifies subscribers.
 *
 * Shapes shared with sibling modules are type imports so they cannot drift: settings and
 * policy values follow policy.js (`state.settings` goes straight into diffSettingsFromPolicy
 * and computeFairRange); tender, schedule lines, excluded matches and suppliers, the check
 * record and the fingerprint follow fingerprint.js (pass `Object.values(state.receipts)` as
 * buildCheckRecord's receipts, and diffSettingsFromPolicy's output as its settingsChanges);
 * receipts and results follow fair-range.js. `state.schedule.lines`, `state.suppliers`,
 * `state.excludedMatches` and `state.receipts` go into computeFairRange without reshaping.
 */

import { findReceiptProblem } from "./fair-range.js";
import { DEFAULT_POLICY } from "./policy.js";

// ---------------------------------------------------------------------------
// Types shared with other modules (import with `import("./state.js").Tender` etc.)
// ---------------------------------------------------------------------------

/**
 * Tender header fields from the pricing schedule CSV top rows (`tenderNumber`,
 * `deliveryTown`, `bidderName`, optional `municipality` and `tenderDescription`).
 * `tenderNumber` and `bidderName` must never enter model context (see selectModelSafeView).
 * @typedef {import("./fingerprint.js").Tender} Tender
 */

/**
 * One priced line of the bidder's schedule: `line`, `description`, `quantity`, `unit`,
 * `unitPriceInclVatCents` (integer cents, VAT-inclusive, delivered).
 * @typedef {import("./fingerprint.js").ScheduleLine} ScheduleLine
 */

/**
 * @typedef {object} Schedule
 * @property {string} fileName Original bid file name (printed in the Integrity section).
 * @property {string} fileSha256 Lower-case hex SHA-256 of the original file bytes.
 * @property {ScheduleLine[]} lines
 */

/**
 * Policy values (basis points, plus the small-order quantity), e.g. DEFAULT_POLICY.
 * @typedef {import("./policy.js").PolicyValues} PolicySettings
 */

/**
 * Settings the user may change (VAT is fixed by law, so it is not adjustable).
 * @typedef {'paymentDelayAllowanceBp'|'handlingAllowanceBp'|'smallOrderAllowanceBp'|'smallOrderBelowQuantity'|'significantlyAboveThresholdBp'} SettingField
 */

/**
 * Reason for one setting that differs from policy: `{setting, reason}`. The full diff
 * (`{setting, policyValue, settingValue, reason}`) is derived by diffSettingsFromPolicy.
 * @typedef {import("./policy.js").SettingChangeReason} SettingChangeReason
 */

/**
 * Every policy value as applied, plus one reason entry per setting that differs from policy.
 * @typedef {PolicySettings & { changes: SettingChangeReason[] }} Settings
 */

/**
 * @typedef {object} Supplier
 * @property {string} id e.g. "bulkline".
 * @property {string} name e.g. "Bulkline Wholesale".
 * @property {string} origin Supplier site origin, e.g. "http://localhost:8081".
 * @property {string} agentName e.g. "bulkline_quotes".
 * @property {boolean} included
 * @property {string|null} excludeReason Required (non-empty) when excluded, null when included.
 */

/**
 * A supplier as passed to createStore/setSuppliers; `included` defaults to true.
 * @typedef {Omit<Supplier, 'included'|'excludeReason'> & Partial<Pick<Supplier, 'included'|'excludeReason'>>} SupplierInput
 */

/**
 * A single supplier comparable the user removed from one line's fair range:
 * `{line, supplierId, sku, reason}`.
 * @typedef {import("./fingerprint.js").ExcludedMatch} ExcludedMatch
 */

/**
 * An excluded market supplier as the check record lists it: `{supplierId, supplierName, reason}`.
 * Derived from `suppliers` by selectExcludedSuppliers.
 * @typedef {import("./fingerprint.js").ExcludedSupplier} ExcludedSupplier
 */

/** @typedef {'allow'|'always'|'decline'} ConsentChoice */

/**
 * The user's answer on a permission card. onConsent only reuses it when both
 * `peerOrigin` and `requestText` match the live request exactly.
 * @typedef {object} ConsentApproval
 * @property {string} peerOrigin
 * @property {string} requestText
 * @property {ConsentChoice} choice
 */

/**
 * @typedef {object} ConsentState
 * @property {Record<string, ConsentApproval>} approvals Keyed by peer origin.
 */

/** @typedef {'idle'|'awaiting_consent'|'running'|'done'|'failed'} RunStatus */

/**
 * @typedef {object} Run
 * @property {string|null} id Null before the first run (status 'idle').
 * @property {RunStatus} status
 * @property {string} [error] Set only when status is 'failed'.
 */

/**
 * Raw `quote_items` result captured by the tap (plan "Interface contracts → Receipt"),
 * including `noDeliveryReason` (null when the supplier delivers to the town).
 * @typedef {import("./fair-range.js").Receipt} Receipt
 */

/**
 * computeFairRange output: `lines`, `totals`, `supplierMatchCounts`, `supplierStatuses`,
 * `settingsChanges`.
 * @typedef {import("./fair-range.js").FairRangeResult} Results
 */

/**
 * Model-written prose for the clarification letter; code renders addressee, lines and prices.
 * Shape is provisional until the report task (3.2) settles it.
 * @typedef {object} ReportDraft
 * @property {string[]} letterProseParagraphs
 */

/**
 * Canonical check record built by fingerprint.js buildCheckRecord(); the store only holds it.
 * @typedef {import("./fingerprint.js").CheckRecord} CheckRecord
 */

/**
 * `{fullHash, shortCode}`: full 64-hex SHA-256 (report annex) and "TL-" + 12 hex (display).
 * @typedef {import("./fingerprint.js").Fingerprint} Fingerprint
 */

/**
 * @typedef {object} TenderLensState
 * @property {Tender|null} tender
 * @property {Schedule|null} schedule
 * @property {PolicySettings} policySettings The published policy (DEFAULT_POLICY) changes are measured against.
 * @property {Settings} settings
 * @property {Supplier[]} suppliers
 * @property {ExcludedMatch[]} excludedMatches
 * @property {ConsentState} consent
 * @property {Run} run
 * @property {Record<string, Receipt>} receipts Keyed by supplier origin; current run only; only
 *   receipts that passed findReceiptProblem.
 * @property {Record<string, string>} receiptProblems Why a supplier's reply was rejected, keyed by
 *   origin; current run only. Pass as computeFairRange `receiptProblemsByOrigin`.
 * @property {Record<string, string>} supplierAskFailureReasons Why a market supplier can no longer
 *   reply in this run (its asker agent failed, e.g. an AI provider error), keyed by origin;
 *   current run only. Such a supplier gets no receipt in this run, even a late one.
 * @property {Results|null} results
 * @property {boolean} resultsAreStale True when inputs changed after results were computed.
 * @property {ReportDraft|null} reportDraft
 * @property {CheckRecord|null} checkRecord
 * @property {Fingerprint|null} fingerprint
 */

/**
 * Outcome of actions scoped to a run id. Calls for an old run are ignored, not thrown,
 * because late replies from a previous run are expected and harmless.
 * @typedef {{ applied: true } | { applied: false, reason: 'not_current_run'|'run_not_running'|'supplier_not_included'|'invalid_receipt'|'supplier_ask_failed'|'supplier_already_replied' }} RunScopedOutcome
 */

/** @typedef {(state: TenderLensState) => void} StateListener */

// ---------------------------------------------------------------------------
// Validation helpers (fail fast with actionable messages)
// ---------------------------------------------------------------------------

/** @type {SettingField[]} */
const SETTING_FIELDS = [
  "paymentDelayAllowanceBp",
  "handlingAllowanceBp",
  "smallOrderAllowanceBp",
  "smallOrderBelowQuantity",
  "significantlyAboveThresholdBp",
];

const CONSENT_CHOICES = ["allow", "always", "decline"];
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * @param {unknown} value
 * @param {string} description
 * @returns {string}
 */
function requireNonEmptyString(value, description) {
  if (!isNonEmptyString(value)) {
    throw new Error(`${description} must be a non-empty string; got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} description
 * @param {number} minimum
 * @returns {number}
 */
function requireIntegerAtLeast(value, description, minimum) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${description} must be an integer ≥ ${minimum}; got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} description
 * @returns {Record<string, any>}
 */
function requireObject(value, description) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${description} must be an object.`);
  }
  return /** @type {Record<string, any>} */ (value);
}

/** @param {unknown} tender */
function validateTender(tender) {
  const header = requireObject(tender, "setTender: tender");
  for (const field of ["tenderNumber", "deliveryTown", "bidderName"]) {
    requireNonEmptyString(header[field], `setTender: tender.${field}`);
  }
  for (const field of ["municipality", "tenderDescription"]) {
    if (header[field] !== undefined && typeof header[field] !== "string") {
      throw new Error(`setTender: tender.${field} must be a string when present.`);
    }
  }
}

/** @param {unknown} schedule */
function validateSchedule(schedule) {
  const candidate = requireObject(schedule, "setSchedule: schedule");
  requireNonEmptyString(candidate.fileName, "setSchedule: schedule.fileName");
  if (typeof candidate.fileSha256 !== "string" || !SHA256_HEX_PATTERN.test(candidate.fileSha256)) {
    throw new Error("setSchedule: schedule.fileSha256 must be 64 lower-case hex digits.");
  }
  if (!Array.isArray(candidate.lines) || candidate.lines.length === 0) {
    throw new Error("setSchedule: schedule.lines must be a non-empty array.");
  }
  const seenLineNumbers = new Set();
  candidate.lines.forEach((scheduleLine, index) => {
    const lineObject = requireObject(scheduleLine, `setSchedule: schedule.lines[${index}]`);
    const lineNumber = requireIntegerAtLeast(lineObject.line, `setSchedule: schedule.lines[${index}].line`, 1);
    if (seenLineNumbers.has(lineNumber)) {
      throw new Error(`setSchedule: line ${lineNumber} appears more than once.`);
    }
    seenLineNumbers.add(lineNumber);
    requireNonEmptyString(lineObject.description, `setSchedule: line ${lineNumber} description`);
    requireNonEmptyString(lineObject.unit, `setSchedule: line ${lineNumber} unit`);
    requireIntegerAtLeast(lineObject.quantity, `setSchedule: line ${lineNumber} quantity`, 1);
    requireIntegerAtLeast(lineObject.unitPriceInclVatCents, `setSchedule: line ${lineNumber} unitPriceInclVatCents`, 0);
  });
}

/** @param {unknown} supplier @param {number} index */
function validateSupplier(supplier, index) {
  const candidate = requireObject(supplier, `setSuppliers: suppliers[${index}]`);
  for (const field of ["id", "name", "origin", "agentName"]) {
    requireNonEmptyString(candidate[field], `setSuppliers: suppliers[${index}].${field}`);
  }
}

/**
 * Deep-freezes a plain-data value in place and returns it.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nestedValue of Object.values(value)) deepFreeze(nestedValue);
  }
  return value;
}

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function cloneInput(value) {
  return structuredClone(value);
}

/**
 * @param {PolicySettings} policySettings
 * @returns {Settings}
 */
function settingsAtPolicy(policySettings) {
  return { ...policySettings, changes: [] };
}

/**
 * @param {Supplier[]} suppliers
 * @returns {Supplier[]}
 */
function suppliersAllIncluded(suppliers) {
  return suppliers.map((supplier) => ({ ...supplier, included: true, excludeReason: null }));
}

/**
 * Keeps only consent approvals for which `keepApproval` returns true.
 * @param {ConsentState} consent
 * @param {(approval: ConsentApproval) => boolean} keepApproval
 * @returns {ConsentState}
 */
function filterApprovals(consent, keepApproval) {
  return {
    approvals: Object.fromEntries(Object.entries(consent.approvals).filter(([, approval]) => keepApproval(approval))),
  };
}

/**
 * @template T
 * @param {Record<string, T>} record
 * @param {string} keyToDrop
 * @returns {Record<string, T>}
 */
function withoutKey(record, keyToDrop) {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== keyToDrop));
}

/** @param {ConsentApproval} approval */
const isAlwaysAllowApproval = (approval) => approval.choice === "always";

/** Outputs that belong to one run and are cleared when a new run starts. */
const CLEARED_RUN_OUTPUTS = Object.freeze({
  receipts: {},
  receiptProblems: {},
  supplierAskFailureReasons: {},
  results: null,
  resultsAreStale: false,
  reportDraft: null,
  checkRecord: null,
  fingerprint: null,
});

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Creates a TenderLens store. Settings start at, and changes are measured against, DEFAULT_POLICY.
 *
 * @param {object} [options]
 * @param {SupplierInput[]} [options.suppliers] Initial market suppliers (normally all included).
 * @param {() => string} [options.createRunId] Run id generator; defaults to crypto.randomUUID.
 */
export function createStore({ suppliers = [], createRunId = () => crypto.randomUUID() } = {}) {
  const frozenPolicySettings = deepFreeze(cloneInput(DEFAULT_POLICY));

  /** @type {TenderLensState} */
  let state = deepFreeze({
    tender: null,
    schedule: null,
    policySettings: frozenPolicySettings,
    settings: settingsAtPolicy(frozenPolicySettings),
    suppliers: [],
    excludedMatches: [],
    consent: { approvals: {} },
    run: { id: null, status: "idle" },
    ...CLEARED_RUN_OUTPUTS,
  });

  /** @type {Set<StateListener>} */
  const listeners = new Set();

  /** @param {Partial<TenderLensState>} changes */
  function commit(changes) {
    state = deepFreeze({ ...state, ...changes });
    for (const listener of [...listeners]) listener(state);
  }

  /**
   * Commits input changes that invalidate computed results: if results exist they are
   * flagged stale so no view silently shows numbers computed from older inputs.
   * @param {Partial<TenderLensState>} changes
   */
  function commitResultInput(changes) {
    commit({ ...changes, resultsAreStale: state.results !== null || state.resultsAreStale });
  }

  /** @param {string} actionName */
  function requireFreshResults(actionName) {
    if (state.results === null) {
      throw new Error(`${actionName}: no results yet; run a price check first.`);
    }
    if (state.resultsAreStale) {
      throw new Error(`${actionName}: results are stale (inputs changed); recompute results first.`);
    }
  }

  /**
   * @param {string} runId
   * @returns {RunScopedOutcome}
   */
  function checkCurrentRun(runId) {
    if (runId !== state.run.id) return { applied: false, reason: "not_current_run" };
    return { applied: true };
  }

  /** @param {string} supplierId */
  function findSupplierOrThrow(supplierId) {
    const supplier = state.suppliers.find((candidate) => candidate.id === supplierId);
    if (!supplier) throw new Error(`Unknown supplier id ${JSON.stringify(supplierId)}.`);
    return supplier;
  }

  /** @returns {TenderLensState} */
  function getState() {
    return state;
  }

  /**
   * @param {StateListener} listener Called with the new state after every action.
   * @returns {() => void} Unsubscribe.
   */
  function subscribe(listener) {
    if (typeof listener !== "function") throw new Error("subscribe: listener must be a function.");
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /** @param {Tender} tender */
  function setTender(tender) {
    validateTender(tender);
    commitResultInput({ tender: cloneInput(tender) });
  }

  /** @param {Schedule} schedule */
  function setSchedule(schedule) {
    validateSchedule(schedule);
    commitResultInput({ schedule: cloneInput(schedule) });
  }

  /**
   * Replaces the supplier list. Each supplier starts included unless given otherwise.
   * @param {SupplierInput[]} supplierList
   */
  function setSuppliers(supplierList) {
    if (!Array.isArray(supplierList)) throw new Error("setSuppliers: suppliers must be an array.");
    supplierList.forEach(validateSupplier);
    const supplierIds = supplierList.map((supplier) => supplier.id);
    if (new Set(supplierIds).size !== supplierIds.length) {
      throw new Error("setSuppliers: supplier ids must be unique.");
    }
    const normalisedSuppliers = supplierList.map((supplier) => {
      const included = supplier.included ?? true;
      const excludeReason = included ? null : requireNonEmptyString(supplier.excludeReason, `setSuppliers: exclude reason for ${supplier.id}`);
      return { ...cloneInput(supplier), included, excludeReason };
    });
    commitResultInput({ suppliers: normalisedSuppliers });
  }

  /**
   * Sets one fair-range setting. A value that differs from policy needs a reason, which is
   * recorded in `settings.changes` as `{setting, reason}` (one entry per setting, in policy
   * order). Setting a field back to its policy value removes its entry.
   * @param {SettingField} field
   * @param {number} value
   * @param {string} [reason]
   */
  function updateSetting(field, value, reason) {
    if (!SETTING_FIELDS.includes(field)) {
      throw new Error(`updateSetting: unknown setting ${JSON.stringify(field)}; expected one of ${SETTING_FIELDS.join(", ")}.`);
    }
    requireIntegerAtLeast(value, `updateSetting: ${field}`, 0);
    const otherChanges = state.settings.changes.filter((change) => change.setting !== field);
    /** @type {SettingChangeReason[]} */
    const changes =
      value === state.policySettings[field]
        ? otherChanges
        : [...otherChanges, { setting: field, reason: requireNonEmptyString(reason, `updateSetting: reason for changing ${field} from policy`).trim() }];
    const policyOrder = Object.keys(state.policySettings);
    changes.sort((first, second) => policyOrder.indexOf(first.setting) - policyOrder.indexOf(second.setting));
    commitResultInput({ settings: { ...state.settings, [field]: value, changes } });
  }

  /**
   * Includes or excludes a market supplier. Excluding requires a reason; including clears it.
   * @param {string} supplierId
   * @param {boolean} included
   * @param {string} [reason]
   */
  function setSupplierIncluded(supplierId, included, reason) {
    findSupplierOrThrow(supplierId);
    if (typeof included !== "boolean") throw new Error("setSupplierIncluded: included must be a boolean.");
    const excludeReason = included ? null : requireNonEmptyString(reason, `setSupplierIncluded: reason for excluding ${supplierId}`).trim();
    commitResultInput({
      suppliers: state.suppliers.map((supplier) => (supplier.id === supplierId ? { ...supplier, included, excludeReason } : supplier)),
    });
  }

  /** @param {ExcludedMatch} excludedMatch */
  function addExcludedMatch(excludedMatch) {
    const candidate = requireObject(excludedMatch, "addExcludedMatch: excludedMatch");
    const line = requireIntegerAtLeast(candidate.line, "addExcludedMatch: line", 1);
    const supplierId = requireNonEmptyString(candidate.supplierId, "addExcludedMatch: supplierId");
    findSupplierOrThrow(supplierId);
    const sku = requireNonEmptyString(candidate.sku, `addExcludedMatch: sku for line ${line} from ${supplierId}`);
    const reason = requireNonEmptyString(candidate.reason, `addExcludedMatch: reason for excluding line ${line} from ${supplierId}`).trim();
    if (state.excludedMatches.some((existing) => existing.line === line && existing.supplierId === supplierId)) {
      throw new Error(`addExcludedMatch: line ${line} from ${supplierId} is already excluded.`);
    }
    commitResultInput({ excludedMatches: [...state.excludedMatches, { line, supplierId, sku, reason }] });
  }

  /**
   * @param {number} line
   * @param {string} supplierId
   */
  function removeExcludedMatch(line, supplierId) {
    const remainingMatches = state.excludedMatches.filter((existing) => !(existing.line === line && existing.supplierId === supplierId));
    if (remainingMatches.length === state.excludedMatches.length) {
      throw new Error(`removeExcludedMatch: line ${line} from ${supplierId} is not excluded.`);
    }
    commitResultInput({ excludedMatches: remainingMatches });
  }

  /**
   * Stores the user's permission-card answer for a peer origin (replacing any earlier one).
   * @param {ConsentApproval} approval
   */
  function recordConsent(approval) {
    const candidate = requireObject(approval, "recordConsent: approval");
    const peerOrigin = requireNonEmptyString(candidate.peerOrigin, "recordConsent: peerOrigin");
    const requestText = requireNonEmptyString(candidate.requestText, "recordConsent: requestText");
    if (!CONSENT_CHOICES.includes(candidate.choice)) {
      throw new Error(`recordConsent: choice must be one of ${CONSENT_CHOICES.join(", ")}; got ${JSON.stringify(candidate.choice)}.`);
    }
    commit({ consent: { approvals: { ...state.consent.approvals, [peerOrigin]: { peerOrigin, requestText, choice: candidate.choice } } } });
  }

  /**
   * "Forget always-allow choices": removes only stored 'always' approvals. One-time
   * 'allow'/'decline' answers belong to the current run and are cleared by startRun.
   */
  function forgetAlwaysAllowChoices() {
    commit({ consent: filterApprovals(state.consent, (approval) => !isAlwaysAllowApproval(approval)) });
  }

  /**
   * Starts a new price-check run in status 'awaiting_consent' (permission cards are shown
   * next). Clears receipts and every run output, and drops one-time consent answers so a
   * previous run's 'allow' is never reused; 'always' choices are kept.
   * @returns {string} The new run id.
   */
  function startRun() {
    const runId = requireNonEmptyString(createRunId(), "startRun: generated run id");
    if (runId === state.run.id) throw new Error("startRun: run id generator returned the current run id again.");
    commit({
      ...CLEARED_RUN_OUTPUTS,
      run: { id: runId, status: "awaiting_consent" },
      consent: filterApprovals(state.consent, isAlwaysAllowApproval),
    });
    return runId;
  }

  /**
   * Moves the current run from 'awaiting_consent' to 'running' (consent collected, turn started).
   * @param {string} runId
   * @returns {RunScopedOutcome}
   */
  function markRunRunning(runId) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    if (state.run.status !== "awaiting_consent") {
      throw new Error(`markRunRunning: run ${runId} is ${state.run.status}, expected awaiting_consent.`);
    }
    commit({ run: { id: runId, status: "running" } });
    return outcome;
  }

  /**
   * Records a captured `quote_items` receipt for a supplier origin. Ignored (not thrown)
   * when the run is no longer current, isn't running, or the origin isn't an included
   * supplier, or the supplier was already marked failed in this run (recordSupplierAskFailure:
   * a late reply must not change results the page already computed without it).
   * A receipt that fails findReceiptProblem is not stored: its reason goes into
   * `receiptProblems` (shown as "could not read reply") and `invalid_receipt` is returned,
   * so only valid receipts can reach computeFairRange and the check record.
   * @param {string} runId
   * @param {string} origin
   * @param {unknown} receipt
   * @returns {RunScopedOutcome}
   */
  function recordReceipt(runId, origin, receipt) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    if (state.run.status !== "running") return { applied: false, reason: "run_not_running" };
    const supplier = state.suppliers.find((candidate) => candidate.origin === origin && candidate.included);
    if (!supplier) return { applied: false, reason: "supplier_not_included" };
    if (Object.hasOwn(state.supplierAskFailureReasons, origin)) return { applied: false, reason: "supplier_ask_failed" };
    if (state.tender === null || state.schedule === null) {
      throw new Error("recordReceipt: a run needs the tender and schedule loaded first.");
    }
    const otherReceipts = withoutKey(state.receipts, origin);
    const otherProblems = withoutKey(state.receiptProblems, origin);
    const receiptProblem = findReceiptProblem(receipt, {
      supplierId: supplier.id,
      deliveryTown: state.tender.deliveryTown,
      scheduleLines: state.schedule.lines,
    });
    if (receiptProblem !== null) {
      commit({ receipts: otherReceipts, receiptProblems: { ...otherProblems, [origin]: receiptProblem } });
      return { applied: false, reason: "invalid_receipt" };
    }
    commit({ receipts: { ...otherReceipts, [origin]: cloneInput(/** @type {Receipt} */ (receipt)) }, receiptProblems: otherProblems });
    return outcome;
  }

  /**
   * Marks an included market supplier as unable to reply in the running run (its asker agent
   * failed), with a user-safe reason. Ignored when the run is not current or not running, the
   * origin isn't an included supplier, or a reply (valid or not) was already captured.
   * @param {string} runId
   * @param {string} origin
   * @param {string} reason
   * @returns {RunScopedOutcome}
   */
  function recordSupplierAskFailure(runId, origin, reason) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    const trimmedReason = requireNonEmptyString(reason, "recordSupplierAskFailure: reason").trim();
    if (state.run.status !== "running") return { applied: false, reason: "run_not_running" };
    if (!state.suppliers.some((candidate) => candidate.origin === origin && candidate.included)) return { applied: false, reason: "supplier_not_included" };
    if (Object.hasOwn(state.receipts, origin) || Object.hasOwn(state.receiptProblems, origin)) return { applied: false, reason: "supplier_already_replied" };
    commit({ supplierAskFailureReasons: { ...state.supplierAskFailureReasons, [origin]: trimmedReason } });
    return outcome;
  }

  /**
   * Marks the current run done.
   * @param {string} runId
   * @returns {RunScopedOutcome}
   */
  function finishRun(runId) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    if (state.run.status !== "running") {
      throw new Error(`finishRun: run ${runId} is ${state.run.status}, expected running.`);
    }
    commit({ run: { id: runId, status: "done" } });
    return outcome;
  }

  /**
   * Marks the current run failed with a user-safe error message.
   * @param {string} runId
   * @param {string} error
   * @returns {RunScopedOutcome}
   */
  function failRun(runId, error) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    commit({ run: { id: runId, status: "failed", error: requireNonEmptyString(error, "failRun: error") } });
    return outcome;
  }

  /**
   * Stores freshly computed results for the current run (also used for recomputation after
   * a decline or an exclusion). Clears the stale flag and the outputs derived from older
   * results. Ignored for an old run id.
   * @param {string} runId
   * @param {Results} results
   * @returns {RunScopedOutcome}
   */
  function setResults(runId, results) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    const candidate = requireObject(results, "setResults: results");
    if (!Array.isArray(candidate.lines)) throw new Error("setResults: results.lines must be an array.");
    if (!Array.isArray(candidate.supplierStatuses)) throw new Error("setResults: results.supplierStatuses must be an array.");
    requireObject(candidate.totals, "setResults: results.totals");
    commit({ results: cloneInput(results), resultsAreStale: false, reportDraft: null, checkRecord: null, fingerprint: null });
    return outcome;
  }

  /**
   * @param {string} runId
   * @param {ReportDraft} reportDraft
   * @returns {RunScopedOutcome}
   */
  function setReportDraft(runId, reportDraft) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    requireFreshResults("setReportDraft");
    const candidate = requireObject(reportDraft, "setReportDraft: reportDraft");
    if (!Array.isArray(candidate.letterProseParagraphs)) {
      throw new Error("setReportDraft: reportDraft.letterProseParagraphs must be an array of strings.");
    }
    commit({ reportDraft: cloneInput(reportDraft) });
    return outcome;
  }

  /**
   * @param {string} runId
   * @param {CheckRecord} checkRecord
   * @returns {RunScopedOutcome}
   */
  function setCheckRecord(runId, checkRecord) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    requireFreshResults("setCheckRecord");
    requireObject(checkRecord, "setCheckRecord: checkRecord");
    commit({ checkRecord: cloneInput(checkRecord) });
    return outcome;
  }

  /**
   * @param {string} runId
   * @param {Fingerprint} fingerprint
   * @returns {RunScopedOutcome}
   */
  function setFingerprint(runId, fingerprint) {
    const outcome = checkCurrentRun(runId);
    if (!outcome.applied) return outcome;
    requireFreshResults("setFingerprint");
    if (state.checkRecord === null) throw new Error("setFingerprint: no check record; set the check record first.");
    const candidate = requireObject(fingerprint, "setFingerprint: fingerprint");
    if (typeof candidate.fullHash !== "string" || !SHA256_HEX_PATTERN.test(candidate.fullHash)) {
      throw new Error("setFingerprint: fullHash must be 64 lower-case hex digits.");
    }
    requireNonEmptyString(candidate.shortCode, "setFingerprint: shortCode");
    commit({ fingerprint: { fullHash: candidate.fullHash, shortCode: candidate.shortCode } });
    return outcome;
  }

  /**
   * Back to a blank check: clears tender, schedule, exclusions, run and outputs; settings
   * return to policy and every supplier is included again. Keeps the supplier list and
   * 'always' consent choices (those are cleared only by forgetAlwaysAllowChoices).
   */
  function resetForNewCheck() {
    commit({
      ...CLEARED_RUN_OUTPUTS,
      tender: null,
      schedule: null,
      settings: settingsAtPolicy(state.policySettings),
      suppliers: suppliersAllIncluded(state.suppliers),
      excludedMatches: [],
      consent: filterApprovals(state.consent, isAlwaysAllowApproval),
      run: { id: null, status: "idle" },
    });
  }

  if (suppliers.length > 0) setSuppliers(suppliers);

  return {
    getState,
    subscribe,
    setTender,
    setSchedule,
    setSuppliers,
    updateSetting,
    setSupplierIncluded,
    addExcludedMatch,
    removeExcludedMatch,
    recordConsent,
    forgetAlwaysAllowChoices,
    startRun,
    markRunRunning,
    recordReceipt,
    recordSupplierAskFailure,
    finishRun,
    failRun,
    setResults,
    setReportDraft,
    setCheckRecord,
    setFingerprint,
    resetForNewCheck,
  };
}

/** @typedef {ReturnType<typeof createStore>} TenderLensStore */

/**
 * Excluded market suppliers in the check record's shape (supplier list order).
 * @param {TenderLensState} state
 * @returns {ExcludedSupplier[]}
 */
export function selectExcludedSuppliers(state) {
  return state.suppliers
    .filter((supplier) => !supplier.included)
    .map((supplier) => ({ supplierId: supplier.id, supplierName: supplier.name, reason: /** @type {string} */ (supplier.excludeReason) }));
}

/**
 * Origins the user declined on a permission card, for computeFairRange `declinedOrigins`.
 * (Excluded suppliers are auto-declined without a card and reach computeFairRange via
 * `included: false` instead.)
 * @param {TenderLensState} state
 * @returns {string[]}
 */
export function selectDeclinedOrigins(state) {
  return Object.values(state.consent.approvals)
    .filter((approval) => approval.choice === "decline")
    .map((approval) => approval.peerOrigin);
}

/**
 * Results without free-text reasons: user-written exclusion or setting reasons could name
 * the bidder, so only supplier ids and statuses are kept.
 * @typedef {object} ModelSafeResults
 * @property {Results['lines']} lines
 * @property {Results['totals']} totals
 * @property {Array<{ supplierId: string, status: Results['supplierStatuses'][number]['status'] }>} supplierStatuses
 */

/**
 * @typedef {object} ModelSafeView
 * @property {Array<Pick<ScheduleLine, 'line'|'description'|'quantity'|'unit'|'unitPriceInclVatCents'>>} lines
 * @property {ModelSafeResults|null} results
 * @property {boolean} resultsAreStale
 */

/**
 * The only state the AI model may see (used by `get_results`): schedule lines, prices and
 * results. Built from an allow-list so bidder name, tender number and anything added to
 * state later never reach model context by accident.
 * @param {TenderLensState} state
 * @returns {ModelSafeView}
 */
export function selectModelSafeView(state) {
  const lines = (state.schedule?.lines ?? []).map(({ line, description, quantity, unit, unitPriceInclVatCents }) => ({
    line,
    description,
    quantity,
    unit,
    unitPriceInclVatCents,
  }));
  const results = state.results === null ? null : pickResultFields(state.results);
  return { lines, results, resultsAreStale: state.resultsAreStale };
}

/**
 * @param {Results} results
 * @returns {ModelSafeResults}
 */
function pickResultFields(results) {
  return {
    lines: results.lines.map((resultLine) => ({
      line: resultLine.line,
      description: resultLine.description,
      unit: resultLine.unit,
      qty: resultLine.qty,
      bidUnitCents: resultLine.bidUnitCents,
      comparables: resultLine.comparables.map((comparable) => ({
        supplierId: comparable.supplierId,
        sku: comparable.sku,
        productName: comparable.productName,
        match: comparable.match,
        unitPriceExclVatCents: comparable.unitPriceExclVatCents,
        deliveryCents: comparable.deliveryCents,
        deliveryPerUnitCents: comparable.deliveryPerUnitCents,
        deliveredInclVatCents: comparable.deliveredInclVatCents,
      })),
      bottomCents: resultLine.bottomCents,
      topCents: resultLine.topCents,
      rating: resultLine.rating,
      percentAbove: resultLine.percentAbove,
      amountAboveCents: resultLine.amountAboveCents,
    })),
    totals: {
      bidTotalCents: results.totals.bidTotalCents,
      amountAboveCents: results.totals.amountAboveCents,
      amountAbovePercentOfBidTotal: results.totals.amountAbovePercentOfBidTotal,
      linesAboveRange: results.totals.linesAboveRange,
      ratingCounts: { ...results.totals.ratingCounts },
      closeMatchCount: results.totals.closeMatchCount,
    },
    supplierStatuses: results.supplierStatuses.map(({ supplierId, status }) => ({ supplierId, status })),
  };
}
