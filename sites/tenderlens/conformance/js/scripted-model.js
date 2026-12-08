// @ts-check
/**
 * Scripted test model for conformance.html. It stands in for the AI model only: the real
 * runtime LLM client (runtime/llm.js) still builds and sends each chat-completions request,
 * and network-recorder.js answers requests to the scripted router path with the
 * Server-Sent Events stream this module builds. No real model, key or cost is involved.
 *
 * A script maps agent names to their steps. The agent is found from the
 * `CONFORMANCE-AGENT:<name>` marker on the first line of its instructions (the system
 * message), and the step is the number of assistant replies already in the conversation,
 * so parallel peer calls never mix up their scripts. Pure functions, no DOM: unit-tested in
 * tests/conformance/scripted-model.test.mjs.
 */

export const AGENT_MARKER_PREFIX = "CONFORMANCE-AGENT:";
export const SCRIPTED_MODEL_RESPONSE_NAME = "conformance-scripted-model";

/**
 * @typedef {{role: string, content?: string | null, name?: string, tool_call_id?: string, tool_calls?: unknown[]}} ChatMessage
 * @typedef {{model?: string, messages: ChatMessage[], tools?: Array<{function: {name: string}}>}} ChatRequest
 * @typedef {{tool: string, arguments: Record<string, unknown>}} ScriptedToolCall
 *   `tool` is the exact tool name or its unique ending, such as "conformance_peer_quote".
 * @typedef {{text: string} | {toolCalls: ScriptedToolCall[]}} ScriptedReply
 * @typedef {ScriptedReply | ((chatRequest: ChatRequest) => ScriptedReply)} ScriptedStep
 * @typedef {Record<string, ScriptedStep[]>} ModelScript
 * @typedef {{text: string, toolCalls: Array<{name: string, arguments: Record<string, unknown>}>}} ResolvedReply
 */

/**
 * @param {ChatMessage[]} messages
 * @returns {string | null} the agent name from the system message's marker
 */
export function identifyScriptedAgent(messages) {
  const systemMessage = messages.find((message) => message.role === "system");
  const firstLine = String(systemMessage?.content ?? "").split("\n", 1)[0].trim();
  return firstLine.startsWith(AGENT_MARKER_PREFIX) ? firstLine.slice(AGENT_MARKER_PREFIX.length).trim() : null;
}

/**
 * @param {ChatMessage[]} messages
 * @returns {string} the latest user message text ("" when there is none)
 */
export function latestUserText(messages) {
  const userMessage = [...messages].reverse().find((message) => message.role === "user");
  return typeof userMessage?.content === "string" ? userMessage.content : "";
}

/**
 * The offered tool a script means: the exact name, else the one name that ends with it.
 * @param {string} requestedToolName
 * @param {string[]} offeredToolNames
 * @returns {string}
 */
export function resolveOfferedToolName(requestedToolName, offeredToolNames) {
  if (offeredToolNames.includes(requestedToolName)) return requestedToolName;
  const endingMatches = offeredToolNames.filter((offeredName) => offeredName.endsWith(`_${requestedToolName}`));
  if (endingMatches.length !== 1) {
    throw new Error(`Scripted model: the runtime did not offer exactly one tool matching "${requestedToolName}" (offered: ${offeredToolNames.join(", ") || "none"}).`);
  }
  return endingMatches[0];
}

/**
 * Picks this request's scripted reply. Fails loudly when the script doesn't cover it, so a
 * runtime that behaves differently than expected shows up as a failed check.
 * @param {ModelScript} script
 * @param {ChatRequest} chatRequest
 * @returns {ResolvedReply}
 */
export function chooseScriptedReply(script, chatRequest) {
  const agentName = identifyScriptedAgent(chatRequest.messages);
  if (agentName === null) throw new Error("Scripted model: the system message has no CONFORMANCE-AGENT marker.");
  const agentSteps = script[agentName];
  if (!agentSteps) throw new Error(`Scripted model: this check has no script for agent "${agentName}".`);
  const stepIndex = chatRequest.messages.filter((message) => message.role === "assistant").length;
  const step = agentSteps[stepIndex];
  if (step === undefined) throw new Error(`Scripted model: agent "${agentName}" has no step ${stepIndex + 1} (script has ${agentSteps.length}).`);
  const reply = typeof step === "function" ? step(chatRequest) : step;
  if ("text" in reply) return { text: reply.text, toolCalls: [] };
  const offeredToolNames = (chatRequest.tools ?? []).map((tool) => tool.function.name);
  return {
    text: "",
    toolCalls: reply.toolCalls.map((toolCall) => ({ name: resolveOfferedToolName(toolCall.tool, offeredToolNames), arguments: toolCall.arguments })),
  };
}

/**
 * An OpenAI-compatible chat-completions SSE body for one reply, in the shape
 * runtime/llm.js `_readSse` reads: content deltas or indexed tool-call deltas, a
 * finish_reason, then `[DONE]`.
 * @param {ResolvedReply} reply
 * @param {string} callIdPrefix makes tool-call ids unique across requests
 * @returns {string}
 */
export function buildChatCompletionStream(reply, callIdPrefix) {
  /** @param {object} delta @param {string | null} finishReason */
  const chunk = (delta, finishReason) =>
    `data: ${JSON.stringify({ model: SCRIPTED_MODEL_RESPONSE_NAME, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
  let body = "";
  if (reply.toolCalls.length === 0) {
    body += chunk({ role: "assistant", content: reply.text }, null);
    body += chunk({}, "stop");
  } else {
    reply.toolCalls.forEach((toolCall, toolCallIndex) => {
      body += chunk({
        tool_calls: [{
          index: toolCallIndex,
          id: `${callIdPrefix}_${toolCallIndex}`,
          type: "function",
          function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) },
        }],
      }, null);
    });
    body += chunk({}, "tool_calls");
  }
  return `${body}data: [DONE]\n\n`;
}
