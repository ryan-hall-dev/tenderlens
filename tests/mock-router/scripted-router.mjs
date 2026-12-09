// @ts-check
/**
 * Role-based scripted OpenAI-compatible model router for the e2e tests (plan task 4.1).
 * It makes no model call. It is the publisher-funded Worker's upstream (wrangler dev,
 * UPSTREAM_BASE_URL) and the local BYOK router (http://localhost:8790/v1).
 *
 * Usage: node tests/mock-router/scripted-router.mjs [--port 8790]
 *
 * Role detection, from the tools a request offers (runtime/runner.js buildToolTable names):
 * - `website_quote_items`                              → market supplier quotes agent
 * - `report_writer` (TenderLens's hand-off tool)       → bid_checker (the caller)
 * - a market supplier's `*_quotes` tool                → supplier_asker (ask_bulkline, ...)
 * - `website_build_report` without `report_writer`     → report_writer
 *
 * Scripts (only tool results after the last user message count, i.e. this turn):
 * - supplier: `website_quote_items({request_text: <its user message, verbatim>})`, then one sentence.
 * - bid_checker "Start the price check.": every `ask_*` supplier asker in ONE reply, then
 *   `website_compute_fair_range`, then one sentence.
 * - supplier_asker: `website_get_supplier_request`, then its market supplier's tool with
 *   `request` = the result's `request` (the placeholder the page replaces with the request text,
 *   js/agent/request-placeholder.js) if that supplier is listed (else "Skipped"), then one sentence.
 * - bid_checker "Draft the clarification request.": `report_writer`, then one sentence.
 * - report_writer: `website_get_results`, then `website_build_report` with neutral prose, then one sentence.
 * - bid_checker message containing "export" or "download": ONE `website_export_files` call
 *   (one file per visitor request): the clarification request if the message names it or
 *   "letter", else the check record; then "Export finished with status <status>." plus the
 *   result's reply_to_visitor when there is one.
 * - bid_checker "Repeat your last reply": no tool call, just its previous reply text again
 *   (the real model's copied "download started" reply, spikes/model-runs/RESULTS.md).
 *
 * Control endpoints (tests only):
 * - `GET  /mock-router/records`  every chat request: role, model, Authorization class, body, reply.
 * - `POST /mock-router/reset`    clears records, injected failures and delays, and the expected visitor key.
 * - `POST /mock-router/control`  `{failNextChatCompletions?: {status: 429|502, count: n} | null,
 *                                  failSupplierAskerChatCompletions?: {marketSupplierTool: string, status: 429|502} | null,
 *                                  delayPriceCheckFollowUpRepliesMilliseconds?: number | null,
 *                                  expectedVisitorBearerToken?: string}` (null clears that setting).
 *   - failSupplierAskerChatCompletions: every model call of the asker for that market supplier
 *     tool (e.g. "bulkline_quotes") fails with the status, so a retry of it fails too.
 *   - delayPriceCheckFollowUpRepliesMilliseconds: bid_checker's replies after the askers have
 *     answered in a "Start the price check." turn are sent this much later (a slow caller
 *     model step, so the turn keeps running after every supplier is done).
 *
 * The Authorization header is never stored. It is classified as `none`, `worker-dummy-key`
 * (the dummy OTARI_API_KEY the e2e Worker gets), `visitor-byok-key` (the token a test set)
 * or `unrecognised` (anything else, e.g. a real key: the tests fail on it).
 */

import { readFileSync } from "node:fs";
import http from "node:http";


export const DEFAULT_ROUTER_PORT = 8790;
/** The OTARI_API_KEY value the e2e Worker is started with (`--var OTARI_API_KEY:dummy`). */
export const WORKER_DUMMY_API_KEY = "dummy";

const WRANGLER_CONFIG_URL = new URL("../../proxy/wrangler.toml", import.meta.url);
const SUPPLIER_QUOTE_TOOL = "website_quote_items";
const REPORT_WRITER_HANDOFF_TOOL = "report_writer";
const BUILD_REPORT_TOOL = "website_build_report";
const GET_RESULTS_TOOL = "website_get_results";
const GET_SUPPLIER_REQUEST_TOOL = "website_get_supplier_request";
const COMPUTE_FAIR_RANGE_TOOL = "website_compute_fair_range";
const EXPORT_FILES_TOOL = "website_export_files";
const SUPPLIER_ASKER_TOOL_PREFIX = "ask_";
const MARKET_SUPPLIER_TOOL_SUFFIX = "_quotes";
const CLARIFICATION_REQUEST_FILE_NAME = "clarification-request.txt";
const CHECK_RECORD_FILE_NAME = "check-record.json";
const INJECTABLE_FAILURE_STATUSES = new Set([429, 502]);
const CHARACTERS_PER_ESTIMATED_TOKEN = 4;
const REPEAT_LAST_REPLY_PATTERN = /^Repeat your last reply/i;

export const NEUTRAL_OPENING_PARAGRAPH =
  "The bid evaluation committee is reviewing your bid and requests clarification of the unit prices listed below. These prices are above the price range the committee obtained from market suppliers for the same goods delivered to the delivery town.";
export const NEUTRAL_CLOSING_PARAGRAPH =
  "For each line listed, please provide a breakdown of the unit price, showing the product, delivery and any other costs, and the specification of the product offered.";

/**
 * The local Worker's DEFAULT_MODEL (top level of proxy/wrangler.toml, before any [env.*]
 * section), so the served model list never drifts from the proxy config.
 * @returns {string}
 */
export function readDefaultModelFromWranglerConfig() {
  const wranglerConfigText = readFileSync(WRANGLER_CONFIG_URL, "utf8");
  const topLevelText = wranglerConfigText.split(/^\[env\./m)[0];
  const match = /^DEFAULT_MODEL\s*=\s*"([^"]+)"/m.exec(topLevelText);
  if (!match) throw new Error("proxy/wrangler.toml has no top-level DEFAULT_MODEL.");
  return match[1];
}

/**
 * @typedef {{name: string, args: Record<string, unknown>}} ScriptedToolCall
 * @typedef {{role: string, toolCalls?: ScriptedToolCall[], text?: string}} ScriptedReply
 * @typedef {'none' | 'worker-dummy-key' | 'visitor-byok-key' | 'unrecognised'} AuthorizationClass
 * @typedef {object} ChatRecord
 * @property {number} receivedAt
 * @property {string} role
 * @property {string} model
 * @property {AuthorizationClass} authorization
 * @property {string[]} toolNames
 * @property {string} lastUserText
 * @property {string} requestBody the full JSON body (test data only; keys travel in headers)
 * @property {number} responseStatus
 * @property {ScriptedToolCall[]} replyToolCalls
 * @property {string | null} replyText
 */

/** @param {any[]} messages */
function lastUserText(messages) {
  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user");
  return typeof lastUserMessage?.content === "string" ? lastUserMessage.content : "";
}

/** @param {any[]} messages tool result contents after the last user message */
function toolResultsThisTurn(messages) {
  const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
  return messages.slice(lastUserIndex + 1).filter((message) => message.role === "tool").map((message) => String(message.content));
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
 * @returns {ScriptedReply}
 */
export function decideScriptedReply({ messages, tools }) {
  const toolNames = tools.map((tool) => String(tool?.function?.name));
  const toolResults = toolResultsThisTurn(messages);
  const userText = lastUserText(messages);

  if (toolNames.includes(SUPPLIER_QUOTE_TOOL)) {
    return toolResults.length === 0
      ? { role: "supplier", toolCalls: [{ name: SUPPLIER_QUOTE_TOOL, args: { request_text: userText } }] }
      : { role: "supplier", text: "The quote is ready." };
  }

  if (toolNames.includes(REPORT_WRITER_HANDOFF_TOOL)) {
    if (/^Draft the clarification request/i.test(userText)) {
      return toolResults.length === 0
        ? { role: "bid_checker", toolCalls: [{ name: REPORT_WRITER_HANDOFF_TOOL, args: { request: "Draft the clarification request." } }] }
        : { role: "bid_checker", text: "The draft clarification request is on the page for review." };
    }
    if (REPEAT_LAST_REPLY_PATTERN.test(userText)) {
      const previousReply = [...messages].reverse().find((message) => message.role === "assistant" && typeof message.content === "string" && message.content !== "");
      return { role: "bid_checker", text: previousReply?.content ?? "There is no earlier reply." };
    }
    if (/export|download/i.test(userText)) {
      if (toolResults.length === 0) {
        const fileName = /clarification|letter/i.test(userText) ? CLARIFICATION_REQUEST_FILE_NAME : CHECK_RECORD_FILE_NAME;
        return { role: "bid_checker", toolCalls: [{ name: EXPORT_FILES_TOOL, args: { file_names: [fileName] } }] };
      }
      let status = "unknown";
      try {
        status = String(JSON.parse(toolResults[0])?.status);
      } catch { /* stays "unknown" */ }
      const replyToVisitor = receiptResult(toolResults[0])?.reply_to_visitor;
      return { role: "bid_checker", text: `Export finished with status ${status}.${typeof replyToVisitor === "string" ? ` ${replyToVisitor}` : ""}` };
    }
    if (toolResults.length === 0) {
      const askerToolNames = toolNames.filter((name) => name.startsWith(SUPPLIER_ASKER_TOOL_PREFIX));
      return { role: "bid_checker", toolCalls: askerToolNames.map((name) => ({ name, args: { request: "Ask now." } })) };
    }
    const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
    const fairRangeAskedThisTurn = messages
      .slice(lastUserIndex + 1)
      .some((message) => (message.tool_calls ?? []).some((/** @type {any} */ toolCall) => toolCall.function?.name === COMPUTE_FAIR_RANGE_TOOL));
    return fairRangeAskedThisTurn
      ? { role: "bid_checker", text: "The results are on the page." }
      : { role: "bid_checker", toolCalls: [{ name: COMPUTE_FAIR_RANGE_TOOL, args: {} }] };
  }

  const marketSupplierToolName = toolNames.find((name) => name.endsWith(MARKET_SUPPLIER_TOOL_SUFFIX));
  if (marketSupplierToolName !== undefined) {
    if (toolResults.length === 0) return { role: "supplier_asker", toolCalls: [{ name: GET_SUPPLIER_REQUEST_TOOL, args: {} }] };
    if (toolResults.length === 1) {
      const supplierRequest = receiptResult(toolResults[0]);
      const isListed = supplierRequest?.ok === true && supplierRequest.suppliers.some((/** @type {{tool: string}} */ supplier) => supplier.tool === marketSupplierToolName);
      return isListed
        ? { role: "supplier_asker", toolCalls: [{ name: marketSupplierToolName, args: { request: supplierRequest.request } }] }
        : { role: "supplier_asker", text: "Skipped: not asked in this check." };
    }
    return { role: "supplier_asker", text: "The market supplier answered." };
  }

  if (toolNames.includes(BUILD_REPORT_TOOL)) {
    if (toolResults.length === 0) return { role: "report_writer", toolCalls: [{ name: GET_RESULTS_TOOL, args: {} }] };
    if (toolResults.length === 1) {
      return {
        role: "report_writer",
        toolCalls: [{ name: BUILD_REPORT_TOOL, args: { opening_paragraph: NEUTRAL_OPENING_PARAGRAPH, closing_paragraph: NEUTRAL_CLOSING_PARAGRAPH } }],
      };
    }
    return { role: "report_writer", text: "The draft was saved." };
  }

  return { role: "unknown", text: "No recognised tools were offered." };
}

/**
 * @param {string} model
 * @param {ScriptedReply} reply
 * @param {number} estimatedPromptTokens
 * @param {boolean} stream
 * @param {() => number} nextToolCallNumber
 */
function serialiseReply(model, reply, estimatedPromptTokens, stream, nextToolCallNumber) {
  const message = reply.toolCalls
    ? {
      role: "assistant",
      content: null,
      tool_calls: reply.toolCalls.map((toolCall, index) => ({
        index,
        id: `call_e2e_${nextToolCallNumber()}`,
        type: "function",
        function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args) },
      })),
    }
    : { role: "assistant", content: reply.text ?? "" };
  const finishReason = reply.toolCalls ? "tool_calls" : "stop";
  const completionTokens = Math.ceil(JSON.stringify(message).length / CHARACTERS_PER_ESTIMATED_TOKEN);
  const usage = { prompt_tokens: estimatedPromptTokens, completion_tokens: completionTokens, total_tokens: estimatedPromptTokens + completionTokens };
  if (!stream) {
    return JSON.stringify({ id: "chatcmpl-e2e", object: "chat.completion", model, choices: [{ index: 0, message, finish_reason: finishReason }], usage });
  }
  const contentChunk = { id: "chatcmpl-e2e", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: message, finish_reason: finishReason }] };
  const usageChunk = { id: "chatcmpl-e2e", object: "chat.completion.chunk", model, choices: [], usage };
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

/**
 * @param {{servedModels?: string[]}} [options]
 * @returns {http.Server}
 */
export function createScriptedRouter({ servedModels = [readDefaultModelFromWranglerConfig()] } = {}) {
  /** @type {ChatRecord[]} */
  let records = [];
  /** @type {{status: number, remaining: number} | null} */
  let injectedFailure = null;
  /** @type {{marketSupplierTool: string, status: number} | null} */
  let supplierAskerFailure = null;
  /** @type {number | null} */
  let priceCheckFollowUpDelayMilliseconds = null;
  /** Replies held back by the delay, dropped on reset. @type {Map<ReturnType<typeof setTimeout>, http.ServerResponse>} */
  const delayedReplies = new Map();
  /** @type {string | null} */
  let expectedVisitorBearerToken = null;
  let toolCallNumber = 0;

  /** @param {string | undefined} authorizationHeader @returns {AuthorizationClass} */
  const classifyAuthorization = (authorizationHeader) => {
    if (authorizationHeader === undefined || authorizationHeader === "") return "none";
    if (authorizationHeader === `Bearer ${WORKER_DUMMY_API_KEY}`) return "worker-dummy-key";
    if (expectedVisitorBearerToken !== null && authorizationHeader === `Bearer ${expectedVisitorBearerToken}`) return "visitor-byok-key";
    return "unrecognised";
  };

  /** @param {http.IncomingMessage} request @param {http.ServerResponse} response @param {string} body */
  const answerChat = (request, response, body) => {
    const chatRequest = JSON.parse(body);
    const messages = Array.isArray(chatRequest.messages) ? chatRequest.messages : [];
    const tools = Array.isArray(chatRequest.tools) ? chatRequest.tools : [];
    const reply = decideScriptedReply({ messages, tools });
    /** @type {ChatRecord} */
    const record = {
      receivedAt: Date.now(),
      role: reply.role,
      model: String(chatRequest.model),
      authorization: classifyAuthorization(request.headers.authorization),
      toolNames: tools.map((/** @type {any} */ tool) => String(tool?.function?.name)),
      lastUserText: lastUserText(messages),
      requestBody: body,
      responseStatus: 200,
      replyToolCalls: reply.toolCalls ?? [],
      replyText: reply.text ?? null,
    };
    records.push(record);
    /** @param {number} status */
    const sendInjectedFailure = (status) => {
      record.responseStatus = status;
      record.replyToolCalls = [];
      record.replyText = null;
      const failureBody = JSON.stringify({ error: { code: status === 429 ? "rate_limited" : "upstream_failed", message: "Injected by the e2e router." } });
      return send(response, status, "application/json", failureBody);
    };
    if (injectedFailure !== null && injectedFailure.remaining > 0) {
      injectedFailure.remaining -= 1;
      return sendInjectedFailure(injectedFailure.status);
    }
    if (supplierAskerFailure !== null && reply.role === "supplier_asker" && record.toolNames.includes(supplierAskerFailure.marketSupplierTool)) {
      return sendInjectedFailure(supplierAskerFailure.status);
    }
    const stream = chatRequest.stream !== false;
    const payload = serialiseReply(record.model, reply, Math.ceil(body.length / CHARACTERS_PER_ESTIMATED_TOKEN), stream, () => ++toolCallNumber);
    const isPriceCheckFollowUp = reply.role === "bid_checker" && /^Start the price check/i.test(record.lastUserText) && toolResultsThisTurn(messages).length > 0;
    if (priceCheckFollowUpDelayMilliseconds !== null && isPriceCheckFollowUp) {
      const timer = setTimeout(() => {
        delayedReplies.delete(timer);
        send(response, 200, stream ? "text/event-stream" : "application/json", payload);
      }, priceCheckFollowUpDelayMilliseconds);
      delayedReplies.set(timer, response);
      return;
    }
    return send(response, 200, stream ? "text/event-stream" : "application/json", payload);
  };

  return http.createServer(async (request, response) => {
    try {
      const body = await readBody(request);
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      if (request.method === "OPTIONS") return send(response, 204, "text/plain", "");
      if (request.method === "GET" && pathname === "/v1/models") {
        return send(response, 200, "application/json", JSON.stringify({ object: "list", data: servedModels.map((id) => ({ id, object: "model" })) }));
      }
      if (request.method === "POST" && pathname === "/v1/chat/completions") return answerChat(request, response, body);
      if (request.method === "GET" && pathname === "/mock-router/records") return send(response, 200, "application/json", JSON.stringify(records));
      if (request.method === "POST" && pathname === "/mock-router/reset") {
        records = [];
        injectedFailure = null;
        supplierAskerFailure = null;
        priceCheckFollowUpDelayMilliseconds = null;
        for (const [timer, delayedResponse] of delayedReplies) {
          clearTimeout(timer);
          delayedResponse.destroy();
        }
        delayedReplies.clear();
        expectedVisitorBearerToken = null;
        return send(response, 200, "application/json", "{}");
      }
      if (request.method === "POST" && pathname === "/mock-router/control") {
        const control = JSON.parse(body || "{}");
        if (control.failNextChatCompletions === null) {
          injectedFailure = null;
        } else if (control.failNextChatCompletions !== undefined) {
          const { status, count } = control.failNextChatCompletions;
          if (!INJECTABLE_FAILURE_STATUSES.has(status)) throw new Error(`failNextChatCompletions.status must be one of ${[...INJECTABLE_FAILURE_STATUSES].join(", ")}.`);
          if (!Number.isInteger(count) || count < 1) throw new Error("failNextChatCompletions.count must be a positive integer.");
          injectedFailure = { status, remaining: count };
        }
        if (control.failSupplierAskerChatCompletions === null) {
          supplierAskerFailure = null;
        } else if (control.failSupplierAskerChatCompletions !== undefined) {
          const { marketSupplierTool, status } = control.failSupplierAskerChatCompletions;
          if (typeof marketSupplierTool !== "string" || !marketSupplierTool.endsWith(MARKET_SUPPLIER_TOOL_SUFFIX)) throw new Error(`failSupplierAskerChatCompletions.marketSupplierTool must name a *${MARKET_SUPPLIER_TOOL_SUFFIX} tool.`);
          if (!INJECTABLE_FAILURE_STATUSES.has(status)) throw new Error(`failSupplierAskerChatCompletions.status must be one of ${[...INJECTABLE_FAILURE_STATUSES].join(", ")}.`);
          supplierAskerFailure = { marketSupplierTool, status };
        }
        if (control.delayPriceCheckFollowUpRepliesMilliseconds !== undefined) {
          const delay = control.delayPriceCheckFollowUpRepliesMilliseconds;
          if (delay !== null && (!Number.isInteger(delay) || delay < 1)) throw new Error("delayPriceCheckFollowUpRepliesMilliseconds must be a positive integer or null.");
          priceCheckFollowUpDelayMilliseconds = delay;
        }
        if (control.expectedVisitorBearerToken !== undefined) {
          if (typeof control.expectedVisitorBearerToken !== "string" || control.expectedVisitorBearerToken === "") throw new Error("expectedVisitorBearerToken must be a non-empty string.");
          expectedVisitorBearerToken = control.expectedVisitorBearerToken;
        }
        return send(response, 200, "application/json", "{}");
      }
      return send(response, 404, "text/plain", "Not found");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[scripted-router] request failed:", message);
      return send(response, 400, "text/plain", message);
    }
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const portArgumentIndex = process.argv.indexOf("--port");
  const port = portArgumentIndex > 0 ? Number(process.argv[portArgumentIndex + 1]) : DEFAULT_ROUTER_PORT;
  const server = createScriptedRouter();
  server.on("error", (error) => {
    console.error(`[scripted-router] cannot listen on port ${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => console.log(`[scripted-router] listening on http://localhost:${port}/v1`));
}
