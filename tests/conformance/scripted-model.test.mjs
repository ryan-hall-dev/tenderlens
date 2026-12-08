// @ts-check
// The conformance page's scripted test model: step selection and an SSE stream that the
// runtime's own LLM client (vendored runtime/llm.js) reads back as the scripted reply.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LlmClient } from "../../vendor/agentic-web/skills/agentify-website/runtime/llm.js";
import {
  buildChatCompletionStream,
  chooseScriptedReply,
  identifyScriptedAgent,
  latestUserText,
  resolveOfferedToolName,
} from "../../sites/tenderlens/conformance/js/scripted-model.js";

const OFFERED_TOOLS = ["reference_helper", "conformance_peer_quote", "conformance_agents_conformance_hub", "website_lookup_reference"].map((name) => ({ function: { name } }));

/**
 * @param {string} agentName
 * @param {Array<{role: string, content?: string}>} laterMessages
 */
function chatRequestFor(agentName, laterMessages = []) {
  return { model: "conformance-scripted-model", tools: OFFERED_TOOLS, messages: [{ role: "system", content: `CONFORMANCE-AGENT:${agentName}\nInstructions.` }, { role: "user", content: "CONF-7" }, ...laterMessages] };
}

test("the agent comes from the system message marker; no marker gives null", () => {
  assert.equal(identifyScriptedAgent(chatRequestFor("hub").messages), "hub");
  assert.equal(identifyScriptedAgent([{ role: "system", content: "You are a helpful agent." }]), null);
  assert.equal(identifyScriptedAgent([]), null);
});

test("a tool is matched exactly or by its unique ending; none or several is an error", () => {
  const offeredNames = OFFERED_TOOLS.map((tool) => tool.function.name);
  assert.equal(resolveOfferedToolName("reference_helper", offeredNames), "reference_helper");
  assert.equal(resolveOfferedToolName("conformance_hub", offeredNames), "conformance_agents_conformance_hub");
  assert.throws(() => resolveOfferedToolName("halo_hygiene_quotes", offeredNames), /did not offer exactly one tool/);
  assert.throws(() => resolveOfferedToolName("quote", ["a_quote", "b_quote"]), /did not offer exactly one tool/);
});

test("the step is the number of assistant replies so far; function steps see the request", () => {
  const script = {
    hub: [{ toolCalls: [{ tool: "peer_quote", arguments: { request: "Quote." } }] }, { text: "Done." }],
    reference_helper: [(/** @type {any} */ chatRequest) => ({ toolCalls: [{ tool: "website_lookup_reference", arguments: { reference_code: latestUserText(chatRequest.messages) } }] })],
  };
  assert.deepEqual(chooseScriptedReply(script, chatRequestFor("hub")), { text: "", toolCalls: [{ name: "conformance_peer_quote", arguments: { request: "Quote." } }] });
  assert.deepEqual(chooseScriptedReply(script, chatRequestFor("hub", [{ role: "assistant" }, { role: "tool", content: "x" }])), { text: "Done.", toolCalls: [] });
  assert.deepEqual(chooseScriptedReply(script, chatRequestFor("reference_helper")).toolCalls, [{ name: "website_lookup_reference", arguments: { reference_code: "CONF-7" } }]);
});

test("an unscripted agent or step fails loudly, so the check shows FAIL", () => {
  assert.throws(() => chooseScriptedReply({}, chatRequestFor("hub")), /no script for agent "hub"/);
  assert.throws(() => chooseScriptedReply({ hub: [{ text: "only one" }] }, chatRequestFor("hub", [{ role: "assistant" }])), /has no step 2/);
  assert.throws(() => chooseScriptedReply({ hub: [] }, { messages: [{ role: "user", content: "hi" }] }), /no CONFORMANCE-AGENT marker/);
});

/**
 * Sends one chat request through the runtime's LLM client with fetch answering `streamBody`.
 * @param {string} streamBody
 */
async function readThroughRuntimeClient(streamBody) {
  const originalFetch = globalThis.fetch;
  /** @type {Array<{url: string, init: any}>} */
  const sentRequests = [];
  globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
    sentRequests.push({ url, init });
    return new Response(streamBody, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    const client = new LlmClient({ baseUrl: "http://127.0.0.1:8080/conformance/scripted-router/byok/v1", apiKey: "demo-key-not-real", trace: undefined, mock: false, publisherFunded: false });
    const reply = await client.chat({ model: "conformance-scripted-model", messages: [{ role: "user", content: "hi" }], tools: [], origin: "test", parentSpan: undefined, onContentDelta: undefined, signal: undefined });
    return { reply, sentRequests };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("the runtime LLM client reads a scripted text reply", async () => {
  const { reply, sentRequests } = await readThroughRuntimeClient(buildChatCompletionStream({ text: "Hello from the scripted model.", toolCalls: [] }, "call_1"));
  assert.equal(reply.content, "Hello from the scripted model.");
  assert.deepEqual(reply.toolCalls, []);
  assert.equal(sentRequests[0].url, "http://127.0.0.1:8080/conformance/scripted-router/byok/v1/chat/completions");
  assert.equal(sentRequests[0].init.headers.Authorization, "Bearer demo-key-not-real");
});

test("the runtime LLM client reads several parallel scripted tool calls in order", async () => {
  const toolCalls = [1, 2, 3].map((echoNumber) => ({ name: `conformance_peer_echo_${echoNumber}`, arguments: { request: `Echo ${echoNumber}.` } }));
  const { reply } = await readThroughRuntimeClient(buildChatCompletionStream({ text: "", toolCalls }, "call_7"));
  assert.equal(reply.finishReason, "tool_calls");
  assert.deepEqual(
    reply.toolCalls.map((/** @type {any} */ toolCall) => [toolCall.id, toolCall.function.name, JSON.parse(toolCall.function.arguments)]),
    toolCalls.map((toolCall, index) => [`call_7_${index}`, toolCall.name, toolCall.arguments]),
  );
});
