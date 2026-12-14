// @ts-check
// Small DOM-free checks on UI wording and the activity log cap (fix-pass regressions).
import { test } from "node:test";
import assert from "node:assert/strict";

import { MAXIMUM_ACTIVITY_LOG_ENTRIES, mountActivityLog } from "../../sites/tenderlens/js/agent/activity.js";
import { describeMarketSupplierStatus } from "../../sites/tenderlens/js/ui/progress.js";
import { describeChatStatusForVisitor, describeModelBadgeForVisitor, runStatusNeedsAttention } from "../../sites/tenderlens/js/ui/shell.js";
import { asText, describeRecordedData, findCheckRecordFileProblem, readFingerprintFromQueryString } from "../../sites/tenderlens/js/ui/verify-page.js";
import { savedFileNameFor } from "../../sites/tenderlens/js/agent/export.js";

test("a failed run shows market suppliers as not completed, not as no reply in time", () => {
  const supplier = { id: "bulkline", name: "Bulkline Wholesale", origin: "http://localhost:8081", agentName: "bulkline_quotes", included: true, excludeReason: null };
  const state = /** @type {any} */ ({
    results: null,
    receipts: {},
    supplierAskFailureReasons: {},
    consent: { approvals: { [supplier.origin]: { peerOrigin: supplier.origin, requestText: "x", choice: "allow" } } },
    run: { id: "run-1", status: "failed", error: "The site-paid AI model has reached its limit for now." },
  });
  assert.deepEqual(describeMarketSupplierStatus(supplier, state, null), { tone: "red", text: "Not completed" });
});

test("a market supplier whose asker failed shows the reason while the run waits for the others, and in the results", () => {
  const supplier = { id: "bulkline", name: "Bulkline Wholesale", origin: "http://localhost:8081", agentName: "bulkline_quotes", included: true, excludeReason: null };
  const reason = "AI provider error, no prices from this market supplier";
  const runningState = /** @type {any} */ ({
    results: null,
    receipts: {},
    supplierAskFailureReasons: { [supplier.origin]: reason },
    consent: { approvals: { [supplier.origin]: { peerOrigin: supplier.origin, requestText: "x", choice: "allow" } } },
    run: { id: "run-1", status: "running" },
  });
  assert.deepEqual(describeMarketSupplierStatus(supplier, runningState, null), { tone: "red", text: `Not completed: ${reason}` });
  const doneState = /** @type {any} */ ({
    ...runningState,
    run: { id: "run-1", status: "done" },
    results: { supplierStatuses: [{ supplierId: "bulkline", origin: supplier.origin, status: "no_reply", statusReason: reason }], supplierMatchCounts: {}, lines: [] },
  });
  assert.deepEqual(describeMarketSupplierStatus(supplier, doneState, null), { tone: "red", text: `Not completed: ${reason}` });
  const noReplyWithoutReason = /** @type {any} */ ({ ...doneState, results: { ...doneState.results, supplierStatuses: [{ ...doneState.results.supplierStatuses[0], statusReason: null }] } });
  assert.deepEqual(describeMarketSupplierStatus(supplier, noReplyWithoutReason, null), { tone: "red", text: "No reply in time" });
});

test("the verify page never prints 'undefined' for a missing record field", () => {
  assert.equal(asText(undefined), "not recorded");
  assert.equal(asText(null), "not recorded");
  assert.equal(asText("Umzimvelo"), "Umzimvelo");
  const statements = describeRecordedData(/** @type {any} */ ({ recordedChanges: [{}], recordedExclusions: { declinedSuppliers: [{}] } }));
  assert.ok(statements.length === 2);
  for (const statement of statements) assert.doesNotMatch(statement, /undefined/);
});

test("verify: a PDF chosen as the check record gets a plain message, never the JSON parser's text", () => {
  const pdfMessage = findCheckRecordFileProblem({ fileName: "TenderLens report.pdf", recordText: "%PDF-1.7\n%âãÏÓ\n1 0 obj" });
  assert.equal(pdfMessage, "That file is the PDF report, not the check record. Choose the check-record-….json file that was downloaded with the report.");
  // Recognised by its content even when renamed, and by its name even when the content differs.
  assert.equal(findCheckRecordFileProblem({ fileName: "check-record.json", recordText: "%PDF-1.4" }), pdfMessage);
  assert.equal(findCheckRecordFileProblem({ fileName: "REPORT.PDF", recordText: "" }), pdfMessage);
  const notJsonMessage = findCheckRecordFileProblem({ fileName: "notes.json", recordText: "not json at all" });
  assert.equal(notJsonMessage, "That file isn't a check record (it isn't JSON). Choose the check-record-….json file that was downloaded with the report.");
  assert.doesNotMatch(notJsonMessage, /Unexpected token|position/);
  assert.equal(findCheckRecordFileProblem({ fileName: "check-record-2026-12-07-TL-1A2B-3C4D-5E6F.json", recordText: '{"recordVersion":"x"}' }), null);
});

test("verify: the fingerprint in the page address is used only as a short code or a full hash", () => {
  const fullHash = "7f3a92c1b04e" + "0".repeat(52);
  assert.equal(readFingerprintFromQueryString("?fingerprint=TL-7F3A-92C1-B04E"), "TL-7F3A-92C1-B04E");
  assert.equal(readFingerprintFromQueryString("?fingerprint=tl-7f3a-92c1-b04e"), "TL-7F3A-92C1-B04E");
  assert.equal(readFingerprintFromQueryString(`?fingerprint=${fullHash}`), fullHash);
  assert.equal(readFingerprintFromQueryString(`?fingerprint=${fullHash.toUpperCase()}`), fullHash);
  assert.equal(readFingerprintFromQueryString(""), null);
  for (const notAFingerprint of [
    "?fingerprint=",
    "?fingerprint=TL-7F3A-92C1",
    "?fingerprint=7F3A92C1B04E",
    "?fingerprint=TL-7F3A-92C1-B04G",
    `?fingerprint=${fullHash}0`,
    "?fingerprint=%3Cscript%3Ealert(1)%3C%2Fscript%3E",
    "?fingerprint=%20TL-7F3A-92C1-B04E",
    "?other=TL-7F3A-92C1-B04E",
  ]) {
    assert.equal(readFingerprintFromQueryString(notAFingerprint), null, notAFingerprint);
  }
});

test("the check record is saved under its check's date and short code; the request keeps its name", () => {
  const state = /** @type {any} */ ({ checkRecord: { createdAt: "2026-12-07T23:59:59.000Z" }, fingerprint: { shortCode: "TL-1A2B-3C4D-5E6F", fullHash: "x" } });
  assert.equal(savedFileNameFor(state, "check-record.json"), "check-record-2026-12-07-TL-1A2B-3C4D-5E6F.json");
  assert.equal(savedFileNameFor(state, "clarification-request.txt"), "clarification-request.txt");
});

test("the activity log keeps only the newest entries", () => {
  /** Minimal element stand-ins: the log only appends, counts and removes children. */
  const createFakeElement = () => {
    /** @type {any} */
    const element = {
      children: /** @type {any[]} */ ([]),
      textContent: "",
      dateTime: "",
      parent: null,
      append(/** @type {any[]} */ ...nodes) {
        for (const node of nodes) {
          if (typeof node === "object") node.parent = element;
          element.children.push(node);
        }
      },
      get childElementCount() {
        return element.children.length;
      },
      get firstElementChild() {
        return element.children[0] ?? null;
      },
      remove() {
        element.parent.children.splice(element.parent.children.indexOf(element), 1);
      },
    };
    return element;
  };
  const originalDocument = globalThis.document;
  globalThis.document = /** @type {any} */ ({ createElement: createFakeElement });
  try {
    const trace = new EventTarget();
    const listElement = createFakeElement();
    mountActivityLog({ trace, listElement });
    const totalEvents = MAXIMUM_ACTIVITY_LOG_ENTRIES + 25;
    for (let eventNumber = 1; eventNumber <= totalEvents; eventNumber += 1) {
      trace.dispatchEvent(new CustomEvent("event", { detail: { kind: "model_call", phase: "end", status: "ok", usage: { total_tokens: eventNumber } } }));
    }
    assert.equal(listElement.childElementCount, MAXIMUM_ACTIVITY_LOG_ENTRIES);
    assert.equal(MAXIMUM_ACTIVITY_LOG_ENTRIES, 300);
    assert.match(listElement.children.at(-1).children.at(-1), new RegExp(`\\(${totalEvents} tokens\\)`));
    assert.match(listElement.children[0].children.at(-1), /\(26 tokens\)/);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("the run status bar shows only problems and actions, never plain progress news", () => {
  assert.equal(runStatusNeedsAttention(null), false);
  for (const status of ["awaiting_consent", "running", "done"]) {
    assert.equal(runStatusNeedsAttention({ status, message: "progress news" }), false, status);
    assert.equal(runStatusNeedsAttention({ status, message: "progress news", issues: [] }), false, `${status} with no issues`);
  }
  for (const status of ["failed", "busy", "not_ready"]) {
    assert.equal(runStatusNeedsAttention({ status, message: "a problem" }), true, status);
  }
  assert.equal(runStatusNeedsAttention({}), true, "an unknown status is shown, not hidden");
});

test("finished results with a supplier issue or a recovery action keep the bar visible", () => {
  const declinedIssue = { code: "declined_supplier", message: "Halo Hygiene Distributors: declined, not used." };
  assert.equal(runStatusNeedsAttention({ status: "done", message: "Results are ready.", issues: [declinedIssue] }), true);
  const retry = /** @type {const} */ ({ kind: "retry", label: "Try again", eventName: "tl:start-check" });
  assert.equal(runStatusNeedsAttention({ status: "done", message: "Results are ready.", recoveryAction: retry }), true);
  const openSettings = /** @type {const} */ ({ kind: "open_settings", label: "Use your own key", view: "settings" });
  assert.equal(runStatusNeedsAttention({ status: "running", message: "Asking…", recoveryAction: openSettings }), true);
});

test("the model badge names the AI model without provider or jargon, and keeps error and mock wording", () => {
  assert.equal(describeModelBadgeForVisitor("● real LLM (alibaba/qwen3-30b-a3b-instruct-2507)"), "AI model: qwen3-30b-a3b");
  assert.equal(describeModelBadgeForVisitor("● real LLM (gpt-4o-mini)"), "AI model: gpt-4o-mini");
  assert.equal(describeModelBadgeForVisitor("LLM active (requested: openai/gpt-4o)"), "AI model: gpt-4o");
  assert.equal(describeModelBadgeForVisitor("LLM ERROR — not verified"), "LLM ERROR — not verified");
  assert.equal(describeModelBadgeForVisitor("⚠ MOCK LLM — no real model"), "⚠ MOCK LLM — no real model");
  assert.equal(describeModelBadgeForVisitor("AI model: qwen3-30b-a3b"), "AI model: qwen3-30b-a3b");
});

test("the chat status line names market suppliers and steps in plain words, and leaves unknown wording alone", () => {
  const suppliers = [
    { name: "Bulkline Wholesale", agentName: "bulkline_quotes" },
    { name: "Umzimvelo Hardware", agentName: "umzimvelo_hardware_quotes" },
  ];
  const cases = [
    ["Ask Bulkline finished; reviewing the result…", "Bulkline Wholesale replied"],
    ["Asking Ask Umzimvelo Hardware…", "Asking Umzimvelo Hardware…"],
    ["Ask Umzimvelo Hardware is working…", "Asking Umzimvelo Hardware…"],
    ["Contacting Http://Localhost:8081/Bulkline Quotes…", "Asking Bulkline Wholesale…"],
    ["Ask Bulkline could not complete; continuing with available results…", "Bulkline Wholesale did not reply"],
    ["Website Get Supplier Request finished; reviewing the result…", "Supplier request ready"],
    ["Running Website Compute Fair Range…", "Working out the fair ranges…"],
    ["Bid Checker finished; bringing the answer together…", "The bid checker is writing the answer…"],
    ["Planning your request…", "Planning your request…"],
    ["Running Something New…", "Running Something New…"],
  ];
  for (const [runtimeText, visitorText] of cases) {
    const reworded = describeChatStatusForVisitor(runtimeText, suppliers);
    assert.equal(reworded, visitorText, runtimeText);
    // The reworded text is stable: the page's observer never rewrites its own text.
    assert.equal(describeChatStatusForVisitor(reworded, suppliers), reworded, reworded);
  }
});
