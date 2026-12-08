// @ts-check
// Consent gate (sites/tenderlens/js/agent/consent.js): stored decisions and live cards.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createStoreWithBidB, receiptsFixture } from "./agent-test-helpers.mjs";
import { decideStoredConsent, installConsentGate } from "../../sites/tenderlens/js/agent/consent.js";
import { selectDeclinedOrigins } from "../../sites/tenderlens/js/state.js";

const { buildSupplierRequestText, computeResultsFromState } = await import("../../sites/tenderlens/js/agent/turns.js");

const BULKLINE_ORIGIN = "http://localhost:8081";
const UMZIMVELO_ORIGIN = "http://localhost:8082";
const ALL_ORIGINS = Object.keys(receiptsFixture.receiptsByOrigin);

/**
 * A Bid B store with a running run where every supplier was allowed on a card.
 * @param {{ choicesByOrigin?: Record<string, 'allow' | 'always' | 'decline'> }} [options]
 */
async function createRunningStore({ choicesByOrigin = {} } = {}) {
  const store = await createStoreWithBidB();
  const requestText = buildSupplierRequestText(store.getState());
  const runId = store.startRun();
  for (const origin of ALL_ORIGINS) store.recordConsent({ peerOrigin: origin, requestText, choice: choicesByOrigin[origin] ?? "allow" });
  store.markRunRunning(runId);
  return { store, requestText, runId };
}

/**
 * @param {string} origin
 * @param {string} requestText
 */
function networkConsentInfo(origin, requestText) {
  return { kind: "network", peerOrigin: new URL(origin).host, requestText };
}

describe("decideStoredConsent while the price check runs", () => {
  const thisTurn = { originsToAskThisTurn: ALL_ORIGINS, declineAllNetworkCalls: false };

  test("a stored decline declines the origin whatever the request text", async () => {
    const { store } = await createRunningStore({ choicesByOrigin: { [BULKLINE_ORIGIN]: "decline" } });
    const decision = decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, "some other text"), state: store.getState(), turnContext: thisTurn });
    assert.equal(decision.decision, "decline");
  });

  test("a supplier not to be asked in this turn is declined without a card, even if always allowed", async () => {
    const { store, requestText } = await createRunningStore({ choicesByOrigin: { [UMZIMVELO_ORIGIN]: "always" } });
    const turnContext = { originsToAskThisTurn: [BULKLINE_ORIGIN], declineAllNetworkCalls: false };
    assert.equal(decideStoredConsent({ info: networkConsentInfo(UMZIMVELO_ORIGIN, requestText), state: store.getState(), turnContext }).decision, "decline");
    assert.equal(decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, requestText), state: store.getState(), turnContext }).decision, "allow");
  });

  test("after the watchdog gave up, every network call is declined", async () => {
    const { store, requestText } = await createRunningStore();
    const decision = decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, requestText), state: store.getState(), turnContext: { originsToAskThisTurn: ALL_ORIGINS, declineAllNetworkCalls: true } });
    assert.equal(decision.decision, "decline");
  });

  test("an allowed supplier asked with different text gets a live card", async () => {
    const { store } = await createRunningStore();
    assert.equal(decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, "changed text"), state: store.getState(), turnContext: thisTurn }).decision, "ask");
  });
});

describe("decideStoredConsent outside a run", () => {
  test("always-allowed exact text is allowed and other text asks; one-time allows don't carry over", async () => {
    const store = await createStoreWithBidB();
    const requestText = buildSupplierRequestText(store.getState());
    store.recordConsent({ peerOrigin: BULKLINE_ORIGIN, requestText, choice: "always" });
    store.recordConsent({ peerOrigin: UMZIMVELO_ORIGIN, requestText, choice: "allow" });
    const state = store.getState();
    assert.equal(decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, requestText), state }).decision, "allow");
    assert.equal(decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, "other"), state }).decision, "ask");
    assert.equal(decideStoredConsent({ info: networkConsentInfo(UMZIMVELO_ORIGIN, requestText), state }).decision, "ask");
    assert.equal(decideStoredConsent({ info: networkConsentInfo("http://evil.example", requestText), state }).decision, "decline");
  });
});

describe("installConsentGate live cards", () => {
  /**
   * @param {any} store
   * @param {'allow' | 'always' | 'decline'} liveChoice
   */
  function installGate(store, liveChoice) {
    const engine = { onConsent: /** @type {any} */ (async () => "allow") };
    installConsentGate({ engine, store, askForConsent: async () => liveChoice, turnContext: () => ({ originsToAskThisTurn: ALL_ORIGINS, declineAllNetworkCalls: false }) });
    return engine;
  }

  test("a live decline for a pre-allowed supplier shows as declined in the results, not as no reply", async () => {
    const { store, requestText } = await createRunningStore();
    const engine = installGate(store, "decline");
    assert.equal(await engine.onConsent(networkConsentInfo(BULKLINE_ORIGIN, "text the model changed")), "decline");
    assert.ok(selectDeclinedOrigins(store.getState()).includes(BULKLINE_ORIGIN));
    // Later requests to that supplier in this run are declined without another card.
    assert.equal(decideStoredConsent({ info: networkConsentInfo(BULKLINE_ORIGIN, requestText), state: store.getState(), turnContext: { originsToAskThisTurn: ALL_ORIGINS, declineAllNetworkCalls: false } }).decision, "decline");
    const results = computeResultsFromState(store.getState(), requestText);
    assert.equal(results.supplierStatuses.find((supplierStatus) => supplierStatus.origin === BULKLINE_ORIGIN)?.status, "declined");
  });

  test("a live decline never turns a supplier that already replied into a declined one", async () => {
    const { store, runId } = await createRunningStore();
    store.recordReceipt(runId, BULKLINE_ORIGIN, receiptsFixture.receiptsByOrigin[BULKLINE_ORIGIN]);
    const engine = installGate(store, "decline");
    assert.equal(await engine.onConsent(networkConsentInfo(BULKLINE_ORIGIN, "a stray second request")), "decline");
    assert.equal(selectDeclinedOrigins(store.getState()).includes(BULKLINE_ORIGIN), false);
  });

  test("a live decline outside a run is returned but not stored", async () => {
    const store = await createStoreWithBidB();
    const engine = installGate(store, "decline");
    assert.equal(await engine.onConsent(networkConsentInfo(BULKLINE_ORIGIN, "visitor chat request")), "decline");
    assert.deepEqual(selectDeclinedOrigins(store.getState()), []);
  });
});
