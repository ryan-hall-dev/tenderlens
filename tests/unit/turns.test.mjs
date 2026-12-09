// @ts-check
// Turn orchestration (sites/tenderlens/js/agent/turns.js) against a fake runtime chat.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createFakeReceiptTap, createFakeRuntimeChat, createStoreWithBidB, receiptsFixture, TENDERLENS_TRACE_ORIGIN } from "./agent-test-helpers.mjs";
import { computeFingerprint } from "../../sites/tenderlens/js/fingerprint.js";

// Imported after the helpers, which create the generated shared/ copy turns.js needs.
const {
  DRAFT_REQUEST_TURN_TEXT,
  PRICE_CHECK_TURN_TEXT,
  SCHEDULE_CHANGED_DURING_RUN_MESSAGE,
  SUPPLIER_ASKER_FAILURE_REASONS,
  UNSENT_CHAT_TEXT_MESSAGE,
  UnsentChatTextError,
  buildSupplierRequestText,
  classifyTurnFailure,
  computeAndRecordResults,
  createTurnOrchestrator,
  describeSupplierAskerFailure,
  findSupplierWhoseAskerFailed,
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

describe("a market supplier whose asker fails", () => {
  const BULKLINE_ORIGIN = "http://localhost:8081";
  const OTHER_ORIGINS = Object.keys(receiptsFixture.receiptsByOrigin).filter((origin) => origin !== BULKLINE_ORIGIN);
  /** Long enough that a run that waits for it can't pass the timing checks below. */
  const LONG_WATCHDOG_MILLISECONDS = 10_000;

  /**
   * @param {ReturnType<typeof createFakeRuntimeChat>} chat
   * @param {{ agent?: string, origin?: string, status?: string, error?: string }} [span]
   */
  function emitAskerEnd(chat, { agent = "ask_bulkline", origin = TENDERLENS_TRACE_ORIGIN, status = "error", error = "LLM HTTP 502: All upstream providers failed" } = {}) {
    chat.emit({ kind: "agent", phase: "end", id: `agent-${agent}`, agent, origin, status, error });
  }

  /**
   * A failed model call inside an asker's agent span, as runtime/llm.js ends it.
   * @param {ReturnType<typeof createFakeRuntimeChat>} chat
   * @param {{ agent?: string, httpStatus?: number, error?: string, keySource?: string }} [failure]
   */
  function emitFailedModelCall(chat, { agent = "ask_bulkline", httpStatus, error = "LLM HTTP 502: All upstream providers failed", keySource = "none: paid for by this site" } = {}) {
    chat.emit({ kind: "model_call", phase: "end", status: "error", parent: `agent-${agent}`, origin: TENDERLENS_TRACE_ORIGIN, keySource, error, ...(httpStatus === undefined ? {} : { httpStatus }) });
  }

  /** @param {any} store @param {string} origin */
  function recordFixtureReceipt(store, origin) {
    return store.recordReceipt(store.getState().run.id, origin, receiptsFixture.receiptsByOrigin[origin]);
  }

  test("is marked failed at once, and results come from the other three without waiting for the turn to end", async () => {
    /** @type {((status?: 'ok' | 'error') => void) | null} */
    let endAbandonedTurn = null;
    /** @type {any} */
    let stateRightAfterFailure = null;
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness({
      orchestratorOptions: { watchdogMilliseconds: LONG_WATCHDOG_MILLISECONDS },
      onPriceCheckTurn: ({ store: runStore, chat: runChat }) => {
        endAbandonedTurn = runChat.startRun(PRICE_CHECK_TURN_TEXT);
        emitFailedModelCall(runChat);
        emitAskerEnd(runChat);
        stateRightAfterFailure = runStore.getState();
        setTimeout(() => OTHER_ORIGINS.forEach((origin) => recordFixtureReceipt(runStore, origin)), 20);
        // The runtime keeps the turn running (bid_checker's next model call is slow).
      },
    });
    const startedAt = Date.now();
    await orchestrator.runPriceCheck();
    assert.ok(Date.now() - startedAt < 2000, "the page did not wait for the watchdog");

    assert.equal(stateRightAfterFailure.run.status, "running");
    assert.deepEqual(stateRightAfterFailure.supplierAskFailureReasons, { [BULKLINE_ORIGIN]: SUPPLIER_ASKER_FAILURE_REASONS.providerError });
    const state = store.getState();
    assert.equal(state.run.status, "done");
    assert.ok(state.results);
    const bulklineStatus = state.results.supplierStatuses.find((/** @type {any} */ status) => status.origin === BULKLINE_ORIGIN);
    assert.deepEqual(bulklineStatus, { supplierId: "bulkline", origin: BULKLINE_ORIGIN, status: "no_reply", statusReason: SUPPLIER_ASKER_FAILURE_REASONS.providerError });
    assert.equal(state.results.supplierStatuses.filter((/** @type {any} */ status) => status.status === "used").length, 3);
    await assertFingerprintMatchesCheckRecord(store);
    const doneStatus = publishedStatuses.at(-1);
    assert.equal(doneStatus?.status, "done");
    assert.match(String(doneStatus?.message), /^Results are ready: 3 of 4 market suppliers' prices used\./);
    assert.match(String(doneStatus?.message), /Bulkline Wholesale: AI provider error, no prices from this market supplier\./);
    assert.ok(doneStatus?.issues?.some((issue) => issue.code === "upstream_unavailable"), "the provider error is named");
    assert.equal(doneStatus?.recoveryAction?.kind, "retry");

    // The abandoned turn's later network calls are declined, and a late reply changes nothing.
    assert.equal(orchestrator.consentTurnContext().declineAllNetworkCalls, true);
    const resultsBefore = state.results;
    assert.equal(recordFixtureReceipt(store, BULKLINE_ORIGIN).applied, false);
    assert.equal(store.getState().results, resultsBefore);
    /** @type {(status?: 'ok' | 'error') => void} */ (/** @type {unknown} */ (endAbandonedTurn))("ok");
    assert.equal(orchestrator.consentTurnContext().declineAllNetworkCalls, false);
    assert.equal(store.getState().results, resultsBefore);
  });

  test("keeps waiting while another asked supplier has not replied, and drops the failed one from this turn", async () => {
    /** @type {string[]} */
    let originsAfterFailure = [];
    /** @type {string[]} */
    let originsBeforeFailure = [];
    let finished = false;
    /** @type {(() => void) | null} */
    let replyFromLastSupplier = null;
    const { store, orchestrator } = await createOrchestratorHarness({
      orchestratorOptions: { watchdogMilliseconds: LONG_WATCHDOG_MILLISECONDS },
      onPriceCheckTurn: ({ store: runStore, chat: runChat }) => {
        const endRun = runChat.startRun(PRICE_CHECK_TURN_TEXT);
        originsBeforeFailure = orchestrator.consentTurnContext().originsToAskThisTurn;
        emitAskerEnd(runChat);
        originsAfterFailure = orchestrator.consentTurnContext().originsToAskThisTurn;
        OTHER_ORIGINS.slice(0, 2).forEach((origin) => recordFixtureReceipt(runStore, origin));
        replyFromLastSupplier = () => {
          recordFixtureReceipt(runStore, OTHER_ORIGINS[2]);
          setTimeout(() => endRun("ok"), 2000);
        };
      },
    });
    const pendingPriceCheck = orchestrator.runPriceCheck().then(() => (finished = true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(finished, false, "still waiting for the fourth supplier");
    assert.ok(originsBeforeFailure.includes(BULKLINE_ORIGIN));
    assert.deepEqual(originsAfterFailure, OTHER_ORIGINS, "a retried asker gets no request text and no consent");
    /** @type {() => void} */ (/** @type {unknown} */ (replyFromLastSupplier))();
    const startedWaitingAt = Date.now();
    await pendingPriceCheck;
    assert.ok(Date.now() - startedWaitingAt < 1000, "results as soon as the last supplier replied");
    assert.equal(store.getState().run.status, "done");
  });

  test("an asker failing after its supplier replied changes nothing", async () => {
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness({
      orchestratorOptions: { watchdogMilliseconds: LONG_WATCHDOG_MILLISECONDS },
      onPriceCheckTurn: ({ store: runStore, chat: runChat }) => {
        const endRun = runChat.startRun(PRICE_CHECK_TURN_TEXT);
        recordAllFixtureReceipts(runStore);
        emitAskerEnd(runChat);
        setTimeout(() => endRun("ok"), 30);
      },
    });
    await orchestrator.runPriceCheck();
    const state = store.getState();
    assert.deepEqual(state.supplierAskFailureReasons, {});
    assert.ok(state.results);
    assert.equal(state.results.supplierStatuses.filter((/** @type {any} */ status) => status.status === "used").length, 4);
    assert.match(String(publishedStatuses.at(-1)?.message), /^Results are ready: 4 of 4/);
  });

  test("when every asker fails with HTTP 502, the run fails at once with the provider message", async () => {
    const { store, orchestrator, publishedStatuses } = await createOrchestratorHarness({
      orchestratorOptions: { watchdogMilliseconds: LONG_WATCHDOG_MILLISECONDS },
      onPriceCheckTurn: ({ chat: runChat }) => {
        runChat.startRun(PRICE_CHECK_TURN_TEXT);
        for (const agent of ["ask_bulkline", "ask_umzimvelo_hardware", "ask_cartwheel", "ask_halo_hygiene"]) {
          emitFailedModelCall(runChat, { agent });
          emitAskerEnd(runChat, { agent });
        }
      },
    });
    const startedAt = Date.now();
    await orchestrator.runPriceCheck();
    assert.ok(Date.now() - startedAt < 2000);
    assert.equal(store.getState().run.status, "failed");
    assert.equal(publishedStatuses.at(-1)?.errorCode, "upstream_unavailable");
  });

  /**
   * Runs a price check in which Bulkline's asker fails the given way and the other three reply.
   * @param {(chat: ReturnType<typeof createFakeRuntimeChat>) => void} failBulklineAsker
   * @param {(store: any) => void} [settleOthers] how the other three settle (default: they reply)
   */
  async function runCheckWithFailedBulklineAsker(failBulklineAsker, settleOthers = (runStore) => OTHER_ORIGINS.forEach((origin) => recordFixtureReceipt(runStore, origin))) {
    const harness = await createOrchestratorHarness({
      orchestratorOptions: { watchdogMilliseconds: LONG_WATCHDOG_MILLISECONDS },
      onPriceCheckTurn: ({ store: runStore, chat: runChat }) => {
        runChat.startRun(PRICE_CHECK_TURN_TEXT);
        failBulklineAsker(runChat);
        settleOthers(runStore);
      },
    });
    const startedAt = Date.now();
    await harness.orchestrator.runPriceCheck();
    assert.ok(Date.now() - startedAt < 2000, "the page did not wait for the watchdog");
    return harness;
  }

  test("the reason comes from the failure: the site's free limit, a provider error, or a failed AI step", async () => {
    const cases = [
      { name: "site-paid 429 (the Worker's plain-text refusal)", fail: (/** @type {any} */ chat) => {
        emitFailedModelCall(chat, { httpStatus: 429, error: "The free demo has reached its limit for now. Add your own key in AI model settings." });
        emitAskerEnd(chat, { error: "The free demo has reached its limit for now. Add your own key in AI model settings." });
      }, reason: SUPPLIER_ASKER_FAILURE_REASONS.siteFreeLimitReached },
      { name: "502 from the router", fail: (/** @type {any} */ chat) => {
        emitFailedModelCall(chat);
        emitAskerEnd(chat);
      }, reason: SUPPLIER_ASKER_FAILURE_REASONS.providerError },
      { name: "no AI key (refused before any model call)", fail: (/** @type {any} */ chat) => emitAskerEnd(chat, { error: "An AI provider key is required for localhost:8787. Open ⚙ AI model settings, paste your key, then select Save and start." }), reason: SUPPLIER_ASKER_FAILURE_REASONS.stepFailed },
    ];
    for (const { name, fail, reason } of cases) {
      const { store } = await runCheckWithFailedBulklineAsker(fail);
      const bulklineStatus = store.getState().results?.supplierStatuses.find((status) => status.origin === BULKLINE_ORIGIN);
      assert.equal(bulklineStatus?.statusReason, reason, name);
    }
  });

  test("describeSupplierAskerFailure: 5xx and an unreachable router are provider errors; 429 depends on who pays; anything else is a failed AI step", () => {
    const sitePaid = "none: paid for by this site";
    const ownKey = "local BYOK (not shown)";
    /** @type {Array<[string, Parameters<typeof describeSupplierAskerFailure>[0], string]>} */
    const cases = [
      ["502 in the runtime's error text", { agentError: "LLM HTTP 502: All upstream providers failed", failedModelCall: { error: "LLM HTTP 502: All upstream providers failed", keySource: sitePaid } }, SUPPLIER_ASKER_FAILURE_REASONS.providerError],
      ["504 as the Worker's plain-text message", { agentError: "The free demo model did not answer in time.", failedModelCall: { httpStatus: 504, error: "The free demo model did not answer in time.", keySource: sitePaid } }, SUPPLIER_ASKER_FAILURE_REASONS.providerError],
      ["router unreachable", { agentError: "Couldn’t connect to the AI router at localhost:8787. Check …", failedModelCall: { error: "Couldn’t connect to the AI router at localhost:8787. Check …", keySource: sitePaid } }, SUPPLIER_ASKER_FAILURE_REASONS.providerError],
      ["5xx from the LangChain runner (OpenAI SDK wording)", { agentError: "503 Service Unavailable", failedModelCall: { error: "503 Service Unavailable", keySource: ownKey } }, SUPPLIER_ASKER_FAILURE_REASONS.providerError],
      ["429 on the site-paid model", { agentError: "The free demo has reached its limit.", failedModelCall: { httpStatus: 429, error: "The free demo has reached its limit.", keySource: sitePaid } }, SUPPLIER_ASKER_FAILURE_REASONS.siteFreeLimitReached],
      ["429 with the visitor's own key", { agentError: "LLM HTTP 429: rate limited", failedModelCall: { error: "LLM HTTP 429: rate limited", keySource: ownKey } }, SUPPLIER_ASKER_FAILURE_REASONS.providerError],
      ["no key, refused before a model call", { agentError: "An AI provider key is required for openrouter.ai.", failedModelCall: null }, SUPPLIER_ASKER_FAILURE_REASONS.stepFailed],
      ["a streamed reply the runtime couldn't parse", { agentError: "Unexpected token } in JSON at position 12", failedModelCall: { error: "Unexpected token } in JSON at position 12", keySource: sitePaid } }, SUPPLIER_ASKER_FAILURE_REASONS.stepFailed],
      ["400 from the router", { agentError: "LLM HTTP 400: bad tool schema", failedModelCall: { error: "LLM HTTP 400: bad tool schema", keySource: sitePaid } }, SUPPLIER_ASKER_FAILURE_REASONS.stepFailed],
    ];
    for (const [name, failure, reason] of cases) assert.equal(describeSupplierAskerFailure(failure), reason, name);
  });

  test("a supplier declined on a live card during the run counts as settled for stopping early", async () => {
    const CARTWHEEL_ORIGIN = "http://localhost:8083";
    const { store } = await runCheckWithFailedBulklineAsker(
      (chat) => {
        emitFailedModelCall(chat);
        emitAskerEnd(chat);
      },
      (runStore) => {
        runStore.recordConsent({ peerOrigin: CARTWHEEL_ORIGIN, requestText: "x", choice: "decline" });
        OTHER_ORIGINS.filter((origin) => origin !== CARTWHEEL_ORIGIN).forEach((origin) => recordFixtureReceipt(runStore, origin));
      },
    );
    const statuses = store.getState().results?.supplierStatuses.map((status) => [status.origin, status.status]);
    assert.deepEqual(Object.fromEntries(statuses ?? []), {
      [BULKLINE_ORIGIN]: "no_reply",
      "http://localhost:8082": "used",
      [CARTWHEEL_ORIGIN]: "declined",
      "http://localhost:8084": "used",
    });
  });

  test("a supplier excluded during the run counts as settled for stopping early", async () => {
    const { store } = await runCheckWithFailedBulklineAsker(
      (chat) => {
        emitFailedModelCall(chat);
        emitAskerEnd(chat);
      },
      (runStore) => {
        runStore.setSupplierIncluded("halo-hygiene", false, "Related party");
        OTHER_ORIGINS.filter((origin) => origin !== "http://localhost:8084").forEach((origin) => recordFixtureReceipt(runStore, origin));
      },
    );
    assert.equal(store.getState().run.status, "done");
    assert.equal(store.getState().results?.supplierStatuses.find((status) => status.supplierId === "halo-hygiene")?.status, "excluded");
  });

  test("only TenderLens's own failed asker agents count", () => {
    const suppliers = /** @type {any} */ (receiptsFixture.suppliers.map((/** @type {any} */ supplier) => ({ ...supplier, agentName: `${supplier.id.replaceAll("-", "_")}_quotes` })));
    const context = { runOrigin: TENDERLENS_TRACE_ORIGIN, suppliers };
    const failedAsker = { kind: "agent", phase: "end", status: "error", agent: "ask_umzimvelo_hardware", origin: TENDERLENS_TRACE_ORIGIN };
    assert.equal(findSupplierWhoseAskerFailed(failedAsker, context)?.id, "umzimvelo-hardware");
    assert.equal(findSupplierWhoseAskerFailed({ ...failedAsker, origin: "localhost:8081" }, context), null, "a market supplier's network can't mark a supplier failed");
    assert.equal(findSupplierWhoseAskerFailed({ ...failedAsker, status: "ok" }, context), null);
    assert.equal(findSupplierWhoseAskerFailed({ ...failedAsker, phase: "start" }, context), null);
    assert.equal(findSupplierWhoseAskerFailed({ ...failedAsker, agent: "bid_checker" }, context), null);
    assert.equal(findSupplierWhoseAskerFailed(failedAsker, { ...context, runOrigin: null }), null);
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
