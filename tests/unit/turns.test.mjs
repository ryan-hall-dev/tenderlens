// @ts-check
// Turn orchestration (sites/tenderlens/js/agent/turns.js) against a fake runtime chat.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createFakeReceiptTap, createFakeRuntimeChat, createStoreWithBidB, receiptsFixture } from "./agent-test-helpers.mjs";
import { computeFingerprint } from "../../sites/tenderlens/js/fingerprint.js";

// Imported after the helpers, which create the generated shared/ copy turns.js needs.
const {
  DRAFT_REQUEST_TURN_TEXT,
  PRICE_CHECK_TURN_TEXT,
  SCHEDULE_CHANGED_DURING_RUN_MESSAGE,
  UNSENT_CHAT_TEXT_MESSAGE,
  UnsentChatTextError,
  buildSupplierRequestText,
  classifyTurnFailure,
  computeAndRecordResults,
  createTurnOrchestrator,
  startTurnThroughChat,
} = await import("../../sites/tenderlens/js/agent/turns.js");

/** @typedef {import("../../sites/tenderlens/js/agent/turns.js").RunStatusDetail} RunStatusDetail */

const FIXED_CLOCK = () => new Date("2026-12-08T10:00:00.000Z");

/**
 * An orchestrator on a Bid B store. Permission cards allow everything; the fake chat runs
 * `whenPriceCheckTurnStarts` when the price-check turn is sent.
 * @param {{ onPriceCheckTurn?: (context: { store: any, chat: ReturnType<typeof createFakeRuntimeChat>, runId: string }) => void, orchestratorOptions?: Record<string, unknown> }} [options]
 */
async function createOrchestratorHarness({ onPriceCheckTurn, orchestratorOptions = {} } = {}) {
  const store = await createStoreWithBidB();
  const chat = createFakeRuntimeChat();
  /** @type {RunStatusDetail[]} */
  const publishedStatuses = [];
  const orchestrator = createTurnOrchestrator({
    store,
    trace: chat.trace,
    receiptTap: /** @type {any} */ (createFakeReceiptTap()),
    askForConsent: async () => "allow",
    publishRunStatus: (detail) => publishedStatuses.push(detail),
    clock: FIXED_CLOCK,
    documentRef: /** @type {any} */ (chat.documentRef),
    startTimeoutMilliseconds: 200,
    watchdogMilliseconds: 1000,
    ...orchestratorOptions,
  });
  chat.onSend = (turnText) => {
    if (turnText === PRICE_CHECK_TURN_TEXT && onPriceCheckTurn) {
      onPriceCheckTurn({ store, chat, runId: /** @type {string} */ (store.getState().run.id) });
      return;
    }
    const endRun = chat.startRun(turnText);
    if (turnText === PRICE_CHECK_TURN_TEXT) recordAllFixtureReceipts(store);
    queueMicrotask(() => endRun("ok"));
  };
  return { store, chat, orchestrator, publishedStatuses };
}

/** @param {any} store */
function recordAllFixtureReceipts(store) {
  const runId = store.getState().run.id;
  for (const [origin, receipt] of Object.entries(receiptsFixture.receiptsByOrigin)) store.recordReceipt(runId, origin, receipt);
}

/** @param {any} store */
async function assertFingerprintMatchesCheckRecord(store) {
  const state = store.getState();
  assert.ok(state.checkRecord, "a check record is stored");
  assert.ok(state.fingerprint, "a fingerprint is stored");
  assert.equal(state.fingerprint.fullHash, (await computeFingerprint(state.checkRecord)).fullHash, "the fingerprint is the hash of the stored check record");
}

describe("startTurnThroughChat", () => {
  test("resolves not_started when the runtime doesn't start the turn, and classifies it as a settings problem", async () => {
    const chat = createFakeRuntimeChat();
    const turnResult = await startTurnThroughChat({ trace: chat.trace, turnText: PRICE_CHECK_TURN_TEXT, startTimeoutMilliseconds: 20, watchdogMilliseconds: 5000, documentRef: /** @type {any} */ (chat.documentRef) });
    assert.equal(turnResult.status, "not_started");
    assert.match(String(turnResult.error), /didn't start.*AI model settings/);
    const failure = classifyTurnFailure(turnResult, "tl:start-check");
    assert.equal(failure?.issue.code, "assistant_not_connected");
    assert.equal(failure?.recoveryAction.kind, "open_settings");
  });

  test("a refused start leaves no page text behind, and a page turn text in the box is not the visitor's", async () => {
    const chat = createFakeRuntimeChat();
    // Like the runtime with no model configured: Send keeps the text and starts nothing.
    chat.documentRef.querySelector = ((originalQuerySelector) => (/** @type {string} */ selector) =>
      selector === "#ns-send" ? { click() {} } : originalQuerySelector(selector))(chat.documentRef.querySelector);
    const turnResult = await startTurnThroughChat({ trace: chat.trace, turnText: PRICE_CHECK_TURN_TEXT, startTimeoutMilliseconds: 20, documentRef: /** @type {any} */ (chat.documentRef) });
    assert.equal(turnResult.status, "not_started");
    assert.equal(chat.chatInput.value, "");
    chat.chatInput.value = PRICE_CHECK_TURN_TEXT;
    const secondAttempt = await startTurnThroughChat({ trace: chat.trace, turnText: PRICE_CHECK_TURN_TEXT, startTimeoutMilliseconds: 20, documentRef: /** @type {any} */ (chat.documentRef) });
    assert.equal(secondAttempt.status, "not_started", "the page's own leftover text doesn't count as busy");
  });

  test("a turn that starts in time is not cut off by the start timeout", async () => {
    const chat = createFakeRuntimeChat();
    chat.onSend = (turnText) => {
      const endRun = chat.startRun(turnText);
      setTimeout(() => endRun("ok"), 60);
    };
    const turnResult = await startTurnThroughChat({ trace: chat.trace, turnText: PRICE_CHECK_TURN_TEXT, startTimeoutMilliseconds: 20, watchdogMilliseconds: 5000, documentRef: /** @type {any} */ (chat.documentRef) });
    assert.equal(turnResult.status, "ok");
  });

  test("never overwrites text the visitor typed into the chat box", () => {
    const chat = createFakeRuntimeChat();
    chat.chatInput.value = "  what does line 3 mean?";
    let sendCount = 0;
    chat.onSend = () => (sendCount += 1);
    assert.throws(() => startTurnThroughChat({ trace: chat.trace, turnText: PRICE_CHECK_TURN_TEXT, documentRef: /** @type {any} */ (chat.documentRef) }), UnsentChatTextError);
    assert.equal(chat.chatInput.value, "  what does line 3 mean?");
    assert.equal(sendCount, 0);
  });
});

describe("price check turn", () => {
  test("Bid B with four replies finishes with results and a fingerprint of the stored record", async () => {
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness();
    await orchestrator.runPriceCheck();
    assert.equal(store.getState().run.status, "done");
    assert.equal(publishedStatuses.at(-1)?.status, "done");
    await assertFingerprintMatchesCheckRecord(store);
  });

  test("reports busy, and starts no run, when the visitor has unsent chat text", async () => {
    const { store, chat, orchestrator, publishedStatuses } = await createOrchestratorHarness();
    chat.chatInput.value = "hello";
    await orchestrator.runPriceCheck();
    assert.equal(store.getState().run.id, null);
    assert.deepEqual(publishedStatuses.map((status) => [status.status, status.message]), [["busy", UNSENT_CHAT_TEXT_MESSAGE]]);
    assert.equal(chat.chatInput.value, "hello");
  });

  test("fails, without results, when the schedule changes while suppliers are asked", async () => {
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness({
      onPriceCheckTurn: ({ store: runStore, chat }) => {
        const endRun = chat.startRun(PRICE_CHECK_TURN_TEXT);
        recordAllFixtureReceipts(runStore);
        const schedule = runStore.getState().schedule;
        runStore.setSchedule({ ...schedule, lines: schedule.lines.map((/** @type {any} */ line, /** @type {number} */ index) => (index === 0 ? { ...line, quantity: line.quantity + 1 } : line)) });
        queueMicrotask(() => endRun("ok"));
      },
    });
    await orchestrator.runPriceCheck();
    const state = store.getState();
    assert.equal(state.run.status, "failed");
    assert.equal(/** @type {any} */ (state.run).error, SCHEDULE_CHANGED_DURING_RUN_MESSAGE);
    assert.equal(state.results, null);
    assert.equal(publishedStatuses.at(-1)?.errorCode, "schedule_changed");
  });

  test("fails with the settings hint when the assistant never starts the turn", async () => {
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness({ onPriceCheckTurn: () => {} });
    await orchestrator.runPriceCheck();
    assert.equal(store.getState().run.status, "failed");
    const lastStatus = publishedStatuses.at(-1);
    assert.equal(lastStatus?.errorCode, "assistant_not_connected");
    assert.equal(lastStatus?.recoveryAction?.kind, "open_settings");
  });

  test("after the watchdog fires, network consent is declined until the abandoned turn ends", async () => {
    /** @type {(() => void) | null} */
    let endAbandonedTurn = null;
    const { store, chat, orchestrator } = await createOrchestratorHarness({
      orchestratorOptions: { watchdogMilliseconds: 40 },
      onPriceCheckTurn: ({ chat }) => {
        const endRun = chat.startRun(PRICE_CHECK_TURN_TEXT);
        endAbandonedTurn = () => endRun("ok");
      },
    });
    await orchestrator.runPriceCheck();
    assert.equal(store.getState().run.status, "failed");
    assert.equal(orchestrator.consentTurnContext().declineAllNetworkCalls, true);
    /** @type {() => void} */ (/** @type {unknown} */ (endAbandonedTurn))();
    // The visitor's next chat turn starts before any consent request: it is not blocked.
    chat.turnIsActive = true;
    assert.equal(orchestrator.consentTurnContext().declineAllNetworkCalls, false);
  });

  test("lists only this turn's suppliers to the consent gate while the turn runs", async () => {
    /** @type {string[]} */
    let originsDuringTurn = [];
    const { orchestrator } = await createOrchestratorHarness({
      onPriceCheckTurn: ({ store: runStore, chat }) => {
        const endRun = chat.startRun(PRICE_CHECK_TURN_TEXT);
        originsDuringTurn = orchestrator.consentTurnContext().originsToAskThisTurn;
        recordAllFixtureReceipts(runStore);
        queueMicrotask(() => endRun("ok"));
      },
    });
    await orchestrator.runPriceCheck();
    assert.deepEqual(originsDuringTurn, Object.keys(receiptsFixture.receiptsByOrigin));
    assert.deepEqual(orchestrator.consentTurnContext().originsToAskThisTurn, []);
  });
});

describe("results, check record and fingerprint", () => {
  test("computeAndRecordResults drops the fingerprint when the check record is replaced while hashing", async () => {
    const { store, orchestrator } = await createOrchestratorHarness();
    await orchestrator.runPriceCheck();
    const state = store.getState();
    const runId = /** @type {string} */ (state.run.id);
    const expectedRequestText = buildSupplierRequestText(state);
    const pendingComputation = computeAndRecordResults({ store, runId, expectedRequestText, clock: FIXED_CLOCK });
    // A newer computation replaces the record before the first hash finishes.
    const newerCheckRecord = /** @type {any} */ ({ ...store.getState().checkRecord, createdAt: "2026-12-08T10:05:00.000Z" });
    store.setCheckRecord(runId, newerCheckRecord);
    const outcome = await pendingComputation;
    assert.deepEqual(outcome, { applied: false, results: null });
    assert.equal(store.getState().fingerprint, null, "no fingerprint for a record it wasn't computed from");
  });

  test("overlapping recalculations end with the fingerprint of the latest check record", async () => {
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness();
    await orchestrator.runPriceCheck();
    const runId = /** @type {string} */ (store.getState().run.id);
    store.updateSetting("handlingAllowanceBp", 700, "Remote site");
    const firstRecalculation = orchestrator.recalculateResults(runId);
    store.updateSetting("handlingAllowanceBp", 900, "Remote site, longer haul");
    const secondRecalculation = orchestrator.recalculateResults(runId);
    await Promise.all([firstRecalculation, secondRecalculation]);
    const state = store.getState();
    assert.equal(state.resultsAreStale, false);
    assert.equal(/** @type {any} */ (state.checkRecord).settings.chosen.handlingAllowanceBp, 900);
    await assertFingerprintMatchesCheckRecord(store);
    assert.equal(publishedStatuses.filter((status) => status.turn === "recalculate" && status.status === "done").length, 2);
  });
});

describe("draft request turn", () => {
  /**
   * @param {{ wordingRefusalsDuringTurn: number }} options
   */
  async function runDraftWithoutResult({ wordingRefusalsDuringTurn }) {
    let wordingRefusalCount = 0;
    const harness = await createOrchestratorHarness({ orchestratorOptions: { countReportWordingRefusals: () => wordingRefusalCount } });
    await harness.orchestrator.runPriceCheck();
    harness.chat.onSend = (turnText) => {
      assert.equal(turnText, DRAFT_REQUEST_TURN_TEXT);
      const endRun = harness.chat.startRun(turnText);
      wordingRefusalCount += wordingRefusalsDuringTurn;
      queueMicrotask(() => endRun("ok"));
    };
    await harness.orchestrator.runDraftRequest(/** @type {string} */ (harness.store.getState().run.id));
    return harness.publishedStatuses.at(-1);
  }

  test("names the wording rules only when the wording check refused a draft", async () => {
    const refusedStatus = await runDraftWithoutResult({ wordingRefusalsDuringTurn: 1 });
    assert.equal(refusedStatus?.errorCode, "no_draft");
    assert.match(String(refusedStatus?.message), /wording rules/);
  });

  test("says the draft wasn't produced when no wording check failed", async () => {
    const status = await runDraftWithoutResult({ wordingRefusalsDuringTurn: 0 });
    assert.equal(status?.errorCode, "no_draft");
    assert.equal(status?.message, "The draft wasn't produced. Try again.");
  });
});
