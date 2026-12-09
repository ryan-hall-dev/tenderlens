// @ts-check
/**
 * Turn orchestration for TenderLens (plan "Agent flow").
 *
 * - Turns are started by page events, through the runtime's own chat (`#ns-input` +
 *   `#ns-send`), and only when no turn is active (`.ns-inputbar[data-turn-active="true"]`
 *   absent). Completion comes from the trace's `run` span end; a 120-second watchdog is the
 *   hard cap (the runtime's 90 s deadline is only checked when new calls start).
 * - Turn 1 "Start price check": the page builds the request text and collects consent on
 *   permission cards first. Then, in one turn, bid_checker calls the four asker agents
 *   (ask_*, tender_lens.hocon) at the same time; each reads the request text through
 *   get_supplier_request and asks its market supplier. bid_checker then calls
 *   compute_fair_range. The receipt tap captures the replies. After the turn, code (not the
 *   model) computes the fair range, the check record and the fingerprint. Every remote call
 *   starts within seconds of the turn starting, far inside the 90 s deadline.
 * - An asker whose agent run ends in an error (e.g. its model call got HTTP 502; the runtime
 *   never retries a model call) can't produce a reply in this run: its market supplier is
 *   marked failed with a reason at once, and is not asked again in this run. Once every
 *   other asked supplier has replied, the page stops waiting for the turn and computes the
 *   results from the replies it has, like after the watchdog (the abandoned turn's later
 *   network calls are declined; a late reply from the failed supplier is ignored).
 * - Turn 2 "Draft clarification request": the model reads the model-safe results and writes
 *   the letter's prose paragraphs through build_report.
 * - Every outcome is published as a `tl:run-status` event with user-safe text.
 */

import { formatRequest } from "../../shared/request-format.js";
import { computeFairRange } from "../fair-range.js";
import { buildCheckRecord, computeFingerprint } from "../fingerprint.js";
import { selectDeclinedOrigins, selectExcludedSuppliers } from "../state.js";
import { collectConsentBeforeRun } from "./consent.js";

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Supplier} Supplier */
/** @typedef {import("../fair-range.js").FairRangeResult} FairRangeResult */
/** @typedef {import("./tap.js").ReceiptTap} ReceiptTap */
/** @typedef {import("./tap.js").TapRunReport} TapRunReport */
/** @typedef {import("./consent.js").AskForConsent} AskForConsent */

export const PRICE_CHECK_TURN_TEXT = "Start the price check.";
export const DRAFT_REQUEST_TURN_TEXT = "Draft the clarification request.";
export const TURN_WATCHDOG_MILLISECONDS = 120_000;
/** How long the runtime may take to start a turn after Send before the page gives up. */
export const TURN_START_TIMEOUT_MILLISECONDS = 5_000;
export const RUN_STATUS_EVENT_NAME = "tl:run-status";

/**
 * @typedef {'publisher_budget_exhausted' | 'upstream_unavailable' | 'turn_timeout' | 'turn_failed'
 *   | 'assistant_not_connected' | 'busy' | 'not_ready' | 'declined_supplier' | 'request_text_mismatch'
 *   | 'could_not_read_reply' | 'missing_receipts' | 'no_draft' | 'schedule_changed'} RunIssueCode
 */

/**
 * @typedef {object} RunIssue
 * @property {RunIssueCode} code
 * @property {string} message user-safe; never holds request text, bidder name or tender number
 * @property {string} [supplierId]
 */

/**
 * A link or button the UI offers with the message: "use your own key" opens the AI model
 * settings view; "retry" repeats the turn.
 * @typedef {{ kind: 'open_settings', label: string, view: 'settings' } | { kind: 'retry', label: string, eventName: string }} RecoveryAction
 */

/**
 * Detail of a `tl:run-status` event.
 * @typedef {object} RunStatusDetail
 * @property {'price-check' | 'draft-request' | 'recalculate'} turn
 * @property {'awaiting_consent' | 'running' | 'done' | 'failed' | 'busy' | 'not_ready'} status
 * @property {string} message user-safe text for the page's live region
 * @property {string | null} [runId]
 * @property {RunIssueCode} [errorCode] the most important issue, when there is one
 * @property {RunIssue[]} [issues]
 * @property {RecoveryAction} [recoveryAction]
 * @property {string} [fingerprintShortCode]
 */

// ---------------------------------------------------------------------------
// Chat turns through the runtime's own input
// ---------------------------------------------------------------------------

/**
 * The runtime renders `data-turn-active="false"` when idle and `"true"` during a turn.
 * @param {Pick<Document, "querySelector">} [documentRef]
 */
export function isAgentTurnActive(documentRef = document) {
  return documentRef.querySelector('.ns-inputbar[data-turn-active="true"]') !== null;
}

/** The texts the page itself sends as turns (the runtime leaves one in the box if it refuses to start). */
const PAGE_TURN_TEXTS = [PRICE_CHECK_TURN_TEXT, DRAFT_REQUEST_TURN_TEXT];

/**
 * True when the visitor has typed into the runtime chat box and not sent it yet; the page
 * never overwrites that text with a turn of its own. One of the page's own turn texts left
 * in the box doesn't count.
 * @param {Pick<Document, "querySelector">} [documentRef]
 */
export function hasUnsentChatText(documentRef = document) {
  const chatInput = /** @type {HTMLInputElement | null} */ (documentRef.querySelector("#ns-input"));
  const typedText = typeof chatInput?.value === "string" ? chatInput.value.trim() : "";
  return typedText !== "" && !PAGE_TURN_TEXTS.includes(typedText);
}

export const UNSENT_CHAT_TEXT_MESSAGE = "You have an unsent message in the assistant's chat box. Send or clear it, then try again.";

/** Thrown by startTurnThroughChat instead of overwriting the visitor's unsent chat text. */
export class UnsentChatTextError extends Error {
  constructor() {
    super(UNSENT_CHAT_TEXT_MESSAGE);
    this.name = "UnsentChatTextError";
  }
}

/**
 * @typedef {object} ModelCallFailure
 * @property {number | null} httpStatus
 * @property {string} error
 */

/**
 * @typedef {object} TurnResult
 * @property {'ok' | 'error' | 'timeout' | 'not_started' | 'stopped_waiting'} status 'not_started':
 *   no matching run span began within TURN_START_TIMEOUT_MILLISECONDS of pressing Send;
 *   'stopped_waiting': the caller's stopWaitingSignal fired before the turn ended (the
 *   runtime may still be running it)
 * @property {string} [error] runtime error text (may be a publisher's plain-text refusal)
 * @property {number} durationMilliseconds
 * @property {ModelCallFailure[]} modelCallFailures failed model calls seen during the turn
 */

/**
 * Types the turn text into the runtime chat and presses Send, then waits for that turn's
 * `run` span to end. Resolves (never rejects) with `status: 'not_started'` when the runtime
 * doesn't start the turn within the start timeout (e.g. no AI model configured), and with
 * `status: 'timeout'` after the watchdog.
 * @param {object} options
 * @param {EventTarget} options.trace `boot().trace`
 * @param {string} options.turnText
 * @param {number} [options.watchdogMilliseconds]
 * @param {number} [options.startTimeoutMilliseconds]
 * @param {AbortSignal} [options.stopWaitingSignal] resolves with `status: 'stopped_waiting'`
 *   when it fires, without waiting for the turn to end
 * @param {Pick<Document, "querySelector">} [options.documentRef]
 * @returns {Promise<TurnResult>}
 * @throws {Error} when the chat is not mounted or a turn is already active
 * @throws {UnsentChatTextError} when the visitor has unsent text in the chat box
 */
export function startTurnThroughChat({
  trace,
  turnText,
  watchdogMilliseconds = TURN_WATCHDOG_MILLISECONDS,
  startTimeoutMilliseconds = TURN_START_TIMEOUT_MILLISECONDS,
  stopWaitingSignal,
  documentRef = document,
}) {
  const chatInput = /** @type {HTMLInputElement | null} */ (documentRef.querySelector("#ns-input"));
  const sendButton = /** @type {HTMLButtonElement | null} */ (documentRef.querySelector("#ns-send"));
  if (!documentRef.querySelector(".ns-inputbar") || !chatInput || !sendButton) {
    throw new Error("The runtime chat (#ns-input, #ns-send, .ns-inputbar) is not mounted.");
  }
  if (isAgentTurnActive(documentRef)) throw new Error("An agent turn is already running.");
  if (hasUnsentChatText(documentRef)) throw new UnsentChatTextError();
  const trimmedTurnText = turnText.trim();
  const startedAt = Date.now();
  return new Promise((resolve) => {
    /** @type {string | null} */
    let runSpanId = null;
    /** @type {ModelCallFailure[]} */
    const modelCallFailures = [];
    const finish = (/** @type {Omit<TurnResult, 'durationMilliseconds' | 'modelCallFailures'>} */ outcome) => {
      trace.removeEventListener("event", onTraceEvent);
      stopWaitingSignal?.removeEventListener("abort", onStopWaiting);
      clearTimeout(watchdogTimer);
      clearTimeout(startTimer);
      resolve({ ...outcome, durationMilliseconds: Date.now() - startedAt, modelCallFailures });
    };
    const onTraceEvent = (/** @type {Event} */ event) => {
      const traceEvent = /** @type {CustomEvent} */ (event).detail;
      if (traceEvent?.kind === "run") {
        if (traceEvent.phase === "start" && runSpanId === null && traceEvent.input === trimmedTurnText) {
          runSpanId = traceEvent.id;
          clearTimeout(startTimer);
        } else if (traceEvent.phase === "end" && runSpanId !== null && traceEvent.id === runSpanId) {
          finish(traceEvent.status === "ok" ? { status: "ok" } : { status: "error", error: String(traceEvent.error ?? "The agent turn failed.") });
        }
      } else if (runSpanId !== null && traceEvent?.kind === "model_call" && traceEvent.phase === "end" && traceEvent.status === "error") {
        modelCallFailures.push({ httpStatus: Number.isInteger(traceEvent.httpStatus) ? traceEvent.httpStatus : null, error: String(traceEvent.error ?? "") });
      }
    };
    const watchdogTimer = setTimeout(
      () => finish({ status: "timeout", error: `The agent turn did not finish within ${Math.round(watchdogMilliseconds / 1000)} seconds.` }),
      watchdogMilliseconds,
    );
    const startTimer = setTimeout(() => {
      if (runSpanId !== null) return;
      // The runtime keeps the text in the box when it refuses to start (e.g. no model set).
      if (chatInput.value.trim() === trimmedTurnText) chatInput.value = "";
      finish({ status: "not_started", error: "The assistant didn't start. Check the AI model settings, then try again." });
    }, startTimeoutMilliseconds);
    const onStopWaiting = () => finish({ status: "stopped_waiting" });
    trace.addEventListener("event", onTraceEvent);
    stopWaitingSignal?.addEventListener("abort", onStopWaiting, { once: true });
    chatInput.value = trimmedTurnText;
    sendButton.click();
  });
}

const LLM_HTTP_STATUS_PATTERN = /^LLM HTTP (\d{3})\b/;

/**
 * @param {ModelCallFailure} failure
 * @returns {number | null}
 */
function httpStatusOfFailure(failure) {
  if (failure.httpStatus !== null) return failure.httpStatus;
  const statusMatch = LLM_HTTP_STATUS_PATTERN.exec(failure.error);
  return statusMatch ? Number(statusMatch[1]) : null;
}

/**
 * Explains why a turn failed, from the failed model calls and the run's error.
 * - 429 from the site-paid model: the router's plain-text refusal, plus "use your own key".
 * - 5xx (e.g. a transient 502 "All upstream providers failed"): offer to try again.
 * @param {TurnResult} turnResult
 * @param {string} retryEventName event the UI dispatches to try again
 * @returns {{ issue: RunIssue, recoveryAction: RecoveryAction } | null} null when the turn ended ok
 */
export function classifyTurnFailure(turnResult, retryEventName) {
  /** @type {RecoveryAction} */
  const retryAction = { kind: "retry", label: "Try again", eventName: retryEventName };
  const budgetFailure = turnResult.modelCallFailures.find((failure) => httpStatusOfFailure(failure) === 429);
  if (budgetFailure) {
    return {
      issue: { code: "publisher_budget_exhausted", message: budgetFailure.error.trim() || "The site-paid AI model has reached its limit for now." },
      recoveryAction: { kind: "open_settings", label: "Use your own key", view: "settings" },
    };
  }
  const upstreamFailure = turnResult.modelCallFailures.find((failure) => (httpStatusOfFailure(failure) ?? 0) >= 500);
  if (upstreamFailure) {
    return {
      issue: { code: "upstream_unavailable", message: `The AI model's provider had a temporary problem (HTTP ${httpStatusOfFailure(upstreamFailure)}). Try again in a moment.` },
      recoveryAction: retryAction,
    };
  }
  if (turnResult.status === "not_started") {
    return {
      issue: { code: "assistant_not_connected", message: turnResult.error ?? "The assistant didn't start. Check the AI model settings, then try again." },
      recoveryAction: { kind: "open_settings", label: "Open AI model settings", view: "settings" },
    };
  }
  if (turnResult.status === "timeout") {
    return { issue: { code: "turn_timeout", message: turnResult.error ?? "The agent turn took too long." }, recoveryAction: retryAction };
  }
  if (turnResult.status === "error") {
    return { issue: { code: "turn_failed", message: `The agent stopped: ${turnResult.error || "unknown error"}` }, recoveryAction: retryAction };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Deterministic steps (no model involved)
// ---------------------------------------------------------------------------

/**
 * The exact request text every market supplier gets: delivery town plus line, quantity and
 * description. Never prices, bidder name or tender number.
 * @param {TenderLensState} state
 * @returns {string}
 */
export function buildSupplierRequestText(state) {
  if (state.tender === null || state.schedule === null) throw new Error("Load the tender details and pricing schedule first.");
  return formatRequest({
    town: state.tender.deliveryTown,
    lines: state.schedule.lines.map(({ line, quantity, description }) => ({ line, quantity, description })),
  });
}

/**
 * Rates every line from the receipts the tap stored (shared by compute_fair_range, the
 * post-turn step and recalculation, so all three always agree). A supplier without a reply
 * whose asker failed gets that failure as its status reason.
 * @param {TenderLensState} state
 * @param {string} expectedRequestText the text sent in this run
 * @returns {FairRangeResult}
 */
export function computeResultsFromState(state, expectedRequestText) {
  if (state.tender === null || state.schedule === null) throw new Error("Load the tender details and pricing schedule first.");
  const results = computeFairRange({
    lines: state.schedule.lines,
    receiptsByOrigin: state.receipts,
    receiptProblemsByOrigin: state.receiptProblems,
    suppliers: state.suppliers,
    excludedMatches: state.excludedMatches,
    declinedOrigins: selectDeclinedOrigins(state),
    settings: state.settings,
    expectedRequestText,
    deliveryTown: state.tender.deliveryTown,
  });
  return {
    ...results,
    supplierStatuses: results.supplierStatuses.map((supplierStatus) =>
      supplierStatus.status === "no_reply" && Object.hasOwn(state.supplierAskFailureReasons, supplierStatus.origin)
        ? { ...supplierStatus, statusReason: state.supplierAskFailureReasons[supplierStatus.origin] }
        : supplierStatus,
    ),
  };
}

/** Status reasons for a market supplier whose asker agent failed (shown on the page and report). */
export const SUPPLIER_ASKER_FAILURE_REASONS = Object.freeze({
  providerError: "AI provider error, no prices from this market supplier",
  siteFreeLimitReached: "the site's free AI limit was reached, no prices from this market supplier",
  stepFailed: "the AI step for this market supplier failed, no prices from it",
});

/** The runtime's model call `keySource` when the site pays for the model (runtime/llm.js). */
const SITE_PAID_KEY_SOURCE_PREFIX = "none: paid for by this site";
/** The runtime's message when the model router can't be reached (runtime/provider-error.js). */
const MODEL_ROUTER_UNREACHABLE_PATTERN = /^Couldn.t connect to the (local )?AI router/;
/** An HTTP status at the start of an error, as the OpenAI SDK (LangChain runner) writes it. */
const LEADING_HTTP_STATUS_PATTERN = /^(\d{3})\b/;

/**
 * Why an asker failed, in words for the visitor, from the asker's failed agent span and the
 * failed model call inside it (if the failure came from one):
 * - HTTP 5xx, or the model router couldn't be reached: an AI provider error;
 * - HTTP 429 on the site-paid model: the site's free limit (with the visitor's own key, a
 *   429 is their provider's limit, so an AI provider error);
 * - anything else (no key, a reply the runtime couldn't read, ...): the AI step failed.
 * @param {{ agentError: string, failedModelCall: { httpStatus?: unknown, error?: unknown, keySource?: unknown } | null }} failure
 * @returns {string}
 */
export function describeSupplierAskerFailure({ agentError, failedModelCall }) {
  const modelCallError = String(failedModelCall?.error ?? "");
  const modelCallHttpStatus = Number.isInteger(failedModelCall?.httpStatus) ? Number(failedModelCall?.httpStatus) : null;
  const leadingStatusMatch = failedModelCall === null ? null : LEADING_HTTP_STATUS_PATTERN.exec(modelCallError);
  const httpStatus =
    (failedModelCall === null ? null : httpStatusOfFailure({ httpStatus: modelCallHttpStatus, error: modelCallError })) ??
    (leadingStatusMatch ? Number(leadingStatusMatch[1]) : null) ??
    httpStatusOfFailure({ httpStatus: null, error: agentError });
  if (httpStatus === 429) {
    const sitePaysForModel = String(failedModelCall?.keySource ?? "").startsWith(SITE_PAID_KEY_SOURCE_PREFIX);
    return sitePaysForModel ? SUPPLIER_ASKER_FAILURE_REASONS.siteFreeLimitReached : SUPPLIER_ASKER_FAILURE_REASONS.providerError;
  }
  if ((httpStatus !== null && httpStatus >= 500) || MODEL_ROUTER_UNREACHABLE_PATTERN.test(modelCallError)) return SUPPLIER_ASKER_FAILURE_REASONS.providerError;
  return SUPPLIER_ASKER_FAILURE_REASONS.stepFailed;
}

/**
 * The TenderLens asker agent for a market supplier (tender_lens.hocon): "bulkline_quotes"
 * is asked by "ask_bulkline".
 * @param {Pick<Supplier, "agentName">} supplier
 */
export function askerAgentNameFor(supplier) {
  return `ask_${supplier.agentName.replace(/_quotes$/, "")}`;
}

/**
 * The market supplier whose asker agent this trace event shows ending in an error, or null.
 * Only TenderLens's own agents count (same origin as the turn's run span), so a market
 * supplier's network, which also runs in this browser, can't mark another supplier failed.
 * @param {any} traceEvent
 * @param {{ runOrigin: string | null, suppliers: readonly Supplier[] }} context
 * @returns {Supplier | null}
 */
export function findSupplierWhoseAskerFailed(traceEvent, { runOrigin, suppliers }) {
  if (traceEvent?.kind !== "agent" || traceEvent.phase !== "end" || traceEvent.status !== "error") return null;
  if (typeof runOrigin !== "string" || runOrigin === "" || traceEvent.origin !== runOrigin) return null;
  return suppliers.find((supplier) => askerAgentNameFor(supplier) === traceEvent.agent) ?? null;
}

/**
 * Stores results, then the check record and fingerprint for them. If anything replaces the
 * check record while the fingerprint is being hashed (a newer recalculation, a new run), the
 * fingerprint is dropped instead of being attached to a record it wasn't computed from.
 * Callers in the orchestrator also serialise these calls (see serialiseResultComputation).
 * @param {object} options
 * @param {TenderLensStore} options.store
 * @param {string} options.runId
 * @param {string} options.expectedRequestText
 * @param {() => Date} options.clock
 * @returns {Promise<{ applied: boolean, results: FairRangeResult | null }>}
 */
export async function computeAndRecordResults({ store, runId, expectedRequestText, clock }) {
  const results = computeResultsFromState(store.getState(), expectedRequestText);
  if (!store.setResults(runId, results).applied) return { applied: false, results: null };
  const state = store.getState();
  const checkRecord = buildCheckRecord({
    tender: /** @type {NonNullable<TenderLensState["tender"]>} */ (state.tender),
    schedule: /** @type {NonNullable<TenderLensState["schedule"]>} */ (state.schedule),
    settings: state.settings,
    policy: state.policySettings,
    settingsChanges: results.settingsChanges,
    excludedSuppliers: selectExcludedSuppliers(state),
    excludedMatches: state.excludedMatches,
    supplierStatuses: results.supplierStatuses,
    receipts: Object.values(state.receipts),
    createdAt: clock().toISOString(),
  });
  if (!store.setCheckRecord(runId, checkRecord).applied) return { applied: false, results: null };
  const recordedCheckRecord = store.getState().checkRecord;
  const fingerprint = await computeFingerprint(checkRecord);
  const stateAfterHashing = store.getState();
  if (stateAfterHashing.run.id !== runId || stateAfterHashing.checkRecord !== recordedCheckRecord) return { applied: false, results: null };
  return { applied: store.setFingerprint(runId, fingerprint).applied, results };
}

/**
 * Plain-language issues for the market suppliers that weren't used.
 * @param {FairRangeResult} results
 * @param {readonly Supplier[]} suppliers
 * @param {TapRunReport | null} tapReport
 * @returns {RunIssue[]}
 */
export function describeSupplierIssues(results, suppliers, tapReport) {
  /** @type {RunIssue[]} */
  const issues = [];
  for (const supplierStatus of results.supplierStatuses) {
    const supplierName = suppliers.find((supplier) => supplier.id === supplierStatus.supplierId)?.name ?? supplierStatus.supplierId;
    const supplierId = supplierStatus.supplierId;
    if (supplierStatus.status === "declined") {
      issues.push({ code: "declined_supplier", supplierId, message: `${supplierName}: declined, not used.` });
    } else if (supplierStatus.status === "could_not_read_reply") {
      const askedForOtherText = tapReport?.requestTextMismatchOrigins.includes(supplierStatus.origin) ?? false;
      issues.push(
        askedForOtherText
          ? { code: "request_text_mismatch", supplierId, message: `${supplierName}: the AI model sent a different request from the one you approved, so the reply was not used.` }
          : { code: "could_not_read_reply", supplierId, message: `${supplierName}: couldn't read the reply, so it was not used.` },
      );
    } else if (supplierStatus.status === "no_reply") {
      const reason = supplierStatus.statusReason ?? "no reply, so no prices from this market supplier";
      issues.push({ code: "missing_receipts", supplierId, message: `${supplierName}: ${reason}.` });
    }
  }
  return issues;
}

export const SCHEDULE_CHANGED_DURING_RUN_MESSAGE = "The schedule changed while market suppliers were being asked. Start a new price check.";

/**
 * True when the loaded tender and schedule still produce exactly the request text that was
 * sent, so receipts still answer the schedule on the page.
 * @param {TenderLensState} state
 * @param {string} expectedRequestText
 */
export function scheduleStillMatches(state, expectedRequestText) {
  if (state.tender === null || state.schedule === null) return false;
  return buildSupplierRequestText(state) === expectedRequestText;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/**
 * @typedef {object} OrchestratorOptions
 * @property {TenderLensStore} store
 * @property {EventTarget} trace `boot().trace`
 * @property {ReceiptTap} receiptTap installed tap
 * @property {AskForConsent} askForConsent shows a permission card
 * @property {(detail: RunStatusDetail) => void} publishRunStatus
 * @property {() => Date} [clock] for the check record's createdAt
 * @property {number} [watchdogMilliseconds]
 * @property {number} [startTimeoutMilliseconds]
 * @property {() => number} [countReportWordingRefusals] how many build_report calls the
 *   wording check has refused so far (site-actions.js), so a failed draft names the real cause
 * @property {Pick<Document, "querySelector">} [documentRef]
 * @property {string} [retryPriceCheckEventName]
 * @property {string} [retryDraftRequestEventName]
 */

/**
 * Wires the two turns and recalculation to the store, the tap and the consent cards.
 * @param {OrchestratorOptions} options
 */
export function createTurnOrchestrator({
  store,
  trace,
  receiptTap,
  askForConsent,
  publishRunStatus,
  clock = () => new Date(),
  watchdogMilliseconds = TURN_WATCHDOG_MILLISECONDS,
  startTimeoutMilliseconds = TURN_START_TIMEOUT_MILLISECONDS,
  countReportWordingRefusals = () => 0,
  documentRef = document,
  retryPriceCheckEventName = "tl:start-check",
  retryDraftRequestEventName = "tl:draft-request",
}) {
  /** True from the moment the page starts work until it publishes the outcome. */
  let pageWorkInProgress = false;
  /** Request text per run id, so recalculation compares with what was actually sent. */
  const requestTextByRunId = new Map();
  /** Origins the current price-check turn may ask (the ones allowed on a card). */
  /** @type {string[]} */
  let originsForCurrentTurn = [];
  /**
   * Set when the watchdog gave up on a turn the runtime is still running: that turn's late
   * network calls are declined (no live cards) until it ends.
   */
  let declineNetworkCallsUntilTurnEnds = false;
  /** Result computations (post-turn and recalculations) run one at a time, in order. */
  let resultComputationQueue = Promise.resolve();

  const isBusy = () => pageWorkInProgress || isAgentTurnActive(documentRef);

  /**
   * Runs `computation` after every earlier one has settled, so two recalculations never
   * interleave their check record and fingerprint writes.
   * @template T
   * @param {() => Promise<T>} computation
   * @returns {Promise<T>}
   */
  function serialiseResultComputation(computation) {
    const queuedComputation = resultComputationQueue.then(computation);
    resultComputationQueue = queuedComputation.then(
      () => undefined,
      () => undefined,
    );
    return queuedComputation;
  }

  /**
   * @param {string} turnText
   * @param {AbortSignal} [stopWaitingSignal]
   * @returns {Promise<TurnResult>}
   */
  async function runTurn(turnText, stopWaitingSignal) {
    const turnResult = await startTurnThroughChat({ trace, turnText, watchdogMilliseconds, startTimeoutMilliseconds, stopWaitingSignal, documentRef });
    if ((turnResult.status === "timeout" || turnResult.status === "stopped_waiting") && isAgentTurnActive(documentRef)) {
      declineNetworkCallsUntilTurnEnds = true;
      // The abandoned turn's run span ending lifts the block before any later turn starts.
      const liftBlockWhenTurnEnds = (/** @type {Event} */ event) => {
        const traceEvent = /** @type {CustomEvent} */ (event).detail;
        if (traceEvent?.kind !== "run" || traceEvent.phase !== "end") return;
        declineNetworkCallsUntilTurnEnds = false;
        trace.removeEventListener("event", liftBlockWhenTurnEnds);
      };
      trace.addEventListener("event", liftBlockWhenTurnEnds);
    }
    return turnResult;
  }

  /**
   * What the consent gate needs from the running turn (see consent.js decideStoredConsent).
   * @returns {import("./consent.js").ConsentTurnContext}
   */
  function consentTurnContext() {
    if (declineNetworkCallsUntilTurnEnds && !isAgentTurnActive(documentRef)) declineNetworkCallsUntilTurnEnds = false;
    return { originsToAskThisTurn: [...originsForCurrentTurn], declineAllNetworkCalls: declineNetworkCallsUntilTurnEnds };
  }

  /**
   * Market suppliers get_supplier_request lists: allowed on a card for this run and still
   * included. Declined and excluded suppliers are never listed.
   * @returns {Supplier[]}
   */
  function suppliersToAskThisTurn() {
    const state = store.getState();
    return state.suppliers.filter((supplier) => originsForCurrentTurn.includes(supplier.origin) && supplier.included);
  }

  /**
   * @param {string} runId
   * @returns {string | null}
   */
  function requestTextForRun(runId) {
    return requestTextByRunId.get(runId) ?? null;
  }

  /**
   * Runs the price-check turn. A supplier whose asker fails is marked failed at once, with
   * the reason taken from the failure, and dropped from this turn's suppliers (so a retried
   * asker gets no request text and no consent). Once every asked supplier has replied,
   * failed, been declined on a live card or been excluded, with at least one failed, the
   * page stops waiting for the turn.
   * @param {string} runId
   * @param {readonly string[]} askedOrigins the origins allowed on a card for this run
   * @returns {Promise<TurnResult>}
   */
  async function runPriceCheckTurn(runId, askedOrigins) {
    const stopWaitingController = new AbortController();
    /** @type {string | null} */
    let runOrigin = null;
    /** The latest failed model call inside each agent span, by the agent span's id. */
    const failedModelCallByAgentSpanId = new Map();
    const stopWaitingWhenEveryAskedSupplierIsSettled = () => {
      const state = store.getState();
      if (state.run.id !== runId || Object.keys(state.supplierAskFailureReasons).length === 0) return;
      const everyAskedSupplierIsSettled = askedOrigins.every(
        (origin) =>
          Object.hasOwn(state.receipts, origin) ||
          Object.hasOwn(state.receiptProblems, origin) ||
          Object.hasOwn(state.supplierAskFailureReasons, origin) ||
          state.consent.approvals[origin]?.choice === "decline" ||
          !state.suppliers.some((supplier) => supplier.origin === origin && supplier.included),
      );
      if (everyAskedSupplierIsSettled) stopWaitingController.abort();
    };
    const onTraceEvent = (/** @type {Event} */ event) => {
      const traceEvent = /** @type {CustomEvent} */ (event).detail;
      if (traceEvent?.kind === "run" && traceEvent.phase === "start" && runOrigin === null && traceEvent.input === PRICE_CHECK_TURN_TEXT) {
        runOrigin = typeof traceEvent.origin === "string" ? traceEvent.origin : null;
        return;
      }
      if (traceEvent?.kind === "model_call" && traceEvent.phase === "end" && traceEvent.status === "error" && typeof traceEvent.parent === "string") {
        failedModelCallByAgentSpanId.set(traceEvent.parent, traceEvent);
        return;
      }
      const supplier = findSupplierWhoseAskerFailed(traceEvent, { runOrigin, suppliers: suppliersToAskThisTurn() });
      if (supplier === null) return;
      originsForCurrentTurn = originsForCurrentTurn.filter((origin) => origin !== supplier.origin);
      const reason = describeSupplierAskerFailure({ agentError: String(traceEvent.error ?? ""), failedModelCall: failedModelCallByAgentSpanId.get(traceEvent.id) ?? null });
      store.recordSupplierAskFailure(runId, supplier.origin, reason);
    };
    const unsubscribeFromStore = store.subscribe(stopWaitingWhenEveryAskedSupplierIsSettled);
    trace.addEventListener("event", onTraceEvent);
    try {
      return await runTurn(PRICE_CHECK_TURN_TEXT, stopWaitingController.signal);
    } finally {
      trace.removeEventListener("event", onTraceEvent);
      unsubscribeFromStore();
    }
  }

  /**
   * Turn 1. Starts a run, shows the permission cards, runs the turn, then computes the
   * results, check record and fingerprint in code.
   * @returns {Promise<void>}
   */
  async function runPriceCheck() {
    const turn = "price-check";
    if (isBusy()) {
      publishRunStatus({ turn, status: "busy", errorCode: "busy", message: "A check is already running. Wait for it to finish." });
      return;
    }
    if (hasUnsentChatText(documentRef)) {
      publishRunStatus({ turn, status: "busy", errorCode: "busy", message: UNSENT_CHAT_TEXT_MESSAGE });
      return;
    }
    let expectedRequestText;
    try {
      expectedRequestText = buildSupplierRequestText(store.getState());
    } catch (error) {
      publishRunStatus({ turn, status: "not_ready", errorCode: "not_ready", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    pageWorkInProgress = true;
    const runId = store.startRun();
    requestTextByRunId.clear();
    requestTextByRunId.set(runId, expectedRequestText);
    try {
      publishRunStatus({ turn, status: "awaiting_consent", runId, message: "Check what will be sent to each market supplier, then allow or decline." });
      const consent = await collectConsentBeforeRun({ store, runId, requestText: expectedRequestText, askForConsent });
      if (!consent.completed) return;
      if (!store.markRunRunning(runId).applied) return;
      receiptTap.beginRun({ runId, expectedRequestText });
      /** @type {ReturnType<typeof classifyTurnFailure>} */
      let turnFailure = null;
      try {
        // With every market supplier declined or excluded there is nobody to ask: no turn.
        if (consent.allowedOrigins.length > 0) {
          originsForCurrentTurn = consent.allowedOrigins;
          publishRunStatus({ turn, status: "running", runId, message: "Asking market suppliers for delivered prices…" });
          const turnResult = await runPriceCheckTurn(runId, consent.allowedOrigins);
          turnFailure = classifyTurnFailure(turnResult, retryPriceCheckEventName);
        }
      } finally {
        originsForCurrentTurn = [];
      }
      const tapReport = receiptTap.endRun();
      await finishPriceCheck({ runId, expectedRequestText, turnFailure, tapReport });
    } catch (error) {
      receiptTap.endRun();
      if (error instanceof UnsentChatTextError) {
        store.failRun(runId, error.message);
        publishRunStatus({ turn, status: "failed", runId, errorCode: "busy", message: error.message, recoveryAction: { kind: "retry", label: "Try again", eventName: retryPriceCheckEventName } });
        return;
      }
      const message = `The price check stopped: ${error instanceof Error ? error.message : String(error)}`;
      console.error("TenderLens price check failed.", error);
      store.failRun(runId, message);
      const notConnected = /not mounted/.test(message);
      publishRunStatus({
        turn,
        status: "failed",
        runId,
        errorCode: notConnected ? "assistant_not_connected" : "turn_failed",
        message: notConnected ? "The assistant isn't connected yet. Reload the page and try again." : message,
        recoveryAction: { kind: "retry", label: "Try again", eventName: retryPriceCheckEventName },
      });
    } finally {
      pageWorkInProgress = false;
    }
  }

  /**
   * @param {{ runId: string, expectedRequestText: string, turnFailure: ReturnType<typeof classifyTurnFailure>, tapReport: TapRunReport | null }} outcome
   */
  async function finishPriceCheck({ runId, expectedRequestText, turnFailure, tapReport }) {
    const turn = "price-check";
    const stateAfterTurn = store.getState();
    if (stateAfterTurn.run.id !== runId) return;
    const receiptCount = Object.keys(stateAfterTurn.receipts).length + Object.keys(stateAfterTurn.receiptProblems).length;
    const nobodyWasAsked = selectDeclinedOrigins(stateAfterTurn).length === stateAfterTurn.suppliers.filter((supplier) => supplier.included).length;
    if (turnFailure !== null && receiptCount === 0 && !nobodyWasAsked) {
      store.failRun(runId, turnFailure.issue.message);
      publishRunStatus({ turn, status: "failed", runId, errorCode: turnFailure.issue.code, issues: [turnFailure.issue], message: turnFailure.issue.message, recoveryAction: turnFailure.recoveryAction });
      return;
    }
    if (!scheduleStillMatches(stateAfterTurn, expectedRequestText)) {
      const issue = /** @type {RunIssue} */ ({ code: "schedule_changed", message: SCHEDULE_CHANGED_DURING_RUN_MESSAGE });
      store.failRun(runId, issue.message);
      publishRunStatus({ turn, status: "failed", runId, errorCode: issue.code, issues: [issue], message: issue.message, recoveryAction: { kind: "retry", label: "Start a new check", eventName: retryPriceCheckEventName } });
      return;
    }
    store.finishRun(runId);
    const { applied, results } = await serialiseResultComputation(() => computeAndRecordResults({ store, runId, expectedRequestText, clock }));
    if (!applied || results === null) return;
    const supplierIssues = describeSupplierIssues(results, store.getState().suppliers, tapReport);
    const issues = turnFailure === null ? supplierIssues : [turnFailure.issue, ...supplierIssues];
    const usedCount = results.supplierStatuses.filter((supplierStatus) => supplierStatus.status === "used").length;
    const askedCount = results.supplierStatuses.filter((supplierStatus) => supplierStatus.status !== "excluded").length;
    const fingerprint = store.getState().fingerprint;
    publishRunStatus({
      turn,
      status: "done",
      runId,
      message: [`Results are ready: ${usedCount} of ${askedCount} market suppliers' prices used.`, ...issues.map((issue) => issue.message)].join(" "),
      ...(issues.length > 0 ? { errorCode: issues[0].code, issues } : {}),
      ...(turnFailure !== null ? { recoveryAction: turnFailure.recoveryAction } : {}),
      ...(fingerprint ? { fingerprintShortCode: fingerprint.shortCode } : {}),
    });
  }

  /**
   * Turn 2: the model drafts the letter's prose through build_report.
   * @param {string} runId the run the UI shows results for
   * @returns {Promise<void>}
   */
  async function runDraftRequest(runId) {
    const turn = "draft-request";
    const state = store.getState();
    if (isBusy()) {
      publishRunStatus({ turn, status: "busy", runId, errorCode: "busy", message: "The agent is busy. Wait for it to finish." });
      return;
    }
    if (hasUnsentChatText(documentRef)) {
      publishRunStatus({ turn, status: "busy", runId, errorCode: "busy", message: UNSENT_CHAT_TEXT_MESSAGE });
      return;
    }
    if (runId !== state.run.id || state.run.status !== "done" || state.results === null || state.resultsAreStale) {
      publishRunStatus({ turn, status: "not_ready", runId, errorCode: "not_ready", message: "Finish the price check (with up-to-date results) before drafting the request." });
      return;
    }
    pageWorkInProgress = true;
    try {
      publishRunStatus({ turn, status: "running", runId, message: "The agent is drafting a neutral clarification request…" });
      const wordingRefusalsBeforeTurn = countReportWordingRefusals();
      const turnResult = await runTurn(DRAFT_REQUEST_TURN_TEXT);
      const stateAfterTurn = store.getState();
      if (stateAfterTurn.run.id === runId && stateAfterTurn.reportDraft !== null) {
        publishRunStatus({ turn, status: "done", runId, message: "The draft clarification request is ready for your review." });
        return;
      }
      const turnFailure = classifyTurnFailure(turnResult, retryDraftRequestEventName);
      const wordingCheckFailed = countReportWordingRefusals() > wordingRefusalsBeforeTurn;
      const issue = turnFailure?.issue ?? {
        code: "no_draft",
        message: wordingCheckFailed ? "The agent did not produce a draft that meets TenderLens's wording rules. Try again." : "The draft wasn't produced. Try again.",
      };
      publishRunStatus({
        turn,
        status: "failed",
        runId,
        errorCode: issue.code,
        issues: [issue],
        message: issue.message,
        recoveryAction: turnFailure?.recoveryAction ?? { kind: "retry", label: "Try again", eventName: retryDraftRequestEventName },
      });
    } catch (error) {
      if (error instanceof UnsentChatTextError) {
        publishRunStatus({ turn, status: "busy", runId, errorCode: "busy", message: error.message });
        return;
      }
      publishRunStatus({
        turn,
        status: "failed",
        runId,
        errorCode: "turn_failed",
        message: `The draft stopped: ${error instanceof Error ? error.message : String(error)}`,
        recoveryAction: { kind: "retry", label: "Try again", eventName: retryDraftRequestEventName },
      });
    } finally {
      pageWorkInProgress = false;
    }
  }

  /**
   * Recomputes results after an excluded match, a setting or a market supplier changed
   * (no model, no new requests), with a new check record and fingerprint.
   * @param {string} runId
   * @returns {Promise<void>}
   */
  function recalculateResults(runId) {
    return serialiseResultComputation(() => recalculateResultsNow(runId));
  }

  /**
   * @param {string} runId
   * @returns {Promise<void>}
   */
  async function recalculateResultsNow(runId) {
    const turn = "recalculate";
    const state = store.getState();
    const expectedRequestText = requestTextForRun(runId);
    if (runId !== state.run.id || state.run.status !== "done" || expectedRequestText === null) return;
    if (!scheduleStillMatches(state, expectedRequestText)) {
      publishRunStatus({ turn, status: "not_ready", runId, errorCode: "not_ready", message: "The schedule changed since the market suppliers were asked. Start a new price check." });
      return;
    }
    try {
      const { applied, results } = await computeAndRecordResults({ store, runId, expectedRequestText, clock });
      if (!applied || results === null) return;
      const fingerprint = store.getState().fingerprint;
      publishRunStatus({
        turn,
        status: "done",
        runId,
        message: "Fair ranges recalculated with your change; the fingerprint is updated.",
        ...(fingerprint ? { fingerprintShortCode: fingerprint.shortCode } : {}),
      });
    } catch (error) {
      publishRunStatus({ turn, status: "failed", runId, errorCode: "turn_failed", message: `Recalculation failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  return { runPriceCheck, runDraftRequest, recalculateResults, suppliersToAskThisTurn, requestTextForRun, isBusy, consentTurnContext };
}

/** @typedef {ReturnType<typeof createTurnOrchestrator>} TurnOrchestrator */
