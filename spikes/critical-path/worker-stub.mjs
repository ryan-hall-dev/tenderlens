// @ts-check
// Minimal stand-in for the publisher-funded Worker (task 2.6), in plain Node http.
//
// Usage: node spikes/critical-path/worker-stub.mjs [--upstream mock|otari] [--port 8787]
//
//   mock  (default): forwards to the scripted router at http://localhost:8790/v1, no key.
//   otari: forwards to https://api.otari.ai/api/v1 (ADR 0002) with OTARI_API_KEY read from
//          proxy/.dev.vars, server-side only. The key is never logged, echoed or stored.
//
// Like the real Worker: no browser Authorization is forwarded, Origin allow-list, CORS on
// every reply, body cap, max_tokens cap, stream_options.include_usage, streamed replies.
// GET /spike-usage returns per-call {model, usage, durationMilliseconds} for the tests
// (counts only). POST /spike-reset clears them.

import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { loadEnvironmentConfiguration, REPOSITORY_ROOT } from "../../scripts/build-env.mjs";

const DEFAULT_PORT = 8787;
const UPSTREAMS = {
  mock: { baseUrl: "http://localhost:8790/v1", needsKey: false },
  otari: { baseUrl: "https://api.otari.ai/api/v1", needsKey: true },
};
const DEV_VARS_PATH = path.join(REPOSITORY_ROOT, "proxy", ".dev.vars");
const KEY_VARIABLE_NAME = "OTARI_API_KEY";
const REQUEST_BODY_LIMIT_BYTES = 512 * 1024;
const MAX_TOKENS_CAP = 2048;
const UPSTREAM_TIMEOUT_MILLISECONDS = 60000;

/** @param {string} flagName @param {string} defaultValue */
function commandLineValue(flagName, defaultValue) {
  const flagIndex = process.argv.indexOf(flagName);
  return flagIndex > 0 ? process.argv[flagIndex + 1] : defaultValue;
}

/** Reads one variable from proxy/.dev.vars; fails fast with a clear message. */
async function readServerKey() {
  let devVarsText;
  try {
    devVarsText = await readFile(DEV_VARS_PATH, "utf8");
  } catch {
    throw new Error(`${DEV_VARS_PATH} not found. Create it with ${KEY_VARIABLE_NAME}=<your low-limit Otari key>.`);
  }
  for (const line of devVarsText.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(line);
    if (match?.[1] === KEY_VARIABLE_NAME && match[2]) return match[2];
  }
  throw new Error(`${KEY_VARIABLE_NAME} is missing or empty in ${DEV_VARS_PATH}.`);
}

/** @param {http.IncomingMessage} request */
async function readLimitedBody(request) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > REQUEST_BODY_LIMIT_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const upstreamName = commandLineValue("--upstream", "mock");
const upstream = UPSTREAMS[/** @type {keyof typeof UPSTREAMS} */ (upstreamName)];
if (!upstream) throw new Error(`Unknown --upstream ${upstreamName}; use mock or otari.`);
const serverKey = upstream.needsKey ? await readServerKey() : "";
const { settings } = await loadEnvironmentConfiguration("local");
const allowedOrigins = new Set(Object.values(settings.siteOrigins));
const usageRecords = [];
let browserAuthorizationHeadersSeen = 0;

/** @param {string | undefined} requestOrigin */
function corsHeaders(requestOrigin) {
  return requestOrigin && allowedOrigins.has(requestOrigin)
    ? { "Access-Control-Allow-Origin": requestOrigin, "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", Vary: "Origin" }
    : {};
}

/** @param {http.ServerResponse} response @param {number} status @param {object} headers @param {string} message */
function sendPlainText(response, status, headers, message) {
  response.writeHead(status, { ...headers, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end(message);
}

function upstreamHeaders() {
  return { "Content-Type": "application/json", ...(serverKey ? { Authorization: `Bearer ${serverKey}` } : {}) };
}

/** @param {string} sseLine @param {{model: string | null, usage: object | null}} summary */
function collectUsage(sseLine, summary) {
  if (!sseLine.startsWith("data:")) return;
  const payload = sseLine.slice(5).trim();
  if (!payload || payload === "[DONE]") return;
  try {
    const chunk = JSON.parse(payload);
    if (chunk.model) summary.model = chunk.model;
    if (chunk.usage) summary.usage = chunk.usage;
  } catch {
    // Keep-alive or partial lines carry no usage.
  }
}

/** @param {http.IncomingMessage} request @param {http.ServerResponse} response @param {object} cors */
async function forwardChatCompletion(request, response, cors) {
  if (request.headers.authorization) browserAuthorizationHeadersSeen += 1;
  const body = await readLimitedBody(request);
  if (body === null) return sendPlainText(response, 413, cors, "Request too large.");
  const chatRequest = JSON.parse(body);
  chatRequest.stream_options = { include_usage: true };
  chatRequest.max_tokens = Math.min(Number(chatRequest.max_tokens) || MAX_TOKENS_CAP, MAX_TOKENS_CAP);
  const startedAt = Date.now();
  const upstreamResponse = await fetch(`${upstream.baseUrl}/chat/completions`, {
    method: "POST",
    headers: upstreamHeaders(),
    body: JSON.stringify(chatRequest),
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MILLISECONDS),
  });
  if (!upstreamResponse.ok || !upstreamResponse.body) {
    const errorText = await upstreamResponse.text();
    usageRecords.push({ model: chatRequest.model, httpStatus: upstreamResponse.status, durationMilliseconds: Date.now() - startedAt });
    return sendPlainText(response, upstreamResponse.status, cors, `Upstream ${upstreamResponse.status}: ${errorText.slice(0, 300)}`);
  }
  response.writeHead(200, { ...cors, "Content-Type": upstreamResponse.headers.get("content-type") ?? "text/event-stream", "Cache-Control": "no-store" });
  const summary = { model: null, usage: null };
  const decoder = new TextDecoder();
  let pendingText = "";
  for await (const chunk of upstreamResponse.body) {
    response.write(chunk);
    pendingText += decoder.decode(chunk, { stream: true });
    const lines = pendingText.split("\n");
    pendingText = lines.pop() ?? "";
    for (const line of lines) collectUsage(line.trim(), summary);
  }
  collectUsage(pendingText.trim(), summary);
  response.end();
  usageRecords.push({ requestedModel: chatRequest.model, ...summary, httpStatus: 200, durationMilliseconds: Date.now() - startedAt });
}

/** @param {http.ServerResponse} response @param {object} cors */
async function forwardModelList(response, cors) {
  const upstreamResponse = await fetch(`${upstream.baseUrl}/models`, { headers: upstreamHeaders(), signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MILLISECONDS) });
  response.writeHead(upstreamResponse.status, { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(await upstreamResponse.text());
}

const server = http.createServer(async (request, response) => {
  const requestOrigin = request.headers.origin;
  const cors = corsHeaders(requestOrigin);
  try {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (pathname === "/spike-usage" && request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ upstream: upstreamName, browserAuthorizationHeadersSeen, usageRecords }));
    }
    if (pathname === "/spike-reset" && request.method === "POST") {
      usageRecords.length = 0;
      browserAuthorizationHeadersSeen = 0;
      return sendPlainText(response, 200, {}, "reset");
    }
    if (requestOrigin && !allowedOrigins.has(requestOrigin)) return sendPlainText(response, 403, {}, "Origin not allowed.");
    if (request.method === "OPTIONS") return sendPlainText(response, 204, cors, "");
    if (request.method === "POST" && pathname === "/v1/chat/completions") return await forwardChatCompletion(request, response, cors);
    if (request.method === "GET" && pathname === "/v1/models") return await forwardModelList(response, cors);
    return sendPlainText(response, 404, cors, "Not found.");
  } catch (error) {
    // Messages only: request bodies and headers (which could hold keys) are never logged.
    console.error("[worker-stub] request failed:", error instanceof Error ? error.message : error);
    if (!response.headersSent) return sendPlainText(response, 502, cors, "The model service could not be reached.");
    response.destroy();
  }
});

const port = Number(commandLineValue("--port", String(DEFAULT_PORT)));
server.listen(port, "127.0.0.1", () => console.log(`[worker-stub] http://localhost:${port}/v1 -> ${upstreamName} (${upstream.baseUrl})${serverKey ? ", key loaded server-side" : ""}`));
