// Spike TenderLens agent layer: boot, receipt tap, consent gate, button-started turns,
// export confirmation. Everything is set up after boot() resolves.
import { boot } from "./runtime/index.js";
import { confirmActionsWithFullArguments } from "./js/action-confirm.js";
import { consentGateStatistics, installConsentGate } from "./js/consent-gate.js";
import { EXPORT_FILE_NAMES, exportFiles } from "./js/export-files.js";
import { expectedRequestText, includedSuppliers, pageState } from "./js/page-state.js";
import { quoteReceiptProblem, ReceiptTap } from "./js/receipt-tap.js";
import { isAgentTurnActive, startTurnThroughChat } from "./js/turn-starter.js";

const PRICE_CHECK_TURN_TEXT = "Start the price check.";
const EXPORT_TURN_TEXT = `Export the files ${EXPORT_FILE_NAMES.join(", ")}.`;
const TURN_WATCHDOG_MILLISECONDS = 120000;
const CONSENT_DECISIONS = [
  { decision: "allow", label: "Allow" },
  { decision: "always", label: "Always allow" },
  { decision: "decline", label: "Decline" },
];

const statusElement = document.querySelector("#assistant-status");
const runStatusElement = document.querySelector("#run-status");
const activityLogElement = document.querySelector("#activity-log");
const consentRootElement = document.querySelector("#consent-root");

/** @param {string} text */
function appendActivity(text) {
  const item = document.createElement("li");
  item.textContent = text;
  activityLogElement.append(item);
}

/** @param {object} detail */
function publishRunStatus(detail) {
  runStatusElement.textContent = `${detail.turn}: ${detail.status}${detail.error ? ` (${detail.error})` : ""}`;
  runStatusElement.dataset.status = detail.status;
  document.dispatchEvent(new CustomEvent("tl:run-status", { detail }));
}

function renderSupplierChoices() {
  const listElement = document.querySelector("#supplier-list");
  for (const supplier of pageState.suppliers) {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = supplier.included;
    checkbox.dataset.supplierInclude = supplier.origin;
    checkbox.addEventListener("change", () => { supplier.included = checkbox.checked; });
    label.append(checkbox, ` ${supplier.name} (${supplier.origin})`);
    listElement.append(label);
  }
}

function renderConsentCards() {
  consentRootElement.replaceChildren();
  const requestText = expectedRequestText();
  for (const supplier of includedSuppliers()) {
    const card = document.createElement("section");
    card.className = "consent-card";
    card.dataset.supplierOrigin = supplier.origin;
    const title = document.createElement("h3");
    title.textContent = `Send this request to ${supplier.name}?`;
    const origin = document.createElement("p");
    origin.textContent = supplier.origin;
    const requestBlock = document.createElement("pre");
    requestBlock.className = "consent-request";
    requestBlock.textContent = requestText;
    const outcome = document.createElement("p");
    outcome.className = "consent-outcome";
    card.append(title, origin, requestBlock);
    for (const { decision, label } of CONSENT_DECISIONS) {
      const button = document.createElement("button");
      button.textContent = label;
      button.dataset.decision = decision;
      button.addEventListener("click", () => {
        pageState.consentApprovals.set(supplier.origin, { requestText, decision });
        outcome.textContent = `Choice: ${decision}`;
      });
      card.append(button);
    }
    card.append(outcome);
    consentRootElement.append(card);
  }
}

/**
 * @param {{trace: EventTarget, receiptTap: ReceiptTap}} agentLayer
 */
async function runPriceCheck({ trace, receiptTap }) {
  // Checked before beginRun, so a second click can never reset the running check's tap.
  if (isAgentTurnActive() || pageState.run?.status === "running") {
    publishRunStatus({ turn: "price-check", status: "busy", error: "A turn is already running." });
    return;
  }
  const missingDecision = includedSuppliers().find((supplier) => !pageState.consentApprovals.has(supplier.origin));
  if (missingDecision) {
    publishRunStatus({ turn: "price-check", status: "needs-consent", error: `Choose Allow or Decline for ${missingDecision.name} first.` });
    return;
  }
  const runId = crypto.randomUUID();
  pageState.run = { id: runId, status: "running" };
  pageState.receiptsByOrigin = new Map();
  receiptTap.beginRun(runId, includedSuppliers().map((supplier) => supplier.origin));
  publishRunStatus({ turn: "price-check", status: "running", runId });
  try {
    const turnResult = await startTurnThroughChat({ trace, turnText: PRICE_CHECK_TURN_TEXT, watchdogMilliseconds: TURN_WATCHDOG_MILLISECONDS });
    Object.assign(pageState.run, { status: turnResult.status, durationMilliseconds: turnResult.durationMilliseconds, error: turnResult.error });
  } catch (error) {
    Object.assign(pageState.run, { status: "error", error: String(error.message || error) });
  } finally {
    const finishedRun = receiptTap.endRun();
    pageState.receiptsByOrigin = finishedRun.receiptsByOrigin;
    pageState.run.rejections = finishedRun.rejections;
  }
  publishRunStatus({ turn: "price-check", ...pageState.run, receiptCount: pageState.receiptsByOrigin.size });
}

/** @param {{trace: EventTarget}} agentLayer */
async function runExportTurn({ trace }) {
  if (isAgentTurnActive()) {
    publishRunStatus({ turn: "export", status: "busy", error: "A turn is already running." });
    return;
  }
  publishRunStatus({ turn: "export", status: "running" });
  try {
    const turnResult = await startTurnThroughChat({ trace, turnText: EXPORT_TURN_TEXT, watchdogMilliseconds: TURN_WATCHDOG_MILLISECONDS });
    publishRunStatus({ turn: "export", ...turnResult });
  } catch (error) {
    publishRunStatus({ turn: "export", status: "error", error: String(error.message || error) });
  }
}

/** @param {EventTarget} trace */
function logMarketSupplierCalls(trace) {
  trace.addEventListener("event", (/** @type {CustomEvent} */ event) => {
    const traceEvent = event.detail;
    if (traceEvent.kind !== "remote_call" || (traceEvent.phase !== "start" && traceEvent.phase !== "end")) return;
    appendActivity(`Market supplier calls: ${traceEvent.peerOrigin} ${traceEvent.phase === "start" ? "asked" : `replied (${traceEvent.status})`}`);
  });
}

try {
  const { engine, trace } = await boot("#agent-app", {
    originUrl: new URL("./", import.meta.url).href,
    sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", import.meta.url).href,
  });
  const receiptTap = new ReceiptTap(engine.actions, { actionName: "quote_items" });
  receiptTap.install();
  installConsentGate(engine);
  engine.onActionConfirm = confirmActionsWithFullArguments;
  logMarketSupplierCalls(trace);
  renderSupplierChoices();
  document.querySelector("#prepare-check").addEventListener("click", renderConsentCards);
  document.querySelector("#start-check").addEventListener("click", () => runPriceCheck({ trace, receiptTap }));
  document.querySelector("#export-turn").addEventListener("click", () => runExportTurn({ trace }));
  document.querySelector("#direct-export").addEventListener("click", () => exportFiles(EXPORT_FILE_NAMES));
  // Test and debugging hook for the spike's Playwright checks.
  window.__spike = { pageState, receiptTap, consentGateStatistics, engine, trace, expectedRequestText, quoteReceiptProblem };
  statusElement.textContent = "Assistant connected.";
  statusElement.dataset.ready = "true";
} catch (error) {
  statusElement.textContent = "The assistant could not load.";
  console.error("TenderLens spike failed to boot", error);
}
