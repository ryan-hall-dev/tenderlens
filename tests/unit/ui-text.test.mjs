// @ts-check
// Small DOM-free checks on UI wording and the activity log cap (fix-pass regressions).
import { test } from "node:test";
import assert from "node:assert/strict";

import { MAXIMUM_ACTIVITY_LOG_ENTRIES, mountActivityLog } from "../../sites/tenderlens/js/agent/activity.js";
import { describeMarketSupplierStatus } from "../../sites/tenderlens/js/ui/progress.js";
import { asText, describeRecordedData } from "../../sites/tenderlens/js/ui/verify-page.js";

test("a failed run shows market suppliers as not completed, not as no reply in time", () => {
  const supplier = { id: "bulkline", name: "Bulkline Wholesale", origin: "http://localhost:8081", agentName: "bulkline_quotes", included: true, excludeReason: null };
  const state = /** @type {any} */ ({
    results: null,
    receipts: {},
    consent: { approvals: { [supplier.origin]: { peerOrigin: supplier.origin, requestText: "x", choice: "allow" } } },
    run: { id: "run-1", status: "failed", error: "The site-paid AI model has reached its limit for now." },
  });
  assert.deepEqual(describeMarketSupplierStatus(supplier, state, null), { tone: "red", text: "Not completed" });
});

test("the verify page never prints 'undefined' for a missing record field", () => {
  assert.equal(asText(undefined), "not recorded");
  assert.equal(asText(null), "not recorded");
  assert.equal(asText("Umzimvelo"), "Umzimvelo");
  const statements = describeRecordedData(/** @type {any} */ ({ recordedChanges: [{}], recordedExclusions: { declinedSuppliers: [{}] } }));
  assert.ok(statements.length === 2);
  for (const statement of statements) assert.doesNotMatch(statement, /undefined/);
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
