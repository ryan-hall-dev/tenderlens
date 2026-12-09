// @ts-check
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createStoreWithBidB, FIXTURE_SUPPLIERS } from "./agent-test-helpers.mjs";
import { argsToText } from "../../vendor/agentic-web/skills/agentify-website/runtime/runner.js";
import {
  installSupplierRequestPlaceholder,
  substituteSupplierRequestPlaceholder,
  SUPPLIER_REQUEST_PLACEHOLDER,
} from "../../sites/tenderlens/js/agent/request-placeholder.js";

// Imported after the helpers, which create the generated shared/ copy turns.js needs.
const { buildSupplierRequestText } = await import("../../sites/tenderlens/js/agent/turns.js");
const { installConsentGate } = await import("../../sites/tenderlens/js/agent/consent.js");

const REQUEST_TEXT = "TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|120|Bucket, plastic, 10 L, with handle";
const [BULKLINE, UMZIMVELO, CARTWHEEL, HALO] = FIXTURE_SUPPLIERS;

/**
 * @param {string} name
 * @param {unknown} args an object (serialised as the model would) or a raw arguments string
 * @param {string} [id]
 */
function toolCall(name, args, id = `call_${name}`) {
  return { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } };
}

/** @param {{ function: { arguments: string } }} call */
const requestOf = (call) => JSON.parse(call.function.arguments).request;

describe("substituteSupplierRequestPlaceholder", () => {
  const marketSupplierToolNames = [BULKLINE.agentName, HALO.agentName];

  test("replaces the exact placeholder on a listed market supplier tool, keeping other arguments and the call id", () => {
    const [substituted] = substituteSupplierRequestPlaceholder({
      toolCalls: [toolCall(BULKLINE.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER, note: "kept" }, "call_7")],
      marketSupplierToolNames,
      requestText: REQUEST_TEXT,
    });
    assert.equal(substituted.id, "call_7");
    assert.equal(substituted.function.name, BULKLINE.agentName);
    assert.deepEqual(JSON.parse(substituted.function.arguments), { request: REQUEST_TEXT, note: "kept" });
    assert.equal(argsToText(JSON.parse(substituted.function.arguments)), REQUEST_TEXT, "the runtime's consent text is the request text");
  });

  test("the request text survives the JSON round trip byte for byte (new lines, pipes, quotes, non-ASCII)", () => {
    const awkwardRequestText = `${REQUEST_TEXT}\n2|5|Café "mop" head, 400 g \\ cotton\n3|1|Bleach 5 L`;
    const [substituted] = substituteSupplierRequestPlaceholder({
      toolCalls: [toolCall(HALO.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER })],
      marketSupplierToolNames,
      requestText: awkwardRequestText,
    });
    assert.equal(requestOf(substituted), awkwardRequestText);
  });

  test("passes through anything that is not exactly the placeholder: typed text, padded or partial tokens, other arguments", () => {
    const passThroughCalls = [
      toolCall(BULKLINE.agentName, { request: REQUEST_TEXT }),
      toolCall(BULKLINE.agentName, { request: ` ${SUPPLIER_REQUEST_PLACEHOLDER}` }),
      toolCall(BULKLINE.agentName, { request: `${SUPPLIER_REQUEST_PLACEHOLDER}\n` }),
      toolCall(BULKLINE.agentName, { request: `Please quote: ${SUPPLIER_REQUEST_PLACEHOLDER}` }),
      toolCall(BULKLINE.agentName, { input: SUPPLIER_REQUEST_PLACEHOLDER }),
      toolCall(BULKLINE.agentName, { request: [SUPPLIER_REQUEST_PLACEHOLDER] }),
      toolCall(BULKLINE.agentName, SUPPLIER_REQUEST_PLACEHOLDER),
      toolCall(BULKLINE.agentName, JSON.stringify([SUPPLIER_REQUEST_PLACEHOLDER])),
      toolCall(BULKLINE.agentName, "{not json"),
      toolCall(BULKLINE.agentName, ""),
    ];
    const result = substituteSupplierRequestPlaceholder({ toolCalls: passThroughCalls, marketSupplierToolNames, requestText: REQUEST_TEXT });
    result.forEach((call, index) => assert.equal(call, passThroughCalls[index], `call ${index} is returned unchanged`));
  });

  test("passes through other tools: a market supplier not to be asked, website tools, the askers and unknown tools", () => {
    const placeholderArguments = { request: SUPPLIER_REQUEST_PLACEHOLDER };
    const otherCalls = [
      toolCall(CARTWHEEL.agentName, placeholderArguments),
      toolCall("website_get_supplier_request", placeholderArguments),
      toolCall("ask_bulkline", placeholderArguments),
      toolCall("evil_quotes", placeholderArguments),
    ];
    const result = substituteSupplierRequestPlaceholder({ toolCalls: otherCalls, marketSupplierToolNames, requestText: REQUEST_TEXT });
    result.forEach((call, index) => assert.equal(call, otherCalls[index]));
  });

  test("handles several tool calls in one response independently, in order", () => {
    const result = substituteSupplierRequestPlaceholder({
      toolCalls: [
        toolCall(BULKLINE.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER }, "call_1"),
        toolCall(CARTWHEEL.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER }, "call_2"),
        toolCall(HALO.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER }, "call_3"),
        toolCall(HALO.agentName, { request: "typed by the model" }, "call_4"),
      ],
      marketSupplierToolNames,
      requestText: REQUEST_TEXT,
    });
    assert.deepEqual(result.map((call) => call.id), ["call_1", "call_2", "call_3", "call_4"]);
    assert.deepEqual(result.map(requestOf), [REQUEST_TEXT, SUPPLIER_REQUEST_PLACEHOLDER, REQUEST_TEXT, "typed by the model"]);
  });

  test("refuses an empty request text", () => {
    assert.throws(() => substituteSupplierRequestPlaceholder({ toolCalls: [], marketSupplierToolNames, requestText: "" }), /must not be empty/);
  });
});

describe("installSupplierRequestPlaceholder", () => {
  /**
   * @param {object} [options]
   * @param {string} [options.runStatus]
   * @param {string | null} [options.runId]
   * @param {string | null} [options.requestText]
   * @param {Array<typeof BULKLINE>} [options.suppliersToAsk]
   * @param {any} [options.modelResponse]
   */
  function setUp({ runStatus = "running", runId = "run-1", requestText = REQUEST_TEXT, suppliersToAsk = [BULKLINE, UMZIMVELO], modelResponse } = {}) {
    const response = modelResponse ?? { content: "", toolCalls: [toolCall(BULKLINE.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER })], finishReason: "tool_calls", usage: { total_tokens: 9 } };
    /** @type {unknown[][]} */
    const chatCalls = [];
    const llmClient = {
      baseUrl: "https://router.example",
      /** @param {unknown[]} chatArguments */
      async chat(...chatArguments) {
        assert.equal(this, llmClient, "the original chat keeps its LlmClient as this");
        chatCalls.push(chatArguments);
        return response;
      },
    };
    /** @type {string[]} */
    const requestTextLookups = [];
    installSupplierRequestPlaceholder({
      llmClient,
      store: { getState: () => /** @type {any} */ ({ run: { id: runId, status: runStatus } }) },
      suppliersToAskThisTurn: () => suppliersToAsk,
      requestTextForRun: (lookedUpRunId) => {
        requestTextLookups.push(lookedUpRunId);
        return requestText;
      },
    });
    return { llmClient, chatCalls, requestTextLookups, response };
  }

  test("during a running check, replaces the placeholder with the run's request text and keeps the rest of the response", async () => {
    const { llmClient, chatCalls, requestTextLookups } = setUp();
    const chatRequest = { model: "m", messages: [], tools: [], origin: "localhost:8080" };
    const response = await llmClient.chat(chatRequest);
    assert.deepEqual(chatCalls, [[chatRequest]], "the model call itself is unchanged");
    assert.deepEqual(requestTextLookups, ["run-1"]);
    assert.equal(requestOf(response.toolCalls[0]), REQUEST_TEXT);
    assert.equal(response.finishReason, "tool_calls");
    assert.deepEqual(response.usage, { total_tokens: 9 });
  });

  test("leaves the placeholder in place when no check is running or the run has no request text (fails closed)", async () => {
    for (const options of [{ runStatus: "done" }, { runStatus: "awaiting_consent" }, { runStatus: "idle", runId: null }, { requestText: null }]) {
      const { llmClient, response: originalResponse } = setUp(options);
      const response = await llmClient.chat({});
      assert.equal(response, originalResponse, JSON.stringify(options));
      assert.equal(requestOf(response.toolCalls[0]), SUPPLIER_REQUEST_PLACEHOLDER);
    }
  });

  test("leaves the placeholder in place for a market supplier not to be asked in this turn", async () => {
    const { llmClient } = setUp({ suppliersToAsk: [UMZIMVELO] });
    const response = await llmClient.chat({});
    assert.equal(requestOf(response.toolCalls[0]), SUPPLIER_REQUEST_PLACEHOLDER);
  });

  test("returns text replies untouched without reading the run", async () => {
    const textReply = { content: "Skipped: not asked in this check.", toolCalls: [] };
    const { llmClient, requestTextLookups } = setUp({ modelResponse: textReply });
    assert.equal(await llmClient.chat({}), textReply);
    assert.deepEqual(requestTextLookups, []);
  });

  test("passes a failed model call's error through", async () => {
    const llmClient = { chat: async (/** @type {unknown} */ _chatRequest) => { throw new Error("upstream 502"); } };
    installSupplierRequestPlaceholder({ llmClient, store: { getState: () => /** @type {any} */ ({ run: { id: "run-1", status: "running" } }) }, suppliersToAskThisTurn: () => [BULKLINE], requestTextForRun: () => REQUEST_TEXT });
    await assert.rejects(() => llmClient.chat({}), /upstream 502/);
  });

  test("needs the top network's LlmClient", () => {
    const page = { store: { getState: () => /** @type {any} */ ({}) }, suppliersToAskThisTurn: () => [], requestTextForRun: () => null };
    assert.throws(() => installSupplierRequestPlaceholder({ llmClient: /** @type {any} */ (undefined), ...page }), /engine\.top\.llm/);
  });

  test("a live permission card shows exactly the substituted text the runtime will send, never the placeholder", async () => {
    const store = await createStoreWithBidB();
    const requestText = buildSupplierRequestText(store.getState());
    const runId = store.startRun();
    store.markRunRunning(runId);
    const llmClient = { chat: async (/** @type {unknown} */ _chatRequest) => ({ content: "", toolCalls: [toolCall(BULKLINE.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER })] }) };
    installSupplierRequestPlaceholder({ llmClient, store, suppliersToAskThisTurn: () => [BULKLINE], requestTextForRun: (id) => (id === runId ? requestText : null) });
    /** @type {string[]} */
    const cardTexts = [];
    const engine = { onConsent: async (/** @type {unknown} */ _consentInfo) => "allow" };
    installConsentGate({
      engine,
      store,
      askForConsent: async ({ requestText: cardText }) => {
        cardTexts.push(cardText);
        return "allow";
      },
      turnContext: () => ({ originsToAskThisTurn: [BULKLINE.origin], declineAllNetworkCalls: false }),
    });
    // What runtime/runner.js does with the response: parse the arguments, then ask consent
    // with argsToText(args) and send that same text as the peer's user message.
    const response = await llmClient.chat({});
    const textTheRuntimeSends = argsToText(JSON.parse(response.toolCalls[0].function.arguments));
    const decision = await engine.onConsent({ kind: "network", peerOrigin: new URL(BULKLINE.origin).host, requestText: textTheRuntimeSends });
    assert.equal(decision, "allow");
    assert.deepEqual(cardTexts, [requestText]);
    assert.equal(textTheRuntimeSends, requestText);
    assert.ok(!textTheRuntimeSends.includes(SUPPLIER_REQUEST_PLACEHOLDER));
  });

  test("an approved card matches the substituted text without a second card", async () => {
    const store = await createStoreWithBidB();
    const requestText = buildSupplierRequestText(store.getState());
    const runId = store.startRun();
    store.recordConsent({ peerOrigin: BULKLINE.origin, requestText, choice: "allow" });
    store.markRunRunning(runId);
    const llmClient = { chat: async (/** @type {unknown} */ _chatRequest) => ({ content: "", toolCalls: [toolCall(BULKLINE.agentName, { request: SUPPLIER_REQUEST_PLACEHOLDER })] }) };
    installSupplierRequestPlaceholder({ llmClient, store, suppliersToAskThisTurn: () => [BULKLINE], requestTextForRun: () => requestText });
    const engine = { onConsent: async (/** @type {unknown} */ _consentInfo) => "allow" };
    installConsentGate({
      engine,
      store,
      askForConsent: async () => assert.fail("no live card is needed for the approved text"),
      turnContext: () => ({ originsToAskThisTurn: [BULKLINE.origin], declineAllNetworkCalls: false }),
    });
    const response = await llmClient.chat({});
    const decision = await engine.onConsent({ kind: "network", peerOrigin: new URL(BULKLINE.origin).host, requestText: argsToText(JSON.parse(response.toolCalls[0].function.arguments)) });
    assert.equal(decision, "allow");
  });
});

test("the supplier askers' instructions in tender_lens.hocon use the placeholder the page replaces", () => {
  const hoconText = readFileSync(new URL("../../sites/tenderlens/tender_lens.hocon", import.meta.url), "utf8");
  assert.ok(hoconText.includes(`request set to exactly ${SUPPLIER_REQUEST_PLACEHOLDER} and nothing else`));
});
