// @ts-check
/**
 * Golden pipeline (plan task 2.7): the deterministic core wired end to end, the way the
 * TenderLens page will run it, with the four supplier catalogues standing in for the
 * market supplier sites:
 *
 *   bid CSV bytes → parsePricingSchedule → state store → formatRequest → quoteRequest × 4
 *   → recordReceipt (keyed by local origin) → computeFairRange → buildCheckRecord
 *   → computeFingerprint
 *
 * Results must deep-equal data/expected/bid-{a,b}.json and the fingerprints are pinned.
 * Every module receives state values as they are: no field renaming between modules.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { formatRequest, parseRequest } from "../../shared/request-format.js";
import { quoteRequest } from "../../shared/quote-engine.js";
import { parsePricingSchedule } from "../../sites/tenderlens/js/csv.js";
import { computeFairRange } from "../../sites/tenderlens/js/fair-range.js";
import { buildCheckRecord, computeFingerprint, sha256Hex } from "../../sites/tenderlens/js/fingerprint.js";
import { createStore, selectDeclinedOrigins, selectExcludedSuppliers } from "../../sites/tenderlens/js/state.js";

/** @param {string} relativePath */
const readRepoFile = (relativePath) => readFileSync(new URL(`../../${relativePath}`, import.meta.url));
/** @param {string} relativePath */
const readRepoJson = (relativePath) => JSON.parse(readRepoFile(relativePath).toString("utf8"));

const FIXED_CREATED_AT = "2026-12-07T10:42:00.000Z";

// Computed once from this pipeline and frozen: a change means the record, the data or a
// rule changed, which must be a deliberate decision.
const BID_A_GOLDEN_FULL_HASH = "73fd3ad0e791aadea22c754f00c557a6ec87a13ab01d66a3046323d3befa53e7";
const BID_B_GOLDEN_FULL_HASH = "8a38590022dcc94b655e4351dc4aa1df58843f1466508ced13427913c4e54e19";

const BID_CASES = [
  { bidLabel: "Bid A", bidFileName: "bid_A_thandeka.csv", expected: readRepoJson("data/expected/bid-a.json"), goldenFullHash: BID_A_GOLDEN_FULL_HASH },
  { bidLabel: "Bid B", bidFileName: "bid_B_goldline.csv", expected: readRepoJson("data/expected/bid-b.json"), goldenFullHash: BID_B_GOLDEN_FULL_HASH },
];

const environments = readRepoJson("config/environments.json");
const LOCAL_SITE_ORIGINS = environments.environments.local.siteOrigins;

/** Supplier sites in display order (the order comparables appear in), from the environment config. */
const SUPPLIER_SITE_IDS = environments.sites
  .filter(/** @param {{siteRole: string}} site */ (site) => site.siteRole === "supplier")
  .map(/** @param {{siteId: string}} site */ (site) => site.siteId);

/** @type {Map<string, import("../../shared/quote-engine.js").Catalogue>} catalogue by supplier id */
const CATALOGUES_BY_SUPPLIER_ID = new Map(
  SUPPLIER_SITE_IDS.map(/** @param {string} siteId */ (siteId) => [siteId, readRepoJson(`data/catalogues/${siteId}.json`)]),
);

/** @returns {import("../../sites/tenderlens/js/state.js").SupplierInput[]} */
function localSuppliers() {
  return SUPPLIER_SITE_IDS.map(/** @param {string} siteId */ (siteId) => {
    const { supplier } = /** @type {any} */ (CATALOGUES_BY_SUPPLIER_ID.get(siteId));
    assert.equal(supplier.supplierId, siteId, "catalogue supplier id must equal the site id");
    return { id: siteId, name: supplier.supplierName, origin: LOCAL_SITE_ORIGINS[siteId], agentName: supplier.agentName };
  });
}

/**
 * @typedef {ReturnType<typeof createStore>} TenderLensStore
 * @typedef {object} PipelineOptions
 * @property {string} bidFileName file in data/bids/
 * @property {(store: TenderLensStore) => void} [applyCommitteeChoices] settings changes and exclusions, made before the run
 * @property {(origins: string[]) => string[]} [orderReceiptArrival] order in which supplier replies arrive
 * @property {string[]} [declinedSupplierIds] suppliers the user declines on the permission card
 * @property {(receipt: any, supplierId: string) => any} [alterReceipt] simulates a supplier sending a bad reply
 */

/**
 * Runs the whole deterministic pipeline through the state store, the way the page does.
 * @param {PipelineOptions} options
 */
async function runPipeline({
  bidFileName,
  applyCommitteeChoices = () => {},
  orderReceiptArrival = (origins) => origins,
  declinedSupplierIds = [],
  alterReceipt = (receipt) => receipt,
}) {
  const bidFileBytes = new Uint8Array(readRepoFile(`data/bids/${bidFileName}`));
  const parsedSchedule = parsePricingSchedule(bidFileBytes, { fileName: bidFileName });
  if (!parsedSchedule.ok) throw new Error(`${bidFileName} did not parse: ${JSON.stringify(parsedSchedule.errors)}`);

  let runCounter = 0;
  const store = createStore({ createRunId: () => `run-${++runCounter}` });
  store.setSuppliers(localSuppliers());
  store.setTender(parsedSchedule.tender);
  store.setSchedule({ fileName: bidFileName, fileSha256: await sha256Hex(bidFileBytes), lines: parsedSchedule.lines });
  applyCommitteeChoices(store);

  const stateBeforeRun = store.getState();
  const tender = /** @type {NonNullable<typeof stateBeforeRun.tender>} */ (stateBeforeRun.tender);
  const scheduleLines = /** @type {NonNullable<typeof stateBeforeRun.schedule>} */ (stateBeforeRun.schedule).lines;
  // Only the delivery town and line/quantity/description go to suppliers.
  const requestText = formatRequest({
    town: tender.deliveryTown,
    lines: scheduleLines.map(({ line, quantity, description }) => ({ line, quantity, description })),
  });

  const runId = store.startRun();
  const includedSuppliers = stateBeforeRun.suppliers.filter((supplier) => supplier.included);
  for (const supplier of includedSuppliers) {
    const choice = declinedSupplierIds.includes(supplier.id) ? "decline" : "allow";
    store.recordConsent({ peerOrigin: supplier.origin, requestText, choice });
  }
  assert.deepEqual(store.markRunRunning(runId), { applied: true });

  const contactedSuppliers = includedSuppliers.filter((supplier) => !declinedSupplierIds.includes(supplier.id));
  const receiptsByArrivalOrigin = new Map(
    contactedSuppliers.map((supplier) => [
      supplier.origin,
      alterReceipt(quoteRequest({ catalogue: /** @type {any} */ (CATALOGUES_BY_SUPPLIER_ID.get(supplier.id)), requestText }), supplier.id),
    ]),
  );
  /** @type {Record<string, import("../../sites/tenderlens/js/state.js").RunScopedOutcome>} */
  const receiptOutcomesByOrigin = {};
  for (const origin of orderReceiptArrival([...receiptsByArrivalOrigin.keys()])) {
    receiptOutcomesByOrigin[origin] = store.recordReceipt(runId, origin, receiptsByArrivalOrigin.get(origin));
  }
  assert.deepEqual(store.finishRun(runId), { applied: true });

  const stateAfterRun = store.getState();
  const results = computeFairRange({
    lines: scheduleLines,
    receiptsByOrigin: stateAfterRun.receipts,
    receiptProblemsByOrigin: stateAfterRun.receiptProblems,
    suppliers: stateAfterRun.suppliers,
    excludedMatches: stateAfterRun.excludedMatches,
    declinedOrigins: selectDeclinedOrigins(stateAfterRun),
    settings: stateAfterRun.settings,
    expectedRequestText: requestText,
    deliveryTown: tender.deliveryTown,
  });
  assert.deepEqual(store.setResults(runId, results), { applied: true });

  const checkRecord = buildCheckRecord({
    tender,
    schedule: /** @type {NonNullable<typeof stateAfterRun.schedule>} */ (stateAfterRun.schedule),
    settings: stateAfterRun.settings,
    policy: stateAfterRun.policySettings,
    settingsChanges: results.settingsChanges,
    excludedSuppliers: selectExcludedSuppliers(stateAfterRun),
    excludedMatches: stateAfterRun.excludedMatches,
    supplierStatuses: results.supplierStatuses,
    receipts: Object.values(stateAfterRun.receipts),
    createdAt: FIXED_CREATED_AT,
  });
  assert.deepEqual(store.setCheckRecord(runId, checkRecord), { applied: true });
  const fingerprint = await computeFingerprint(checkRecord);
  assert.deepEqual(store.setFingerprint(runId, fingerprint), { applied: true });

  return { bidFileBytes, requestText, store, results, checkRecord, fingerprint, receiptOutcomesByOrigin };
}

/**
 * @param {ReturnType<typeof computeFairRange>} results
 * @param {number} lineNumber
 */
function findRatedLine(results, lineNumber) {
  const ratedLine = results.lines.find((candidate) => candidate.line === lineNumber);
  assert.ok(ratedLine, `line ${lineNumber} missing from results`);
  return ratedLine;
}

for (const { bidLabel, bidFileName, expected, goldenFullHash } of BID_CASES) {
  describe(`golden pipeline: ${bidLabel} (${bidFileName})`, async () => {
    const pipeline = await runPipeline({ bidFileName });
    const finalState = pipeline.store.getState();

    test("parses the tender and the expected settings", () => {
      assert.deepEqual(finalState.tender, expected.tender);
      assert.equal(finalState.schedule?.fileName, expected.bidFileName);
      const ratingSettingNames = Object.keys(expected.settings);
      const ratingSettings = Object.fromEntries(
        Object.entries(finalState.settings).filter(([settingName]) => ratingSettingNames.includes(settingName)),
      );
      assert.deepEqual(ratingSettings, expected.settings);
      assert.deepEqual(finalState.settings.changes, []);
    });

    test("request text carries only town, line, quantity and description", () => {
      assert.ok(!pipeline.requestText.includes(expected.tender.bidderName), "bidder name in request text");
      assert.ok(!pipeline.requestText.includes(expected.tender.tenderNumber), "tender number in request text");
      const parsedRequest = parseRequest(pipeline.requestText);
      assert.equal(parsedRequest.town, expected.requestDeliveryTown);
      assert.deepEqual(
        parsedRequest.lines,
        expected.lines.map(/** @param {any} expectedLine */ (expectedLine) => ({
          line: expectedLine.line,
          quantity: expectedLine.qty,
          description: expectedLine.description,
        })),
      );
    });

    test("receipts are keyed by the local supplier origins and answer the exact request", () => {
      assert.deepEqual(Object.keys(finalState.receipts).sort(), Object.values(LOCAL_SITE_ORIGINS).filter((origin) => origin !== LOCAL_SITE_ORIGINS.tenderlens).sort());
      for (const [origin, receipt] of Object.entries(finalState.receipts)) {
        assert.equal(LOCAL_SITE_ORIGINS[receipt.supplierId], origin);
        assert.equal(receipt.request_text, pipeline.requestText);
      }
      assert.deepEqual(finalState.run, { id: "run-1", status: "done" });
      assert.ok(Object.values(pipeline.receiptOutcomesByOrigin).every((outcome) => outcome.applied));
      assert.deepEqual(finalState.receiptProblems, {});
    });

    test("results deep-equal the expected lines, totals and match counts", () => {
      assert.equal(pipeline.results.lines.length, expected.lines.length);
      for (const expectedLine of expected.lines) {
        assert.deepEqual(findRatedLine(pipeline.results, expectedLine.line), expectedLine, `line ${expectedLine.line}`);
      }
      assert.deepEqual(pipeline.results.totals, expected.totals);
      assert.deepEqual(pipeline.results.supplierMatchCounts, expected.supplierMatchCounts);
      assert.deepEqual(
        pipeline.results.supplierStatuses.map((supplierStatus) => supplierStatus.status),
        ["used", "used", "used", "used"],
      );
      assert.deepEqual(pipeline.results.settingsChanges, []);
      assert.deepEqual(pipeline.results.staleExcludedMatches, []);
      assert.deepEqual(finalState.results, pipeline.results);
      assert.equal(finalState.resultsAreStale, false);
    });

    test("check record holds the raw-file SHA-256, the schedule and every receipt", () => {
      const independentSha256 = createHash("sha256").update(pipeline.bidFileBytes).digest("hex");
      assert.deepEqual(pipeline.checkRecord.bidFile, { fileName: bidFileName, sha256: independentSha256 });
      assert.deepEqual(pipeline.checkRecord.scheduleLines, finalState.schedule?.lines);
      assert.deepEqual(pipeline.checkRecord.tender, expected.tender);
      assert.deepEqual(pipeline.checkRecord.receipts.map((receipt) => receipt.supplierId), [...SUPPLIER_SITE_IDS].sort());
      assert.deepEqual(pipeline.checkRecord.settings.chosen, { ...finalState.policySettings });
      assert.deepEqual(pipeline.checkRecord.settings.changes, []);
      assert.deepEqual(pipeline.checkRecord.excludedSuppliers, []);
      assert.deepEqual(pipeline.checkRecord.excludedMatches, []);
      assert.deepEqual(pipeline.checkRecord.declinedSuppliers, []);
      assert.deepEqual(finalState.checkRecord, pipeline.checkRecord);
    });

    test("fingerprint is pinned and stable on a second run", async () => {
      assert.equal(pipeline.fingerprint.fullHash, goldenFullHash);
      assert.equal(
        pipeline.fingerprint.shortCode,
        `TL-${goldenFullHash.slice(0, 4)}-${goldenFullHash.slice(4, 8)}-${goldenFullHash.slice(8, 12)}`.toUpperCase(),
      );
      assert.deepEqual(finalState.fingerprint, pipeline.fingerprint);
      const secondPipeline = await runPipeline({ bidFileName });
      assert.deepEqual(secondPipeline.fingerprint, pipeline.fingerprint);
    });

    test("fingerprint does not depend on receipt arrival order", async () => {
      const reversedPipeline = await runPipeline({ bidFileName, orderReceiptArrival: (origins) => [...origins].reverse() });
      assert.deepEqual(Object.keys(reversedPipeline.store.getState().receipts), Object.keys(finalState.receipts).reverse());
      assert.deepEqual(reversedPipeline.results, pipeline.results);
      assert.equal(reversedPipeline.fingerprint.fullHash, goldenFullHash);
    });
  });
}

describe("golden pipeline: Bid B with committee changes", async () => {
  const CARTWHEEL_EXCLUDE_REASON = "Cartwheel only sells online with long lead times";
  const EXCLUDED_MATCH_REASON = "Bulkline bucket has no handle, not comparable";
  const THRESHOLD_CHANGE_REASON = "Committee asked for a stricter check";
  const expectedBidB = readRepoJson("data/expected/bid-b.json");

  const baselinePipeline = await runPipeline({ bidFileName: "bid_B_goldline.csv" });
  const changedPipeline = await runPipeline({
    bidFileName: "bid_B_goldline.csv",
    applyCommitteeChoices: (store) => {
      store.setSupplierIncluded("cartwheel", false, CARTWHEEL_EXCLUDE_REASON);
      store.addExcludedMatch({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: EXCLUDED_MATCH_REASON });
      store.updateSetting("significantlyAboveThresholdBp", 500, THRESHOLD_CHANGE_REASON);
    },
  });
  const changedState = changedPipeline.store.getState();

  test("the excluded supplier gets no request and no receipt", () => {
    assert.equal(Object.hasOwn(changedState.receipts, LOCAL_SITE_ORIGINS.cartwheel), false);
    assert.equal(Object.keys(changedState.receipts).length, 3);
    assert.equal(Object.hasOwn(changedState.consent.approvals, LOCAL_SITE_ORIGINS.cartwheel), false);
  });

  test("results apply the exclusion, the excluded match and the threshold", () => {
    const cartwheelStatus = changedPipeline.results.supplierStatuses.find((supplierStatus) => supplierStatus.supplierId === "cartwheel");
    assert.deepEqual(cartwheelStatus, {
      supplierId: "cartwheel",
      origin: LOCAL_SITE_ORIGINS.cartwheel,
      status: "excluded",
      statusReason: CARTWHEEL_EXCLUDE_REASON,
    });
    const bucketLine = findRatedLine(changedPipeline.results, 1);
    assert.deepEqual(bucketLine.comparables.map((comparable) => comparable.supplierId), ["umzimvelo-hardware", "halo-hygiene"]);
    // Even count: (4499 + 5108) × 11500 / 20000 = 5524.025 → 5524
    assert.equal(bucketLine.topCents, 5524);
    assert.equal(bucketLine.rating, "significantly_above");
    assert.notDeepEqual(changedPipeline.results.totals, expectedBidB.totals);
    assert.deepEqual(changedPipeline.results.staleExcludedMatches, []);
    assert.deepEqual(changedPipeline.results.settingsChanges, [
      { setting: "significantlyAboveThresholdBp", policyValue: 2500, settingValue: 500, reason: THRESHOLD_CHANGE_REASON },
    ]);
  });

  test("the check record states every change and exclusion with its reason", () => {
    assert.deepEqual(changedPipeline.checkRecord.settings.changes, [
      { setting: "significantlyAboveThresholdBp", policyValue: 2500, settingValue: 500, reason: THRESHOLD_CHANGE_REASON },
    ]);
    assert.equal(changedPipeline.checkRecord.settings.chosen.significantlyAboveThresholdBp, 500);
    assert.equal(Object.hasOwn(changedPipeline.checkRecord.settings.chosen, "changes"), false);
    assert.equal(changedPipeline.checkRecord.settings.policyDefaults.significantlyAboveThresholdBp, 2500);
    assert.deepEqual(changedPipeline.checkRecord.excludedSuppliers, [
      { supplierId: "cartwheel", supplierName: "Cartwheel Online", reason: CARTWHEEL_EXCLUDE_REASON },
    ]);
    assert.deepEqual(changedPipeline.checkRecord.excludedMatches, [
      { line: 1, supplierId: "bulkline", sku: "BL-1010", reason: EXCLUDED_MATCH_REASON },
    ]);
    assert.deepEqual(changedPipeline.checkRecord.receipts.map((receipt) => receipt.supplierId), ["bulkline", "halo-hygiene", "umzimvelo-hardware"]);
  });

  test("the fingerprint differs from the unchanged check and is stable", async () => {
    assert.notEqual(changedPipeline.fingerprint.fullHash, baselinePipeline.fingerprint.fullHash);
    assert.deepEqual(changedState.fingerprint, changedPipeline.fingerprint);
    const changedAgain = await runPipeline({
      bidFileName: "bid_B_goldline.csv",
      applyCommitteeChoices: (store) => {
        store.addExcludedMatch({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: EXCLUDED_MATCH_REASON });
        store.updateSetting("significantlyAboveThresholdBp", 500, THRESHOLD_CHANGE_REASON);
        store.setSupplierIncluded("cartwheel", false, CARTWHEEL_EXCLUDE_REASON);
      },
      orderReceiptArrival: (origins) => [...origins].reverse(),
    });
    assert.equal(changedAgain.fingerprint.fullHash, changedPipeline.fingerprint.fullHash);
  });
});

describe("golden pipeline: Bid B with a malformed and a declined supplier", async () => {
  const pipeline = await runPipeline({
    bidFileName: "bid_B_goldline.csv",
    declinedSupplierIds: ["cartwheel"],
    alterReceipt: (receipt, supplierId) => {
      if (supplierId !== "halo-hygiene") return receipt;
      const floatPriceReceipt = structuredClone(receipt);
      floatPriceReceipt.items[0].deliveredInclVatCents = 51.08;
      return floatPriceReceipt;
    },
  });
  const finalState = pipeline.store.getState();

  test("the float-price reply is rejected on capture and never stored", () => {
    assert.deepEqual(pipeline.receiptOutcomesByOrigin[LOCAL_SITE_ORIGINS["halo-hygiene"]], { applied: false, reason: "invalid_receipt" });
    assert.equal(Object.hasOwn(finalState.receipts, LOCAL_SITE_ORIGINS["halo-hygiene"]), false);
    assert.match(finalState.receiptProblems[LOCAL_SITE_ORIGINS["halo-hygiene"]], /Line 1: a price is not whole cents/);
  });

  test("statuses: malformed supplier could not be read, declined supplier declined, others used", () => {
    assert.deepEqual(
      pipeline.results.supplierStatuses.map((supplierStatus) => [supplierStatus.supplierId, supplierStatus.status]),
      [
        ["bulkline", "used"],
        ["umzimvelo-hardware", "used"],
        ["cartwheel", "declined"],
        ["halo-hygiene", "could_not_read_reply"],
      ],
    );
    // Line 1 keeps only Bulkline and Umzimvelo: (3870 + 4499) × 11500 / 20000 = 4812.175 → 4812
    assert.equal(findRatedLine(pipeline.results, 1).topCents, 4812);
  });

  test("a fingerprint is still produced; the record holds only usable receipts and the decline", async () => {
    assert.match(pipeline.fingerprint.fullHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(pipeline.checkRecord.receipts.map((receipt) => receipt.supplierId), ["bulkline", "umzimvelo-hardware"]);
    assert.deepEqual(pipeline.checkRecord.declinedSuppliers, [{ supplierId: "cartwheel" }]);
    assert.deepEqual(finalState.fingerprint, pipeline.fingerprint);
    const again = await runPipeline({
      bidFileName: "bid_B_goldline.csv",
      declinedSupplierIds: ["cartwheel"],
      alterReceipt: (receipt, supplierId) => {
        if (supplierId !== "halo-hygiene") return receipt;
        const floatPriceReceipt = structuredClone(receipt);
        floatPriceReceipt.items[0].deliveredInclVatCents = 51.08;
        return floatPriceReceipt;
      },
      orderReceiptArrival: (origins) => [...origins].reverse(),
    });
    assert.equal(again.fingerprint.fullHash, pipeline.fingerprint.fullHash);
  });
});
