// @ts-check
/**
 * TenderLens page entry: creates the store, mounts the UI, boots the agent runtime on
 * `#agent-app`, then installs the agent layer (all after boot() resolves, because mountApp
 * sets engine.onConsent and engine.onActionConfirm during boot):
 * - the receipt tap on engine.actions.execute (js/agent/tap.js, ADR 0001);
 * - the supplier request placeholder on engine.top.llm.chat: page code puts the request
 *   text in place of the token the supplier askers send (js/agent/request-placeholder.js);
 * - the consent gate on engine.onConsent, with the design's permission card for live
 *   requests too (js/agent/consent.js, js/ui/consent-card.js);
 * - the export confirmation on engine.onActionConfirm (origin, action, full arguments);
 * - the activity log from the trace (js/agent/activity.js);
 * - the download claim guard: a notice under a chat reply that claims a download no
 *   export_files call started (js/agent/download-claim.js);
 * - the results context: the current results before every chat message, so money answers
 *   are copied from code's figures (js/agent/results-context.js);
 * - the turn orchestrator for the page events (js/agent/turns.js).
 *
 * Page events (DOM contract, js/ui/shell.js): `tl:start-check` → Turn 1, `tl:draft-request`
 * {runId} → Turn 2, `tl:recalculate-results` {runId, reason} → recompute in code; outcomes are
 * published as `tl:run-status` (see turns.js RunStatusDetail).
 */

import { mountActivityLog } from "./js/agent/activity.js";
import { createActionConfirm, findSupplierByHost, forgetAlwaysAllowChoices, installConsentGate, NO_TURN_CONTEXT } from "./js/agent/consent.js";
import { createFalseDownloadClaimNotice, watchChatTurnsForFalseDownloadClaims } from "./js/agent/download-claim.js";
import { exportReportFiles, findExportRefusal } from "./js/agent/export.js";
import { keepCurrentResultsInChatContext } from "./js/agent/results-context.js";
import { installSupplierRequestPlaceholder } from "./js/agent/request-placeholder.js";
import { ReceiptTap } from "./js/agent/tap.js";
import { createTurnOrchestrator, RUN_STATUS_EVENT_NAME } from "./js/agent/turns.js";
import { createStore } from "./js/state.js";
import { showPermissionCard } from "./js/ui/consent-card.js";
import { mountReportView } from "./js/ui/report-view.js";
import { mountSettingsView } from "./js/ui/settings-view.js";
import { mountTenderLensUi, UI_EVENT_NAMES } from "./js/ui/shell.js";
import { bindSiteActionsToPage, countChatDownloadsStarted, countReportWordingRefusals, readResultsForChatContext } from "./site-actions.js";

/** The four market supplier agentic sites (fictional), in display order. */
export const MARKET_SUPPLIERS = Object.freeze([
  { id: "bulkline", name: "Bulkline Wholesale", origin: "%%ORIGIN_BULKLINE%%", agentName: "bulkline_quotes" },
  { id: "umzimvelo-hardware", name: "Umzimvelo Hardware", origin: "%%ORIGIN_UMZIMVELO_HARDWARE%%", agentName: "umzimvelo_hardware_quotes" },
  { id: "cartwheel", name: "Cartwheel Online", origin: "%%ORIGIN_CARTWHEEL%%", agentName: "cartwheel_quotes" },
  { id: "halo-hygiene", name: "Halo Hygiene Distributors", origin: "%%ORIGIN_HALO_HYGIENE%%", agentName: "halo_hygiene_quotes" },
]);

/** The e2e/debug hook is exposed only when the page is served from this machine. */
const IS_LOCAL_DEVELOPMENT_PAGE = location.hostname === "127.0.0.1" || location.hostname === "localhost";

/** @param {import("./js/agent/turns.js").RunStatusDetail} detail */
function publishRunStatus(detail) {
  document.dispatchEvent(new CustomEvent(RUN_STATUS_EVENT_NAME, { detail }));
}

const store = createStore({ suppliers: MARKET_SUPPLIERS.map((supplier) => ({ ...supplier })) });
/** @type {import("./js/agent/turns.js").TurnOrchestrator | null} */
let orchestrator = null;
/** @type {any} */
let engine = null;

bindSiteActionsToPage({
  store,
  suppliersToAskThisTurn: () => orchestrator?.suppliersToAskThisTurn() ?? [],
  requestTextForRun: (runId) => orchestrator?.requestTextForRun(runId) ?? null,
});

const forgetAlwaysAllow = () => forgetAlwaysAllowChoices({ store, engine });
mountTenderLensUi({ store });
mountReportView({ store, exportReportFiles });
mountSettingsView({ store, forgetAlwaysAllow });

/**
 * @param {'price-check' | 'draft-request' | 'recalculate'} turn
 * @returns {import("./js/agent/turns.js").TurnOrchestrator | null}
 */
function requireOrchestrator(turn) {
  if (orchestrator === null) {
    publishRunStatus({ turn, status: "not_ready", errorCode: "assistant_not_connected", message: "The assistant is still loading. Try again in a moment." });
  }
  return orchestrator;
}

document.addEventListener(UI_EVENT_NAMES.startCheck, () => {
  void requireOrchestrator("price-check")?.runPriceCheck();
});
document.addEventListener(UI_EVENT_NAMES.draftRequest, (event) => {
  const runId = /** @type {CustomEvent<{runId?: string}>} */ (event).detail?.runId ?? store.getState().run.id;
  if (typeof runId === "string") void requireOrchestrator("draft-request")?.runDraftRequest(runId);
});
document.addEventListener(UI_EVENT_NAMES.recalculateResults, (event) => {
  const runId = /** @type {CustomEvent<{runId?: string}>} */ (event).detail?.runId;
  if (typeof runId === "string") void requireOrchestrator("recalculate")?.recalculateResults(runId);
});

/** @type {import("./js/agent/consent.js").AskForConsent} */
function askForConsent({ supplier, requestText, position }) {
  const consentRoot = document.querySelector("#consent-root");
  if (!(consentRoot instanceof HTMLElement)) throw new Error("#consent-root is missing from the page.");
  return showPermissionCard({ container: consentRoot, supplierName: supplier.name, supplierOrigin: supplier.origin, requestText, ...(position ? { position } : {}) });
}

async function startAgentLayer() {
  const siteBase = new URL("./", import.meta.url).href;
  const { boot } = await import("./runtime/index.js");
  const booted = await boot("#agent-app", {
    originUrl: siteBase,
    sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
  });
  engine = booted.engine;
  const receiptTap = new ReceiptTap({ actionRegistry: engine.actions, store });
  receiptTap.install();
  installSupplierRequestPlaceholder({
    llmClient: engine.top?.llm,
    store,
    suppliersToAskThisTurn: () => orchestrator?.suppliersToAskThisTurn() ?? [],
    requestTextForRun: (runId) => orchestrator?.requestTextForRun(runId) ?? null,
  });
  installConsentGate({ engine, store, askForConsent, turnContext: () => orchestrator?.consentTurnContext() ?? NO_TURN_CONTEXT });
  engine.onActionConfirm = createActionConfirm({
    ownOrigin: location.origin,
    runtimeConfirm: engine.onActionConfirm,
    findRefusal: (item) => (item.action === "export_files" ? findExportRefusal({ store, fileNames: /** @type {any} */ (item.arguments)?.file_names }) : null),
  });
  const activityLogElement = document.querySelector("#activity-log");
  if (!(activityLogElement instanceof HTMLElement)) throw new Error("#activity-log is missing from the page.");
  mountActivityLog({
    trace: booted.trace,
    listElement: activityLogElement,
    nameForPeerHost: (peerHost) => findSupplierByHost(store.getState().suppliers, peerHost)?.name ?? null,
  });
  watchChatTurnsForFalseDownloadClaims({
    trace: booted.trace,
    countChatDownloadsStarted,
    // The engine adds the turn's full reply to its history just before the run span ends.
    readFinishedTurnReplyText: () => {
      const latestHistoryEntry = engine.history.at(-1);
      return latestHistoryEntry?.role === "assistant" ? String(latestHistoryEntry.content) : "";
    },
    notice: createFalseDownloadClaimNotice({ documentRef: document }),
  });
  keepCurrentResultsInChatContext({ trace: booted.trace, readChatHistory: () => engine.history, readResultsForChatContext });
  orchestrator = createTurnOrchestrator({
    store,
    trace: booted.trace,
    receiptTap,
    askForConsent,
    publishRunStatus,
    countReportWordingRefusals,
  });
  // Hook for the e2e tests and for debugging in the console (local only); holds nothing secret.
  if (IS_LOCAL_DEVELOPMENT_PAGE) /** @type {any} */ (window).__tenderLens = { store, receiptTap };
}

startAgentLayer().catch((error) => {
  console.error("The TenderLens assistant failed to start.", error);
  publishRunStatus({
    turn: "price-check",
    status: "failed",
    errorCode: "assistant_not_connected",
    message: "The assistant could not load, so price checks can't run. Reload the page to try again.",
  });
});
