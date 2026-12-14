// @ts-check
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore, selectDeclinedOrigins, selectExcludedSuppliers, selectModelSafeView } from "../../sites/tenderlens/js/state.js";
import { DEFAULT_POLICY, diffSettingsFromPolicy } from "../../sites/tenderlens/js/policy.js";
import { buildCheckRecord } from "../../sites/tenderlens/js/fingerprint.js";
import { commitDraftsToStore, listRuleAndSupplierProblems, listStartProblems, loadPricingScheduleFile } from "../../sites/tenderlens/js/ui/check.js";

const BID_B_EXPECTED = JSON.parse(readFileSync(new URL("../../data/expected/bid-b.json", import.meta.url), "utf8"));
const RECEIPTS_FIXTURE = JSON.parse(readFileSync(new URL("../fixtures/receipts-bid-b.json", import.meta.url), "utf8"));

const BULKLINE_ORIGIN = "http://localhost:8081";
const CARTWHEEL_ORIGIN = "http://localhost:8083";

const SUPPLIERS = [
  { id: "bulkline", name: "Bulkline Wholesale", origin: BULKLINE_ORIGIN, agentName: "bulkline_quotes" },
  { id: "cartwheel", name: "Cartwheel Online", origin: CARTWHEEL_ORIGIN, agentName: "cartwheel_quotes" },
];

const TENDER = {
  tenderNumber: "UMZ/SCM/2026/041",
  municipality: "Umzimvelo Local Municipality",
  tenderDescription: "Cleaning, hygiene & protective supplies for clinics and depots",
  deliveryTown: "Umzimvelo",
  bidderName: "Goldline Projects",
};

const SCHEDULE = {
  fileName: "bid_B_goldline.csv",
  fileSha256: "a".repeat(64),
  lines: [
    { line: 1, description: "Bucket, plastic, 10 L, with handle", quantity: 120, unit: "each", unitPriceInclVatCents: 41200 },
    { line: 2, description: "Mop, cotton, 400 g, with handle", quantity: 80, unit: "each", unitPriceInclVatCents: 8950 },
  ],
};

/** @type {import("../../sites/tenderlens/js/state.js").Results} */
const RESULTS = {
  lines: BID_B_EXPECTED.lines,
  totals: BID_B_EXPECTED.totals,
  supplierMatchCounts: BID_B_EXPECTED.supplierMatchCounts,
  supplierStatuses: [
    { supplierId: "bulkline", origin: BULKLINE_ORIGIN, status: "used", statusReason: null },
    { supplierId: "cartwheel", origin: CARTWHEEL_ORIGIN, status: "excluded", statusReason: "Related party of Goldline Projects" },
  ],
  settingsChanges: [],
  staleExcludedMatches: [],
};

/** A valid Bulkline receipt for SCHEDULE (lines 1 and 2 of the Bid B fixture). */
/** @type {import("../../sites/tenderlens/js/state.js").Receipt} */
const RECEIPT = {
  format: "TENDERLENS-QUOTE/1",
  supplierId: "bulkline",
  town: "Umzimvelo",
  request_text: "TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|120|Bucket, plastic, 10 L, with handle\n2|80|Mop, cotton, 400 g, with handle",
  noDeliveryReason: null,
  items: RECEIPTS_FIXTURE.receiptsByOrigin[BULKLINE_ORIGIN].items.filter(/** @param {{line: number}} item */ (item) => item.line <= 2),
};

/** A store with deterministic run ids "run-1", "run-2", ... */
function makeStore() {
  let runCounter = 0;
  return createStore({ suppliers: SUPPLIERS, createRunId: () => `run-${++runCounter}` });
}

/** A store holding fresh results from a completed run. */
function makeStoreWithResults() {
  const store = makeStore();
  store.setTender(TENDER);
  store.setSchedule(SCHEDULE);
  const runId = store.startRun();
  store.markRunRunning(runId);
  assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, RECEIPT), { applied: true });
  store.setResults(runId, RESULTS);
  store.finishRun(runId);
  return { store, runId };
}

const CHECK_RECORD = /** @type {any} */ ({ recordVersion: "TENDERLENS-RECORD/1" });
const FINGERPRINT = { fullHash: "b".repeat(64), shortCode: "TL-bbbbbbbbbbbb" };

describe("createStore", () => {
  test("starts blank with settings at policy and all suppliers included", () => {
    const state = makeStore().getState();
    assert.equal(state.tender, null);
    assert.equal(state.schedule, null);
    assert.deepEqual(state.settings, { ...DEFAULT_POLICY, changes: [] });
    assert.deepEqual(
      state.suppliers.map((supplier) => [supplier.id, supplier.included, supplier.excludeReason]),
      [
        ["bulkline", true, null],
        ["cartwheel", true, null],
      ],
    );
    assert.deepEqual(state.run, { id: null, status: "idle" });
    assert.deepEqual(state.receipts, {});
    assert.equal(state.results, null);
    assert.equal(state.resultsAreStale, false);
    assert.deepEqual(state.consent, { approvals: {} });
  });

  test("always measures settings against the published DEFAULT_POLICY", () => {
    const state = createStore().getState();
    assert.deepEqual(state.policySettings, DEFAULT_POLICY);
    assert.deepEqual(state.receiptProblems, {});
  });

  test("rejects malformed or duplicate suppliers", () => {
    assert.throws(
      () => createStore({ suppliers: [/** @type {any} */ ({ id: "x", name: "X", origin: "" })] }),
      /suppliers\[0\]\.origin must be a non-empty string/,
    );
    assert.throws(() => createStore({ suppliers: [SUPPLIERS[0], SUPPLIERS[0]] }), /ids must be unique/);
  });

  test("defaults to crypto.randomUUID run ids", () => {
    const store = createStore();
    assert.match(store.startRun(), /^[0-9a-f-]{36}$/);
  });

  test("never freezes or aliases the caller's objects", () => {
    const callerTender = { ...TENDER };
    const store = makeStore();
    store.setTender(callerTender);
    assert.equal(Object.isFrozen(callerTender), false);
    callerTender.bidderName = "Changed after the fact";
    assert.equal(store.getState().tender?.bidderName, "Goldline Projects");
  });

  test("state is deep-frozen and each action produces a new object", () => {
    const store = makeStore();
    const before = store.getState();
    store.setTender(TENDER);
    const after = store.getState();
    assert.notEqual(before, after);
    assert.equal(before.tender, null);
    assert.ok(Object.isFrozen(after));
    assert.ok(Object.isFrozen(after.tender));
    assert.ok(Object.isFrozen(after.suppliers[0]));
    assert.throws(() => {
      /** @type {any} */ (after.tender).bidderName = "x";
    }, TypeError);
  });
});

describe("subscribe", () => {
  test("notifies after every action with the new state until unsubscribed", () => {
    const store = makeStore();
    /** @type {import("../../sites/tenderlens/js/state.js").TenderLensState[]} */
    const notifiedStates = [];
    const unsubscribe = store.subscribe((state) => notifiedStates.push(state));
    store.setTender(TENDER);
    store.setSchedule(SCHEDULE);
    assert.equal(notifiedStates.length, 2);
    assert.equal(notifiedStates[1], store.getState());
    unsubscribe();
    store.updateSetting("handlingAllowanceBp", 700, "Committee policy");
    assert.equal(notifiedStates.length, 2);
  });

  test("an action that fails validation does not change state or notify", () => {
    const store = makeStore();
    let notificationCount = 0;
    store.subscribe(() => notificationCount++);
    const before = store.getState();
    assert.throws(() => store.updateSetting("handlingAllowanceBp", 700));
    assert.equal(store.getState(), before);
    assert.equal(notificationCount, 0);
  });

  test("rejects a non-function listener", () => {
    assert.throws(() => makeStore().subscribe(/** @type {any} */ ("nope")), /listener must be a function/);
  });
});

describe("setTender and setSchedule", () => {
  test("store validated copies", () => {
    const store = makeStore();
    store.setTender(TENDER);
    store.setSchedule(SCHEDULE);
    assert.deepEqual(store.getState().tender, TENDER);
    assert.deepEqual(store.getState().schedule, SCHEDULE);
  });

  test("accept a tender without the optional fields", () => {
    const store = makeStore();
    const requiredOnly = { tenderNumber: TENDER.tenderNumber, deliveryTown: TENDER.deliveryTown, bidderName: TENDER.bidderName };
    store.setTender(requiredOnly);
    assert.equal(store.getState().tender?.tenderNumber, TENDER.tenderNumber);
  });

  test("reject invalid tenders", () => {
    const store = makeStore();
    assert.throws(() => store.setTender({ ...TENDER, bidderName: "  " }), /tender\.bidderName must be a non-empty string/);
    assert.throws(() => store.setTender(/** @type {any} */ ({ ...TENDER, municipality: 7 })), /municipality must be a string/);
    assert.throws(() => store.setTender(/** @type {any} */ (null)), /tender must be an object/);
  });

  test("reject invalid schedules with the offending line", () => {
    const store = makeStore();
    assert.throws(() => store.setSchedule({ ...SCHEDULE, fileSha256: "ABC" }), /fileSha256 must be 64 lower-case hex/);
    assert.throws(() => store.setSchedule({ ...SCHEDULE, lines: [] }), /lines must be a non-empty array/);
    const [firstLine, secondLine] = SCHEDULE.lines;
    assert.throws(() => store.setSchedule({ ...SCHEDULE, lines: [firstLine, { ...secondLine, quantity: 0 }] }), /line 2 quantity must be an integer ≥ 1/);
    assert.throws(
      () => store.setSchedule({ ...SCHEDULE, lines: [{ ...firstLine, unitPriceInclVatCents: 412.5 }] }),
      /line 1 unitPriceInclVatCents must be an integer/,
    );
    assert.throws(() => store.setSchedule({ ...SCHEDULE, lines: [firstLine, firstLine] }), /line 1 appears more than once/);
  });
});

describe("updateSetting", () => {
  test("records a change from policy with its reason", () => {
    const store = makeStore();
    store.updateSetting("significantlyAboveThresholdBp", 3000, "  Volatile market this quarter ");
    const { settings } = store.getState();
    assert.equal(settings.significantlyAboveThresholdBp, 3000);
    assert.deepEqual(settings.changes, [
      { setting: "significantlyAboveThresholdBp", reason: "Volatile market this quarter" },
    ]);
  });

  test("keeps one entry per setting in policy order, and removes it when set back to policy", () => {
    const store = makeStore();
    store.updateSetting("significantlyAboveThresholdBp", 3000, "Reason A");
    store.updateSetting("paymentDelayAllowanceBp", 1200, "Reason B");
    store.updateSetting("significantlyAboveThresholdBp", 3500, "Reason C");
    assert.deepEqual(
      store.getState().settings.changes.map((change) => [change.setting, change.reason]),
      [
        ["paymentDelayAllowanceBp", "Reason B"],
        ["significantlyAboveThresholdBp", "Reason C"],
      ],
    );
    assert.equal(store.getState().settings.significantlyAboveThresholdBp, 3500);
    assert.deepEqual(
      store.getState().settings.changes.map((change) => change.setting),
      ["paymentDelayAllowanceBp", "significantlyAboveThresholdBp"],
    );
    store.updateSetting("significantlyAboveThresholdBp", 2500);
    assert.deepEqual(
      store.getState().settings.changes.map((change) => change.setting),
      ["paymentDelayAllowanceBp"],
    );
  });


  test("settings go straight into policy.js diffSettingsFromPolicy", () => {
    const store = makeStore();
    assert.deepEqual(diffSettingsFromPolicy(store.getState().settings), []);
    store.updateSetting("handlingAllowanceBp", 800, "Rural depots");
    assert.deepEqual(diffSettingsFromPolicy(store.getState().settings), [
      { setting: "handlingAllowanceBp", policyValue: 500, settingValue: 800, reason: "Rural depots" },
    ]);
  });

  test("defaults to DEFAULT_POLICY when no policy is given", () => {
    assert.deepEqual(createStore().getState().settings, { ...DEFAULT_POLICY, changes: [] });
  });

  test("rejects a missing reason, unknown or fixed settings, and non-integer values", () => {
    const store = makeStore();
    assert.throws(() => store.updateSetting("handlingAllowanceBp", 800), /reason for changing handlingAllowanceBp/);
    assert.throws(() => store.updateSetting("handlingAllowanceBp", 800, "   "), /reason for changing handlingAllowanceBp/);
    assert.throws(() => store.updateSetting(/** @type {any} */ ("vatBp"), 1600, "No"), /unknown setting "vatBp"/);
    assert.throws(() => store.updateSetting("handlingAllowanceBp", 7.5, "Why"), /must be an integer ≥ 0/);
    assert.throws(() => store.updateSetting("handlingAllowanceBp", -1, "Why"), /must be an integer ≥ 0/);
  });
});

describe("setSupplierIncluded", () => {
  test("excluding needs a reason; including clears it", () => {
    const store = makeStore();
    store.setSupplierIncluded("cartwheel", false, "Related party of the bidder");
    assert.deepEqual(
      store.getState().suppliers.find((supplier) => supplier.id === "cartwheel"),
      { ...SUPPLIERS[1], included: false, excludeReason: "Related party of the bidder" },
    );
    store.setSupplierIncluded("cartwheel", true);
    assert.equal(store.getState().suppliers[1].excludeReason, null);
    assert.equal(store.getState().suppliers[1].included, true);
  });

  test("rejects an unknown supplier, a missing reason and a non-boolean flag", () => {
    const store = makeStore();
    assert.throws(() => store.setSupplierIncluded("nobody", false, "x"), /Unknown supplier id "nobody"/);
    assert.throws(() => store.setSupplierIncluded("cartwheel", false), /reason for excluding cartwheel/);
    assert.throws(() => store.setSupplierIncluded("cartwheel", /** @type {any} */ ("no"), "x"), /included must be a boolean/);
  });

  test("selectExcludedSuppliers lists excluded suppliers in the check record's shape", () => {
    const store = makeStore();
    assert.deepEqual(selectExcludedSuppliers(store.getState()), []);
    store.setSupplierIncluded("cartwheel", false, "Related party of the bidder");
    assert.deepEqual(selectExcludedSuppliers(store.getState()), [
      { supplierId: "cartwheel", supplierName: "Cartwheel Online", reason: "Related party of the bidder" },
    ]);
  });

  test("setSuppliers accepts an already-excluded supplier only with a reason", () => {
    const store = makeStore();
    assert.throws(() => store.setSuppliers([{ ...SUPPLIERS[0], included: false }]), /exclude reason for bulkline/);
    store.setSuppliers([{ ...SUPPLIERS[0], included: false, excludeReason: "Out of region" }]);
    assert.equal(store.getState().suppliers[0].excludeReason, "Out of region");
  });
});

describe("excluded matches", () => {
  test("add with a reason, then remove", () => {
    const store = makeStore();
    store.addExcludedMatch({ line: 7, supplierId: "bulkline", sku: "BL-1010", reason: "Different product (not anti-fog)" });
    assert.deepEqual(store.getState().excludedMatches, [
      { line: 7, supplierId: "bulkline", sku: "BL-1010", reason: "Different product (not anti-fog)" },
    ]);
    store.removeExcludedMatch(7, "bulkline");
    assert.deepEqual(store.getState().excludedMatches, []);
  });

  test("reject a missing reason, duplicates, unknown suppliers and removing what isn't excluded", () => {
    const store = makeStore();
    assert.throws(() => store.addExcludedMatch({ line: 7, supplierId: "bulkline", sku: "BL-1010", reason: "" }), /reason for excluding line 7 from bulkline/);
    assert.throws(() => store.addExcludedMatch({ line: 0, supplierId: "bulkline", sku: "BL-1010", reason: "x" }), /line must be an integer ≥ 1/);
    assert.throws(() => store.addExcludedMatch({ line: 7, supplierId: "nobody", sku: "X", reason: "x" }), /Unknown supplier id/);
    assert.throws(() => store.addExcludedMatch({ line: 7, supplierId: "bulkline", sku: "", reason: "x" }), /sku for line 7 from bulkline/);
    store.addExcludedMatch({ line: 7, supplierId: "bulkline", sku: "BL-1010", reason: "x" });
    assert.throws(() => store.addExcludedMatch({ line: 7, supplierId: "bulkline", sku: "BL-1010", reason: "y" }), /already excluded/);
    assert.throws(() => store.removeExcludedMatch(8, "bulkline"), /line 8 from bulkline is not excluded/);
  });
});

describe("stale results", () => {
  /** @type {Array<[string, (store: ReturnType<typeof makeStore>) => void]>} */
  const resultInputChanges = [
    ["setTender", (store) => store.setTender({ ...TENDER, deliveryTown: "Exampleton" })],
    ["setSchedule", (store) => store.setSchedule({ ...SCHEDULE, fileName: "other.csv" })],
    ["setSuppliers", (store) => store.setSuppliers(SUPPLIERS)],
    ["updateSetting", (store) => store.updateSetting("handlingAllowanceBp", 900, "Reason")],
    ["setSupplierIncluded", (store) => store.setSupplierIncluded("cartwheel", false, "Reason")],
    ["addExcludedMatch", (store) => store.addExcludedMatch({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: "Reason" })],
  ];

  for (const [actionName, changeInput] of resultInputChanges) {
    test(`${actionName} after results marks them stale and keeps them visible`, () => {
      const { store } = makeStoreWithResults();
      changeInput(store);
      assert.equal(store.getState().resultsAreStale, true);
      assert.notEqual(store.getState().results, null);
    });
  }

  test("removeExcludedMatch after results marks them stale", () => {
    const store = makeStore();
    store.addExcludedMatch({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: "Reason" });
    store.setResults(store.startRun(), RESULTS);
    store.removeExcludedMatch(1, "bulkline");
    assert.equal(store.getState().resultsAreStale, true);
  });

  test("changing inputs before any results does not set the flag", () => {
    const store = makeStore();
    store.setSchedule(SCHEDULE);
    store.updateSetting("handlingAllowanceBp", 900, "Reason");
    assert.equal(store.getState().resultsAreStale, false);
  });

  test("consent changes do not make results stale", () => {
    const { store } = makeStoreWithResults();
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: RECEIPT.request_text, choice: "always" });
    store.forgetAlwaysAllowChoices();
    assert.equal(store.getState().resultsAreStale, false);
  });

  test("setResults clears the flag and the outputs derived from older results", () => {
    const { store, runId } = makeStoreWithResults();
    store.setReportDraft(runId, { letterProseParagraphs: ["Dear committee"] });
    store.setCheckRecord(runId, CHECK_RECORD);
    store.setFingerprint(runId, FINGERPRINT);
    store.updateSetting("handlingAllowanceBp", 900, "Reason");
    assert.deepEqual(store.setResults(runId, RESULTS), { applied: true });
    const state = store.getState();
    assert.equal(state.resultsAreStale, false);
    assert.equal(state.reportDraft, null);
    assert.equal(state.checkRecord, null);
    assert.equal(state.fingerprint, null);
  });

  test("report draft, check record and fingerprint refuse stale or missing results", () => {
    const store = makeStore();
    const runId = store.startRun();
    assert.throws(() => store.setReportDraft(runId, { letterProseParagraphs: [] }), /setReportDraft: no results yet/);
    store.setResults(runId, RESULTS);
    store.updateSetting("handlingAllowanceBp", 900, "Reason");
    assert.throws(() => store.setReportDraft(runId, { letterProseParagraphs: [] }), /setReportDraft: results are stale/);
    assert.throws(() => store.setCheckRecord(runId, CHECK_RECORD), /setCheckRecord: results are stale/);
    assert.throws(() => store.setFingerprint(runId, FINGERPRINT), /setFingerprint: results are stale/);
  });
});

describe("consent", () => {
  test("recordConsent stores one approval per origin, replacing earlier answers", () => {
    const store = makeStore();
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "text 1", choice: "allow" });
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "text 2", choice: "decline" });
    assert.deepEqual(store.getState().consent.approvals, {
      [BULKLINE_ORIGIN]: { peerOrigin: BULKLINE_ORIGIN, requestText: "text 2", choice: "decline" },
    });
  });

  test("recordConsent validates its input", () => {
    const store = makeStore();
    assert.throws(() => store.recordConsent(/** @type {any} */ ({ peerOrigin: BULKLINE_ORIGIN, requestText: "t", choice: "maybe" })), /choice must be one of allow, always, decline/);
    assert.throws(() => store.recordConsent({ peerOrigin: "", requestText: "t", choice: "allow" }), /peerOrigin must be a non-empty string/);
    assert.throws(() => store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "", choice: "allow" }), /requestText must be a non-empty string/);
  });

  test("selectDeclinedOrigins lists only declined origins", () => {
    const store = makeStore();
    assert.deepEqual(selectDeclinedOrigins(store.getState()), []);
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "t", choice: "allow" });
    store.recordConsent({ peerOrigin: CARTWHEEL_ORIGIN, requestText: "t", choice: "decline" });
    assert.deepEqual(selectDeclinedOrigins(store.getState()), [CARTWHEEL_ORIGIN]);
  });

  test("forgetAlwaysAllowChoices clears only 'always' approvals", () => {
    const store = makeStore();
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "t", choice: "always" });
    store.recordConsent({ peerOrigin: CARTWHEEL_ORIGIN, requestText: "t", choice: "allow" });
    store.forgetAlwaysAllowChoices();
    assert.deepEqual(Object.keys(store.getState().consent.approvals), [CARTWHEEL_ORIGIN]);
  });
});

describe("runs", () => {
  test("startRun issues a new id, awaits consent, clears run outputs and one-time consent", () => {
    const { store, runId: firstRunId } = makeStoreWithResults();
    store.setReportDraft(firstRunId, { letterProseParagraphs: ["p"] });
    store.setCheckRecord(firstRunId, CHECK_RECORD);
    store.setFingerprint(firstRunId, FINGERPRINT);
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "t", choice: "always" });
    store.recordConsent({ peerOrigin: CARTWHEEL_ORIGIN, requestText: "t", choice: "allow" });

    const secondRunId = store.startRun();
    const state = store.getState();
    assert.equal(firstRunId, "run-1");
    assert.equal(secondRunId, "run-2");
    assert.deepEqual(state.run, { id: "run-2", status: "awaiting_consent" });
    assert.deepEqual(state.receipts, {});
    assert.equal(state.results, null);
    assert.equal(state.resultsAreStale, false);
    assert.equal(state.reportDraft, null);
    assert.equal(state.checkRecord, null);
    assert.equal(state.fingerprint, null);
    assert.deepEqual(Object.keys(state.consent.approvals), [BULKLINE_ORIGIN]);
    assert.deepEqual(state.tender, TENDER, "inputs are kept");
  });

  test("startRun fails fast on a bad or repeated generated id", () => {
    assert.throws(() => createStore({ createRunId: () => "" }).startRun(), /generated run id/);
    const store = createStore({ createRunId: () => "same" });
    store.startRun();
    assert.throws(() => store.startRun(), /returned the current run id again/);
  });

  test("lifecycle: awaiting_consent → running → done", () => {
    const store = makeStore();
    const runId = store.startRun();
    assert.deepEqual(store.markRunRunning(runId), { applied: true });
    assert.equal(store.getState().run.status, "running");
    assert.deepEqual(store.finishRun(runId), { applied: true });
    assert.deepEqual(store.getState().run, { id: runId, status: "done" });
  });

  test("out-of-order transitions on the current run throw", () => {
    const store = makeStore();
    const runId = store.startRun();
    assert.throws(() => store.finishRun(runId), /is awaiting_consent, expected running/);
    store.markRunRunning(runId);
    assert.throws(() => store.markRunRunning(runId), /is running, expected awaiting_consent/);
  });

  test("failRun records a user-safe error and requires one", () => {
    const store = makeStore();
    const runId = store.startRun();
    assert.throws(() => store.failRun(runId, ""), /failRun: error/);
    assert.deepEqual(store.failRun(runId, "Market supplier calls timed out"), { applied: true });
    assert.deepEqual(store.getState().run, { id: runId, status: "failed", error: "Market supplier calls timed out" });
  });

  test("actions for an old run id are ignored with an explicit outcome", () => {
    const store = makeStore();
    const oldRunId = store.startRun();
    const currentRunId = store.startRun();
    store.markRunRunning(currentRunId);
    const before = store.getState();
    const ignored = { applied: false, reason: "not_current_run" };
    assert.deepEqual(store.recordReceipt(oldRunId, BULKLINE_ORIGIN, RECEIPT), ignored);
    assert.deepEqual(store.markRunRunning(oldRunId), ignored);
    assert.deepEqual(store.finishRun(oldRunId), ignored);
    assert.deepEqual(store.failRun(oldRunId, "late"), ignored);
    assert.deepEqual(store.setResults(oldRunId, RESULTS), ignored);
    assert.deepEqual(store.setReportDraft(oldRunId, { letterProseParagraphs: [] }), ignored);
    assert.deepEqual(store.setCheckRecord(oldRunId, CHECK_RECORD), ignored);
    assert.deepEqual(store.setFingerprint(oldRunId, FINGERPRINT), ignored);
    assert.equal(store.getState(), before);
  });
});

describe("recordReceipt", () => {
  /** A running run with tender and schedule loaded. */
  function makeRunningStore() {
    const store = makeStore();
    store.setTender(TENDER);
    store.setSchedule(SCHEDULE);
    const runId = store.startRun();
    store.markRunRunning(runId);
    return { store, runId };
  }

  test("stores the receipt by origin for the current running run", () => {
    const { store, runId } = makeRunningStore();
    assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, RECEIPT), { applied: true });
    assert.deepEqual(store.getState().receipts, { [BULKLINE_ORIGIN]: RECEIPT });
    assert.deepEqual(store.getState().receiptProblems, {});
  });

  test("rejects an invalid receipt with its reason; a later valid one replaces the problem", () => {
    const { store, runId } = makeRunningStore();
    const floatPriceReceipt = structuredClone(RECEIPT);
    /** @type {any} */ (floatPriceReceipt.items[0]).deliveredInclVatCents = 38.7;
    assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, floatPriceReceipt), { applied: false, reason: "invalid_receipt" });
    assert.deepEqual(store.getState().receipts, {});
    assert.match(store.getState().receiptProblems[BULKLINE_ORIGIN], /Line 1: a price is not whole cents/);
    for (const junk of [null, "receipt", { ...RECEIPT, town: "Exampleton" }, { ...RECEIPT, items: RECEIPT.items.slice(0, 1) }]) {
      assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, junk), { applied: false, reason: "invalid_receipt" });
    }
    assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, RECEIPT), { applied: true });
    assert.deepEqual(store.getState().receiptProblems, {});
    assert.deepEqual(store.getState().receipts, { [BULKLINE_ORIGIN]: RECEIPT });
    store.recordReceipt(runId, BULKLINE_ORIGIN, floatPriceReceipt);
    assert.deepEqual(store.getState().receipts, {}, "an invalid reply replaces an earlier valid one");
    store.startRun();
    assert.deepEqual(store.getState().receiptProblems, {}, "a new run clears receipt problems");
  });

  test("ignores receipts before the run is running", () => {
    const store = makeStore();
    const runId = store.startRun();
    assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, RECEIPT), { applied: false, reason: "run_not_running" });
    assert.deepEqual(store.getState().receipts, {});
  });

  test("ignores receipts from excluded or unknown supplier origins", () => {
    const store = makeStore();
    store.setSupplierIncluded("cartwheel", false, "Related party");
    const runId = store.startRun();
    store.markRunRunning(runId);
    const notIncluded = { applied: false, reason: "supplier_not_included" };
    assert.deepEqual(store.recordReceipt(runId, CARTWHEEL_ORIGIN, RECEIPT), notIncluded);
    assert.deepEqual(store.recordReceipt(runId, "http://evil.example", RECEIPT), notIncluded);
    assert.deepEqual(store.getState().receipts, {});
  });

  test("ignores receipts with no current run", () => {
    assert.deepEqual(makeStore().recordReceipt("run-1", BULKLINE_ORIGIN, RECEIPT), { applied: false, reason: "not_current_run" });
  });
});

describe("recordSupplierAskFailure", () => {
  const REASON = "AI provider error, no prices from this market supplier";

  /** A running run with tender and schedule loaded. */
  function makeRunningStore() {
    const store = makeStore();
    store.setTender(TENDER);
    store.setSchedule(SCHEDULE);
    const runId = store.startRun();
    store.markRunRunning(runId);
    return { store, runId };
  }

  test("records the reason by origin, and a late receipt from that supplier is refused in this run", () => {
    const { store, runId } = makeRunningStore();
    assert.deepEqual(store.recordSupplierAskFailure(runId, BULKLINE_ORIGIN, `  ${REASON} `), { applied: true });
    assert.deepEqual(store.getState().supplierAskFailureReasons, { [BULKLINE_ORIGIN]: REASON });
    assert.deepEqual(store.recordReceipt(runId, BULKLINE_ORIGIN, RECEIPT), { applied: false, reason: "supplier_ask_failed" });
    assert.deepEqual(store.getState().receipts, {});
    assert.deepEqual(store.getState().receiptProblems, {});
  });

  test("a new run clears the failure, so the supplier can reply again", () => {
    const { store, runId } = makeRunningStore();
    store.recordSupplierAskFailure(runId, BULKLINE_ORIGIN, REASON);
    const nextRunId = store.startRun();
    assert.deepEqual(store.getState().supplierAskFailureReasons, {});
    store.markRunRunning(nextRunId);
    assert.deepEqual(store.recordReceipt(nextRunId, BULKLINE_ORIGIN, RECEIPT), { applied: true });
  });

  test("is ignored once the supplier replied, outside a running run, and for excluded or unknown origins", () => {
    const { store, runId } = makeRunningStore();
    store.recordReceipt(runId, BULKLINE_ORIGIN, RECEIPT);
    assert.deepEqual(store.recordSupplierAskFailure(runId, BULKLINE_ORIGIN, REASON), { applied: false, reason: "supplier_already_replied" });
    store.setSupplierIncluded("cartwheel", false, "Related party");
    assert.deepEqual(store.recordSupplierAskFailure(runId, CARTWHEEL_ORIGIN, REASON), { applied: false, reason: "supplier_not_included" });
    assert.deepEqual(store.recordSupplierAskFailure(runId, "http://evil.example", REASON), { applied: false, reason: "supplier_not_included" });
    assert.deepEqual(store.recordSupplierAskFailure("run-0", BULKLINE_ORIGIN, REASON), { applied: false, reason: "not_current_run" });
    store.finishRun(runId);
    store.setSupplierIncluded("cartwheel", true);
    assert.deepEqual(store.recordSupplierAskFailure(runId, CARTWHEEL_ORIGIN, REASON), { applied: false, reason: "run_not_running" });
    assert.deepEqual(store.getState().supplierAskFailureReasons, {});
  });

  test("needs a reason", () => {
    const { store, runId } = makeRunningStore();
    assert.throws(() => store.recordSupplierAskFailure(runId, BULKLINE_ORIGIN, " "), /recordSupplierAskFailure: reason must be a non-empty string/);
  });
});

describe("results and derived outputs", () => {
  test("setResults validates its shape", () => {
    const store = makeStore();
    const runId = store.startRun();
    assert.throws(() => store.setResults(runId, /** @type {any} */ ({ lines: [], supplierStatuses: [] })), /results\.totals must be an object/);
    assert.throws(() => store.setResults(runId, /** @type {any} */ ({ totals: {} })), /results\.lines must be an array/);
    assert.throws(() => store.setResults(runId, /** @type {any} */ ({ lines: [], totals: {} })), /results\.supplierStatuses must be an array/);
  });

  test("setReportDraft, setCheckRecord and setFingerprint store values once results are fresh", () => {
    const { store, runId } = makeStoreWithResults();
    assert.deepEqual(store.setReportDraft(runId, { letterProseParagraphs: ["We ask for clarification on lines 1 and 3."] }), { applied: true });
    assert.deepEqual(store.setCheckRecord(runId, CHECK_RECORD), { applied: true });
    assert.deepEqual(store.setFingerprint(runId, FINGERPRINT), { applied: true });
    const state = store.getState();
    assert.deepEqual(state.reportDraft, { letterProseParagraphs: ["We ask for clarification on lines 1 and 3."] });
    assert.deepEqual(state.checkRecord, CHECK_RECORD);
    assert.deepEqual(state.fingerprint, FINGERPRINT);
  });

  test("validation of report draft and fingerprint", () => {
    const { store, runId } = makeStoreWithResults();
    assert.throws(() => store.setReportDraft(runId, /** @type {any} */ ({})), /letterProseParagraphs must be an array/);
    assert.throws(() => store.setFingerprint(runId, FINGERPRINT), /no check record/);
    store.setCheckRecord(runId, CHECK_RECORD);
    assert.throws(() => store.setFingerprint(runId, { ...FINGERPRINT, fullHash: "xyz" }), /fullHash must be 64 lower-case hex/);
    assert.throws(() => store.setFingerprint(runId, { ...FINGERPRINT, shortCode: "" }), /shortCode must be a non-empty string/);
  });
});

describe("resetForNewCheck", () => {
  test("clears the check but keeps suppliers (re-included) and 'always' consent", () => {
    const { store } = makeStoreWithResults();
    store.updateSetting("handlingAllowanceBp", 900, "Reason");
    store.setSupplierIncluded("cartwheel", false, "Reason");
    store.addExcludedMatch({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: "Reason" });
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText: "t", choice: "always" });
    store.recordConsent({ peerOrigin: CARTWHEEL_ORIGIN, requestText: "t", choice: "decline" });

    store.resetForNewCheck();
    const state = store.getState();
    assert.equal(state.tender, null);
    assert.equal(state.schedule, null);
    assert.deepEqual(state.settings, { ...DEFAULT_POLICY, changes: [] });
    assert.deepEqual(
      state.suppliers.map((supplier) => [supplier.id, supplier.included, supplier.excludeReason]),
      [
        ["bulkline", true, null],
        ["cartwheel", true, null],
      ],
    );
    assert.deepEqual(state.excludedMatches, []);
    assert.deepEqual(state.run, { id: null, status: "idle" });
    assert.deepEqual(state.receipts, {});
    assert.equal(state.results, null);
    assert.equal(state.resultsAreStale, false);
    assert.deepEqual(Object.keys(state.consent.approvals), [BULKLINE_ORIGIN]);
  });
});

describe("selectModelSafeView", () => {
  test("contains schedule lines, prices and results but never the bidder name or tender number", () => {
    const { store } = makeStoreWithResults();
    const view = selectModelSafeView(store.getState());
    const serialisedView = JSON.stringify(view);
    assert.ok(!serialisedView.includes(TENDER.bidderName), "bidder name leaked");
    assert.ok(!serialisedView.includes(TENDER.tenderNumber), "tender number leaked");
    assert.deepEqual(Object.keys(view).sort(), ["lines", "results", "resultsAreStale"]);
    assert.deepEqual(view.lines, SCHEDULE.lines);
    assert.deepEqual(view.results?.lines, RESULTS.lines);
    assert.deepEqual(view.results?.totals, RESULTS.totals);
    assert.deepEqual(view.results?.supplierStatuses, [
      { supplierId: "bulkline", status: "used" },
      { supplierId: "cartwheel", status: "excluded" },
    ]);
    assert.equal(view.resultsAreStale, false);
  });

  test("drops unknown fields so future state additions cannot leak", () => {
    const { store } = makeStoreWithResults();
    const state = store.getState();
    const stateWithLeakyFields = /** @type {any} */ ({
      ...state,
      schedule: { ...state.schedule, lines: state.schedule?.lines.map((line) => ({ ...line, bidderName: TENDER.bidderName })) },
      results: {
        ...RESULTS,
        lines: RESULTS.lines.map((line) => ({ ...line, tenderNumber: TENDER.tenderNumber })),
        totals: { ...RESULTS.totals, bidderName: TENDER.bidderName },
        settingsChanges: [{ setting: "handlingAllowanceBp", reason: `Agreed with ${TENDER.bidderName}` }],
        bidderName: TENDER.bidderName,
      },
    });
    const serialisedView = JSON.stringify(selectModelSafeView(stateWithLeakyFields));
    assert.ok(!serialisedView.includes(TENDER.bidderName));
    assert.ok(!serialisedView.includes(TENDER.tenderNumber));
  });

  test("works before anything is loaded and reports staleness", () => {
    assert.deepEqual(selectModelSafeView(makeStore().getState()), { lines: [], results: null, resultsAreStale: false });
    const { store } = makeStoreWithResults();
    store.updateSetting("handlingAllowanceBp", 900, "Reason");
    assert.equal(selectModelSafeView(store.getState()).resultsAreStale, true);
  });
});

describe("contract with fingerprint.js", () => {
  test("state feeds buildCheckRecord without reshaping (receipts via Object.values)", () => {
    const { store } = makeStoreWithResults();
    store.updateSetting("significantlyAboveThresholdBp", 3000, "Volatile market");
    store.setSupplierIncluded("cartwheel", false, "Related party");
    store.addExcludedMatch({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: "Different size" });
    const state = store.getState();
    if (!state.tender || !state.schedule || !state.results) throw new Error("fixture must load tender, schedule and results");
    const settingsChanges = diffSettingsFromPolicy(state.settings);
    const record = buildCheckRecord({
      tender: state.tender,
      schedule: state.schedule,
      settings: state.settings,
      policy: state.policySettings,
      settingsChanges,
      excludedSuppliers: selectExcludedSuppliers(state),
      excludedMatches: state.excludedMatches,
      supplierStatuses: state.results.supplierStatuses,
      receipts: Object.values(state.receipts),
      createdAt: "2026-12-07T10:42:00.000Z",
    });
    assert.deepEqual(record.settings.chosen, { ...DEFAULT_POLICY, significantlyAboveThresholdBp: 3000 });
    assert.deepEqual(record.settings.changes, [
      { setting: "significantlyAboveThresholdBp", policyValue: 2500, settingValue: 3000, reason: "Volatile market" },
    ]);
    assert.deepEqual(record.excludedSuppliers, [{ supplierId: "cartwheel", supplierName: "Cartwheel Online", reason: "Related party" }]);
    assert.equal(record.receipts.length, 1);
  });
});

describe("partial tender: file load fills drafts, commit stores the tender (js/ui/check.js)", () => {
  const SCHEDULE_HEADER_ROW = "line,description,quantity,unit,unit_price_incl_vat";
  const TABLE_ONLY_CSV = [SCHEDULE_HEADER_ROW, "1,Bucket,10,each,41.20", "2,Mop,5,each,89.50"].join("\r\n");
  const FULL_CSV = readFileSync(new URL("../../data/bids/bid_B_goldline.csv", import.meta.url));
  const TENDER_PROBLEMS = ["Tender number", "Delivery town", "Bidder name"];

  /** A UiContext over a real store and a minimal UI state store, recording what it was asked to do. */
  function makeUiContext(store = makeStore()) {
    /** @type {any} */
    let uiState = {
      activeView: "ready",
      scheduleSource: null,
      selectedSampleId: null,
      signedScheduleConfirmed: false,
      scheduleFileErrors: [],
      scheduleFileName: null,
      missingTenderFields: [],
      tenderDraft: { tenderNumber: "", municipality: "", tenderDescription: "", deliveryTown: "", bidderName: "" },
      settingDrafts: {},
      supplierDrafts: {},
    };
    const calls = { startNewCheck: 0, recalculations: /** @type {string[]} */ ([]) };
    const context = /** @type {any} */ ({
      store,
      ui: { get: () => uiState, update: (/** @type {object} */ changes) => (uiState = { ...uiState, ...changes }), subscribe: () => () => {} },
      showView: () => assert.fail("loading a file must not change the view"),
      requestRecalculation: (/** @type {string} */ reason) => calls.recalculations.push(reason),
      startNewCheck: () => {
        calls.startNewCheck += 1;
        store.resetForNewCheck();
      },
    });
    return { store, context, calls };
  }

  /** @param {any} context @param {string | Uint8Array} csv @param {'upload' | 'sample'} [source] */
  function load(context, csv, source = "upload") {
    const bytes = typeof csv === "string" ? new TextEncoder().encode(csv) : new Uint8Array(csv);
    return loadPricingScheduleFile(context, { bytes, fileName: "schedule.csv", source });
  }

  test("a table-only file loads: schedule stored, tender left out of the store, its details asked for", async () => {
    const { store, context } = makeUiContext();
    assert.equal(await load(context, TABLE_ONLY_CSV), true);
    const ui = context.ui.get();
    assert.equal(store.getState().tender, null);
    assert.equal(store.getState().schedule?.lines.length, 2);
    assert.deepEqual(ui.missingTenderFields, ["tender_number", "delivery_town", "bidder_name"]);
    assert.deepEqual(ui.tenderDraft, { tenderNumber: "", municipality: "", tenderDescription: "", deliveryTown: "", bidderName: "" });
    const problems = listStartProblems(store.getState(), ui);
    for (const problem of TENDER_PROBLEMS) assert.ok(problems.includes(problem), `expected "${problem}" in ${JSON.stringify(problems)}`);
  });

  test("committing incomplete details never calls setTender (validateTender would throw on \"\")", async () => {
    const { store, context } = makeUiContext();
    await load(context, TABLE_ONLY_CSV);
    context.ui.update({ tenderDraft: { ...context.ui.get().tenderDraft, tenderNumber: "ABC/1", deliveryTown: "  " } });
    assert.doesNotThrow(() => commitDraftsToStore(context, { includeTender: true }));
    assert.equal(store.getState().tender, null);
    assert.throws(() => store.setTender({ tenderNumber: "ABC/1", deliveryTown: "", bidderName: "" }), /setTender: tender\.deliveryTown/);
  });

  test("filled-in details reach the store on commit, trimmed, and clear the tender problems", async () => {
    const { store, context } = makeUiContext();
    await load(context, TABLE_ONLY_CSV);
    context.ui.update({
      signedScheduleConfirmed: true,
      tenderDraft: { ...context.ui.get().tenderDraft, tenderNumber: " ABC/SCM/2026/012 ", deliveryTown: "Exampleton", bidderName: "Example Supplies" },
    });
    commitDraftsToStore(context, { includeTender: true });
    assert.deepEqual(store.getState().tender, { tenderNumber: "ABC/SCM/2026/012", deliveryTown: "Exampleton", bidderName: "Example Supplies" });
    assert.deepEqual(listStartProblems(store.getState(), context.ui.get()), []);
  });

  test("a file with header rows fills every draft (description included) and asks for nothing", async () => {
    const { store, context } = makeUiContext();
    assert.equal(await load(context, FULL_CSV, "sample"), true);
    const ui = context.ui.get();
    assert.deepEqual(ui.missingTenderFields, []);
    assert.deepEqual(listStartProblems(store.getState(), ui), [], "a sample needs no signed-schedule confirmation");
    commitDraftsToStore(context, { includeTender: true });
    assert.deepEqual(store.getState().tender, TENDER);
  });

  test("an upload needs the signed-schedule confirmation; a sample doesn't", async () => {
    const { store, context } = makeUiContext();
    await load(context, FULL_CSV, "upload");
    assert.deepEqual(listStartProblems(store.getState(), context.ui.get()), ["Confirm it matches the signed schedule"]);
    context.ui.update({ signedScheduleConfirmed: true });
    assert.deepEqual(listStartProblems(store.getState(), context.ui.get()), []);
  });

  test("rule and supplier changes commit without the tender; only the start path stores it", async () => {
    const { store, context, calls } = makeUiContext();
    await load(context, FULL_CSV, "sample");
    context.ui.update({ supplierDrafts: { cartwheel: { included: false, reason: "Related party" } } });
    commitDraftsToStore(context);
    assert.equal(store.getState().tender, null, "a supplier change must not store the tender");
    assert.equal(store.getState().suppliers.find((supplier) => supplier.id === "cartwheel")?.excludeReason, "Related party");
    assert.deepEqual(calls.recalculations, ["market_supplier"]);

    // A later table-only file can't leave the first file's tender behind.
    await load(context, TABLE_ONLY_CSV);
    commitDraftsToStore(context);
    assert.equal(store.getState().tender, null);
  });

  test("listRuleAndSupplierProblems reports only rule and supplier drafts (Back to results gate)", async () => {
    const { store, context } = makeUiContext();
    await load(context, TABLE_ONLY_CSV);
    assert.deepEqual(listRuleAndSupplierProblems(store.getState(), context.ui.get()), [], "missing tender details don't block it");
    context.ui.update({ supplierDrafts: { bulkline: { included: false, reason: " " } } });
    assert.deepEqual(listRuleAndSupplierProblems(store.getState(), context.ui.get()), [
      "A reason for leaving out Bulkline Wholesale",
      "At least 2 market suppliers",
    ]);
  });

  test("regression: a table-only file after a finished run starts a new check without throwing", async () => {
    const { store } = makeStoreWithResults();
    const { context, calls } = makeUiContext(store);
    assert.equal(await load(context, TABLE_ONLY_CSV), true);
    assert.equal(calls.startNewCheck, 1);
    assert.equal(store.getState().tender, null);
    assert.equal(store.getState().results, null);
    assert.equal(store.getState().schedule?.lines.length, 2);
  });

  test("an invalid file keeps the earlier schedule and reports its errors", async () => {
    const { store, context } = makeUiContext();
    await load(context, FULL_CSV, "sample");
    assert.equal(await load(context, "not,a,schedule"), false);
    assert.equal(store.getState().schedule?.fileName, "schedule.csv");
    assert.ok(context.ui.get().scheduleFileErrors.length > 0);
    assert.ok(listStartProblems(store.getState(), context.ui.get()).includes("Pricing schedule file"));
  });
});
