// @ts-check
// Role-based scripted OpenAI-compatible router for the spike (no model calls).
//
// Usage: node spikes/critical-path/scripted-router.mjs [--port 8790]
//
// Role detection is from the tools a request offers (the runtime's website_* tool names):
//   - website_quote_items offered        -> market supplier agent
//   - website_get_supplier_request offered -> TenderLens bid_checker (caller)
// Caller price check: get_supplier_request -> every "Hand off to the ..." tool in ONE reply
// (parallel) with request = request_text verbatim -> final sentence.
// Caller export ("Export ..." message): website_export_files once -> final sentence.
// Supplier: website_quote_items({request_text: <its user message>}) -> one sentence.
//
// Usage numbers are ESTIMATES (request body chars / 4, reply chars / 4), labelled as such.
// Control endpoints for tests: POST /spike-control {"delayMilliseconds": n},
// GET /spike-records, POST /spike-reset. Records keep flags and names only, never headers.

import http from "node:http";

const DEFAULT_PORT = 8790;
const SERVED_MODELS = ["alibaba/qwen3.8-flash"];
const HANDOFF_DESCRIPTION_PREFIX = "Hand off to the ";
const SUPPLIER_TOOL_NAME = "website_quote_items";
const SUPPLIER_REQUEST_TOOL_NAME = "website_get_supplier_request";
const EXPORT_TOOL_NAME = "website_export_files";
const EXPORT_FILE_NAMES = ["tenderlens-report.txt", "clarification-request.txt", "check-record.json"];
const CHARACTERS_PER_ESTIMATED_TOKEN = 4;

const routerState = { delayMilliseconds: 0, records: [], toolCallSequence: 0 };

/** @param {any[]} messages */
function lastUserText(messages) {
  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user");
  return typeof lastUserMessage?.content === "string" ? lastUserMessage.content : "";
}

/** @param {string} toolResultContent a runtime website_* receipt serialised as JSON */
function receiptResult(toolResultContent) {
  try {
    return JSON.parse(toolResultContent)?.result ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {{messages: any[], tools: any[]}} chatRequest
 * @returns {{role: string, reply: {text?: string, toolCalls?: Array<{name: string, args: object}>}}}
 */
function decideReply({ messages, tools }) {
  const toolNames = tools.map((tool) => String(tool?.function?.name));
  const toolResults = messages.filter((message) => message.role === "tool").map((message) => String(message.content));
  const userText = lastUserText(messages);

  if (toolNames.includes(SUPPLIER_TOOL_NAME)) {
    if (toolResults.length === 0) {
      return { role: "supplier", reply: { toolCalls: [{ name: SUPPLIER_TOOL_NAME, args: { request_text: userText } }] } };
    }
    return { role: "supplier", reply: { text: "The quote is ready." } };
  }

  if (toolNames.includes(SUPPLIER_REQUEST_TOOL_NAME)) {
    if (/^export/i.test(userText)) {
      if (toolResults.length === 0) {
        return { role: "caller-export", reply: { toolCalls: [{ name: EXPORT_TOOL_NAME, args: { file_names: EXPORT_FILE_NAMES } }] } };
      }
      return { role: "caller-export", reply: { text: `CALLER_FINAL: export finished: ${toolResults.at(-1)?.slice(0, 200)}` } };
    }
    if (toolResults.length === 0) {
      return { role: "caller", reply: { toolCalls: [{ name: SUPPLIER_REQUEST_TOOL_NAME, args: {} }] } };
    }
    if (toolResults.length === 1) {
      const requestText = receiptResult(toolResults[0])?.request_text;
      if (typeof requestText !== "string") {
        return { role: "caller", reply: { text: "CALLER_FINAL: could not read the supplier request." } };
      }
      const handoffToolNames = tools
        .filter((tool) => String(tool?.function?.description).startsWith(HANDOFF_DESCRIPTION_PREFIX))
        .map((tool) => tool.function.name);
      return { role: "caller", reply: { toolCalls: handoffToolNames.map((name) => ({ name, args: { request: requestText } })) } };
    }
    return { role: "caller", reply: { text: `CALLER_FINAL: market supplier replies are in (${toolResults.length - 1} tool results).` } };
  }

  return { role: "unknown", reply: { text: "UNKNOWN_ROLE: no recognised tools were offered." } };
}

/**
 * @param {string} model
 * @param {{text?: string, toolCalls?: Array<{name: string, args: object}>}} reply
 * @param {number} estimatedPromptTokens
 */
function serialiseStream(model, reply, estimatedPromptTokens) {
  const delta = reply.toolCalls
    ? {
      role: "assistant",
      tool_calls: reply.toolCalls.map((toolCall, index) => {
        routerState.toolCallSequence += 1;
        return { index, id: `call_spike_${routerState.toolCallSequence}`, type: "function", function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args) } };
      }),
    }
    : { role: "assistant", content: reply.text };
  const replyCharacters = JSON.stringify(delta).length;
  const contentChunk = { id: "chatcmpl-spike", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: reply.toolCalls ? "tool_calls" : "stop" }] };
  const usageChunk = {
    id: "chatcmpl-spike",
    object: "chat.completion.chunk",
    model,
    choices: [],
    usage: { prompt_tokens: estimatedPromptTokens, completion_tokens: Math.ceil(replyCharacters / CHARACTERS_PER_ESTIMATED_TOKEN), total_tokens: estimatedPromptTokens + Math.ceil(replyCharacters / CHARACTERS_PER_ESTIMATED_TOKEN), estimated: true },
  };
  return `data: ${JSON.stringify(contentChunk)}\n\ndata: ${JSON.stringify(usageChunk)}\n\ndata: [DONE]\n\n`;
}

/** @param {http.IncomingMessage} request */
async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * @param {http.ServerResponse} response
 * @param {number} status
 * @param {string} contentType
 * @param {string} body
 */
function send(response, status, contentType, body) {
  response.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Cache-Control": "no-store",
    "Content-Type": contentType,
  });
  response.end(body);
}

/** @param {http.IncomingMessage} request @param {string} body */
function answerChat(request, body) {
  const chatRequest = JSON.parse(body);
  const messages = Array.isArray(chatRequest.messages) ? chatRequest.messages : [];
  const tools = Array.isArray(chatRequest.tools) ? chatRequest.tools : [];
  const { role, reply } = decideReply({ messages, tools });
  const estimatedPromptTokens = Math.ceil(body.length / CHARACTERS_PER_ESTIMATED_TOKEN);
  routerState.records.push({
    receivedAt: Date.now(),
    role,
    model: chatRequest.model,
    authorizationHeaderPresent: typeof request.headers.authorization === "string",
    requestBodyCharacters: body.length,
    toolNames: tools.map((tool) => String(tool?.function?.name)),
    replyToolCalls: (reply.toolCalls ?? []).map((toolCall) => toolCall.name),
    replyToolArguments: (reply.toolCalls ?? []).map((toolCall) => toolCall.args),
  });
  return serialiseStream(chatRequest.model, reply, estimatedPromptTokens);
}

const server = http.createServer(async (request, response) => {
  try {
    const body = await readBody(request);
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (request.method === "OPTIONS") return send(response, 204, "text/plain", "");
    if (request.method === "GET" && pathname === "/v1/models") {
      return send(response, 200, "application/json", JSON.stringify({ object: "list", data: SERVED_MODELS.map((id) => ({ id, object: "model" })) }));
    }
    if (request.method === "POST" && pathname === "/v1/chat/completions") {
      const stream = answerChat(request, body);
      await new Promise((resolve) => setTimeout(resolve, routerState.delayMilliseconds));
      return send(response, 200, "text/event-stream", stream);
    }
    if (request.method === "POST" && pathname === "/spike-control") {
      const { delayMilliseconds } = JSON.parse(body || "{}");
      if (!Number.isInteger(delayMilliseconds) || delayMilliseconds < 0) throw new Error("delayMilliseconds must be a non-negative integer.");
      routerState.delayMilliseconds = delayMilliseconds;
      return send(response, 200, "application/json", JSON.stringify({ delayMilliseconds }));
    }
    if (request.method === "GET" && pathname === "/spike-records") return send(response, 200, "application/json", JSON.stringify(routerState.records));
    if (request.method === "POST" && pathname === "/spike-reset") {
      routerState.records = [];
      return send(response, 200, "application/json", "{}");
    }
    return send(response, 404, "text/plain", "Not found");
  } catch (error) {
    console.error("[scripted-router] request failed:", error instanceof Error ? error.message : error);
    return send(response, 500, "text/plain", String(error instanceof Error ? error.message : error));
  }
});

const portArgumentIndex = process.argv.indexOf("--port");
const port = portArgumentIndex > 0 ? Number(process.argv[portArgumentIndex + 1]) : DEFAULT_PORT;
server.listen(port, "127.0.0.1", () => console.log(`[scripted-router] listening on http://localhost:${port}/v1`));
