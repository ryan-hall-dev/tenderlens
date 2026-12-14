// @ts-check
/**
 * Script of conformance.html: renders one card per check (checks.js), runs a check on its
 * button or all of them in order, and shows PASS/FAIL with every assertion, the runtime's
 * visible errors and the evidence. Built with DOM APIs only, so it works under the page's
 * strict CSP and Trusted Types (no inline script, no HTML strings).
 *
 * Each card carries `data-check-id` and `data-check-status` (not-run | running |
 * waiting-for-approval | pass | fail) for tests/conformance/conformance-page.spec.mjs.
 * `#conformance-summary` carries `data-summary-state` (not-run | in-progress | all-passed | some-failed)
 * for conformance.css only.
 */

import { createElement, requireElement } from "../../js/ui/shell.js";
import { CONFORMANCE_CHECKS, SCRIPTED_ROUTER_URL_PREFIX, TENDERLENS_ORIGIN } from "./checks.js";
import { NetworkRecorder } from "./network-recorder.js";

/** @typedef {import("./checks.js").ConformanceCheck} ConformanceCheck */
/** @typedef {import("./checks.js").CheckOutcome} CheckOutcome */
/** @typedef {"not-run" | "running" | "waiting-for-approval" | "pass" | "fail"} CheckStatus */

/** @type {Record<CheckStatus, {label: string, tone: string}>} */
const STATUS_BADGES = {
  "not-run": { label: "Not run", tone: "grey" },
  running: { label: "Running", tone: "grey" },
  "waiting-for-approval": { label: "Waiting for your approval", tone: "amber" },
  pass: { label: "PASS", tone: "green" },
  fail: { label: "FAIL", tone: "red" },
};

const recorder = new NetworkRecorder({ scriptedRouterUrlPrefix: SCRIPTED_ROUTER_URL_PREFIX });
recorder.install();

const checkListElement = requireElement("#conformance-check-list");
const runAllButton = /** @type {HTMLButtonElement} */ (requireElement("#conformance-run-all"));
const summaryElement = requireElement("#conformance-summary");
const originNoticeElement = requireElement("#conformance-origin-notice");

/** @type {Map<string, {card: HTMLElement, badge: HTMLElement, runButton: HTMLButtonElement, approvalArea: HTMLElement, resultArea: HTMLElement}>} */
const cardsByCheckId = new Map();
/** @type {Map<string, CheckStatus>} */
const statusByCheckId = new Map();
let checkIsRunning = false;

/**
 * @param {string} checkId
 * @param {CheckStatus} status
 */
function setCheckStatus(checkId, status) {
  const parts = /** @type {NonNullable<ReturnType<typeof cardsByCheckId.get>>} */ (cardsByCheckId.get(checkId));
  statusByCheckId.set(checkId, status);
  parts.card.dataset.checkStatus = status;
  parts.badge.textContent = STATUS_BADGES[status].label;
  parts.badge.dataset.tone = STATUS_BADGES[status].tone;
  const statuses = [...statusByCheckId.values()];
  const passedCount = statuses.filter((checkStatus) => checkStatus === "pass").length;
  const failedCount = statuses.filter((checkStatus) => checkStatus === "fail").length;
  // Until the first run, a count would read as "0 passed", which looks like a failure.
  const noCheckHasRun = statuses.every((checkStatus) => checkStatus === "not-run");
  summaryElement.textContent = noCheckHasRun
    ? "Not run yet"
    : `${passedCount} of ${CONFORMANCE_CHECKS.length} checks passed${failedCount ? `, ${failedCount} failed` : ""}.`;
  // Styling hook only (conformance.css colours the summary chip).
  summaryElement.dataset.summaryState = noCheckHasRun
    ? "not-run"
    : failedCount > 0
      ? "some-failed"
      : passedCount === CONFORMANCE_CHECKS.length
        ? "all-passed"
        : "in-progress";
}

/** @param {boolean} disabled */
function setRunButtonsDisabled(disabled) {
  runAllButton.disabled = disabled;
  for (const parts of cardsByCheckId.values()) parts.runButton.disabled = disabled;
}

/**
 * Shows an inline approval request in the check's card and resolves with the visitor's choice.
 * @param {string} checkId
 * @returns {import("./checks.js").ConsentDecider}
 */
function createVisitorApproval(checkId) {
  return (info) => {
    const parts = /** @type {NonNullable<ReturnType<typeof cardsByCheckId.get>>} */ (cardsByCheckId.get(checkId));
    setCheckStatus(checkId, "waiting-for-approval");
    return new Promise((resolve) => {
      /** @param {"allow" | "decline"} decision */
      const answer = (decision) => {
        parts.approvalArea.replaceChildren();
        parts.approvalArea.hidden = true;
        setCheckStatus(checkId, "running");
        resolve(decision);
      };
      const allowButton = createElement("button", { className: "button button--primary", text: "Allow this contact", attributes: { type: "button", "data-approval-choice": "allow" }, listeners: { click: () => answer("allow") } });
      parts.approvalArea.replaceChildren(
        createElement("h3", { className: "conformance-approval__title", text: `Allow this page to contact ${info.peerOrigin}?`, attributes: { id: `${checkId}-approval-title` } }),
        createElement("p", { className: "conformance-approval__text", text: `Purpose: load and run "${info.peerLabel}" in your browser. Nothing has been sent to ${info.peerOrigin} yet.` }),
        createElement("p", { className: "conformance-approval__label", text: "Exactly what the agent will send" }),
        createElement("pre", { className: "conformance-approval__request num", text: info.requestText }),
        createElement("div", { className: "button-row" }, [
          allowButton,
          createElement("button", { className: "button button--secondary button--destructive", text: "Decline", attributes: { type: "button", "data-approval-choice": "decline" }, listeners: { click: () => answer("decline") } }),
        ]),
      );
      parts.approvalArea.hidden = false;
      allowButton.focus();
    });
  };
}

/**
 * @param {CheckOutcome} outcome
 * @returns {HTMLElement[]}
 */
function renderOutcome(outcome) {
  const assertionItems = outcome.assertions.map((assertion) =>
    createElement("li", { className: "conformance-assertion", attributes: { "data-assertion-passed": String(assertion.passed) } }, [
      createElement("span", { className: "status-badge conformance-assertion__badge", text: assertion.passed ? "PASS" : "FAIL", attributes: { "data-tone": assertion.passed ? "green" : "red" } }),
      createElement("div", { className: "conformance-assertion__body" }, [
        createElement("p", { className: "conformance-assertion__label", text: assertion.label }),
        createElement("p", { className: "conformance-assertion__detail num", text: assertion.detail }),
      ]),
    ]),
  );
  const renderedParts = [createElement("ul", { className: "conformance-assertions" }, assertionItems)];
  if (outcome.visibleErrors.length > 0) {
    renderedParts.push(
      createElement("div", { className: "notice notice--error conformance-errors", attributes: { role: "status" } }, [
        createElement("p", { className: "conformance-errors__title", text: "Error shown by the runtime" }),
        createElement("ul", { className: "conformance-errors__list" }, outcome.visibleErrors.map((message) => createElement("li", { className: "num", text: message }))),
      ]),
    );
  }
  renderedParts.push(
    createElement("details", { className: "conformance-evidence" }, [
      createElement("summary", { text: "Evidence (recorded during the run)" }),
      createElement("pre", { className: "conformance-evidence__data num", text: JSON.stringify(outcome.evidence, null, 2) }),
    ]),
  );
  return renderedParts;
}

/** @param {ConformanceCheck} check */
async function runCheck(check) {
  const parts = /** @type {NonNullable<ReturnType<typeof cardsByCheckId.get>>} */ (cardsByCheckId.get(check.id));
  parts.resultArea.replaceChildren();
  setCheckStatus(check.id, "running");
  /** @type {CheckOutcome} */
  let outcome;
  try {
    outcome = await check.run({ recorder, askVisitorForApproval: createVisitorApproval(check.id) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outcome = { assertions: [{ label: "The check ran to the end", passed: false, detail: message }], visibleErrors: [message], evidence: {} };
  }
  const passed = outcome.assertions.length > 0 && outcome.assertions.every((assertion) => assertion.passed);
  parts.resultArea.replaceChildren(...renderOutcome(outcome));
  setCheckStatus(check.id, passed ? "pass" : "fail");
}

/** @param {ConformanceCheck[]} checksToRun */
async function runChecks(checksToRun) {
  if (checkIsRunning) return;
  checkIsRunning = true;
  setRunButtonsDisabled(true);
  try {
    for (const check of checksToRun) await runCheck(check);
  } finally {
    checkIsRunning = false;
    setRunButtonsDisabled(false);
  }
}

for (const [checkIndex, check] of CONFORMANCE_CHECKS.entries()) {
  const titleId = `check-${check.id}-title`;
  const badge = createElement("span", { className: "status-badge", attributes: { "data-tone": "grey" } });
  const runButton = /** @type {HTMLButtonElement} */ (createElement("button", {
    className: "button button--secondary",
    text: "Run this check",
    attributes: { type: "button", "aria-describedby": titleId },
    listeners: { click: () => void runChecks([check]) },
  }));
  const approvalArea = createElement("div", { className: "conformance-approval", attributes: { role: "group", "aria-label": "Approval request", hidden: true } });
  const resultArea = createElement("div", { className: "conformance-result", attributes: { "aria-live": "polite" } });
  const card = createElement("li", { className: "card conformance-check", attributes: { "data-check-id": check.id, "aria-labelledby": titleId } }, [
    createElement("div", { className: "conformance-check__header" }, [
      createElement("div", { className: "conformance-check__heading" }, [
        createElement("p", { className: "conformance-check__number num", text: `Check ${checkIndex + 1}` }),
        createElement("h2", { className: "card__title", text: check.title, attributes: { id: titleId } }),
        createElement("p", { className: "conformance-check__spec num", text: `MVP Profile 0.3 ${check.specReferences}` }),
      ]),
      badge,
    ]),
    createElement("p", { className: "card__text", text: check.summary }),
    check.needsVisitorApproval ? createElement("p", { className: "conformance-check__note", text: "This check stops and asks for your approval before contacting the second origin." }) : null,
    createElement("div", { className: "button-row" }, [runButton]),
    approvalArea,
    resultArea,
  ]);
  checkListElement.append(card);
  cardsByCheckId.set(check.id, { card, badge, runButton, approvalArea, resultArea });
  setCheckStatus(check.id, "not-run");
}

if (location.origin !== TENDERLENS_ORIGIN) {
  originNoticeElement.textContent = `Open this page at ${TENDERLENS_ORIGIN}/conformance.html: the second-origin fixtures allow only that origin, so checks run from ${location.origin} will fail.`;
  originNoticeElement.hidden = false;
}

runAllButton.addEventListener("click", () => void runChecks(CONFORMANCE_CHECKS));
runAllButton.disabled = false;
