// @ts-check
// TenderLens publisher-funded model proxy (ADR 0002): an OpenAI-compatible
// POST /v1/chat/completions that needs no visitor key. It adds the server-held Otari key,
// streams the reply back unchanged and keeps spend inside the caps that BudgetDurableObject
// enforces. Logs carry a salted hash of the visitor's IP only, never the IP, a key or any
// prompt or reply text.

import { readPositiveIntegerVar } from "./budget-do.js";

export { BudgetDurableObject } from "./budget-do.js";

/**
 * @typedef {{ fetch: (input: string, init?: RequestInit) => Promise<Response> }} DurableObjectStubLike
 * @typedef {{ idFromName: (name: string) => unknown, get: (id: unknown) => DurableObjectStubLike }} DurableObjectNamespaceLike
 * @typedef {{ waitUntil: (promise: Promise<unknown>) => void }} ExecutionContextLike
 * @typedef {{ inputMicroDollarsPerMillionTokens: number, outputMicroDollarsPerMillionTokens: number }} ModelPrice
 * @typedef {{
 *   modelPrices: Map<string, ModelPrice>,
 *   defaultModel: string,
 *   maxTokensCap: number,
 *   requestBodyMaxBytes: number,
 *   upstreamChatCompletionsUrl: string,
 *   upstreamTimeoutMs: number,
 *   otariApiKey: string,
 *   ipHashSalt: string,
 *   reasoningControlFields: Record<string, unknown>,
 * }} ProxyConfig
 */

const BUDGET_OBJECT_NAME = "global";
const CHAT_COMPLETIONS_PATH = "/v1/chat/completions";
const MODELS_PATH = "/v1/models";
const USAGE_PATH = "/usage";
const VISITOR_IP_HASH_HEX_LENGTH = 32;
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Only these fields go upstream; anything else the client sends is dropped. It covers
// everything the vendored runtime's llm.js sends (model, messages, stream, tools,
// tool_choice) plus common sampling fields. `n` and `max_completion_tokens` are checked or
// folded into max_tokens before the copy, then dropped.
const UPSTREAM_ALLOWED_BODY_FIELDS = [
  "model",
  "messages",
  "stream",
  "stream_options",
  "max_tokens",
  "temperature",
  "top_p",
  "stop",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "response_format",
  "seed",
  "presence_penalty",
  "frequency_penalty",
];

// Visitor-facing refusals are plain text: the runtime shows a publisher-funded router's
// text/plain error body to the visitor as it is.
const VISITOR_MESSAGES = {
  origin_not_allowed: "This site may not use the TenderLens free demo model. Add your own key in AI model settings.",
  request_too_large: "This request is too large for the free demo model. Add your own key in AI model settings.",
  budget_unavailable: "The free demo model is unavailable right now. Try again shortly or add your own key in AI model settings.",
  upstream_timeout: "The free demo model did not answer in time. Try again or add your own key in AI model settings.",
  upstream_error: "The free demo model's provider returned an error. Try again or add your own key in AI model settings.",
};

const OVER_LIMIT_MESSAGES = {
  daily_cap: "Free demo budget used up today. Add your own key in AI model settings.",
  total_cap: "Free demo budget used up. Add your own key in AI model settings.",
  visitor_hourly_limit:
    "You have reached the free demo's hourly limit. Try again in an hour or add your own key in AI model settings.",
  visitor_daily_limit:
    "You have reached the free demo's daily limit. Try again tomorrow or add your own key in AI model settings.",
  visitor_daily_spend_limit:
    "You have used today's free demo allowance for one visitor. Try again tomorrow or add your own key in AI model settings.",
  // 429 is the status the TenderLens UI answers with its "Use your own key" button.
  site_model_unavailable:
    "The free site-paid AI model is currently unavailable. Use your own key in AI model settings.",
  upstream_busy:
    "The free demo model is busy. Try again shortly or add your own key in AI model settings.",
};

/**
 * @param {Record<string, unknown>} event
 */
function logStructured(event) {
  console.log(JSON.stringify(event));
}

/**
 * @param {unknown} error
 */
function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} message
 * @param {string} errorType
 * @param {number} status
 * @param {Record<string, unknown>} [extraFields]
 */
function jsonErrorResponse(message, errorType, status, extraFields = {}) {
  return new Response(JSON.stringify({ error: { message, type: errorType, ...extraFields } }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/**
 * @param {string} message
 * @param {number} status
 * @param {number | null} [retryAfterSeconds] null leaves Retry-After out
 */
function plainTextResponse(message, status, retryAfterSeconds = null) {
  /** @type {Record<string, string>} */
  const headers = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };
  if (retryAfterSeconds !== null) headers["Retry-After"] = String(retryAfterSeconds);
  return new Response(message, { status, headers });
}

/**
 * @param {Record<string, unknown>} env
 * @returns {Set<string>}
 */
function readAllowedOrigins(env) {
  const rawOrigins = typeof env.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS : "";
  return new Set(rawOrigins.split(",").map((origin) => origin.trim()).filter(Boolean));
}

/**
 * @param {Record<string, unknown>} env
 * @param {string} variableName
 */
function readRequiredStringVar(env, variableName) {
  const value = env[variableName];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Worker var or secret ${variableName} is not set.`);
  }
  return value.trim();
}

/**
 * ALLOWED_MODEL_PRICES is both the model allow-list and the price table, so no model can
 * be allowed without a price. It may be a TOML table or (from `--var`) a JSON string.
 * @param {Record<string, unknown>} env
 * @returns {Map<string, ModelPrice>}
 */
function readModelPrices(env) {
  const rawPrices = typeof env.ALLOWED_MODEL_PRICES === "string" ? JSON.parse(env.ALLOWED_MODEL_PRICES) : env.ALLOWED_MODEL_PRICES;
  if (!rawPrices || typeof rawPrices !== "object") throw new Error("Worker var ALLOWED_MODEL_PRICES is not set.");
  /** @type {Map<string, ModelPrice>} */
  const modelPrices = new Map();
  for (const [modelId, rawPrice] of Object.entries(rawPrices)) {
    const priceVars = /** @type {Record<string, unknown>} */ (rawPrice);
    modelPrices.set(modelId, {
      inputMicroDollarsPerMillionTokens: readPositiveIntegerVar(priceVars, "input_microdollars_per_million_tokens"),
      outputMicroDollarsPerMillionTokens: readPositiveIntegerVar(priceVars, "output_microdollars_per_million_tokens"),
    });
  }
  if (modelPrices.size === 0) throw new Error("Worker var ALLOWED_MODEL_PRICES lists no models.");
  return modelPrices;
}

/**
 * Throws with the names (never the values) of anything missing.
 * @param {Record<string, unknown>} env
 * @returns {ProxyConfig}
 */
function readProxyConfig(env) {
  const modelPrices = readModelPrices(env);
  const defaultModel = readRequiredStringVar(env, "DEFAULT_MODEL");
  if (!modelPrices.has(defaultModel)) throw new Error("Worker var DEFAULT_MODEL is not in ALLOWED_MODEL_PRICES.");
  const upstreamBaseUrl = readRequiredStringVar(env, "UPSTREAM_BASE_URL").replace(/\/+$/, "");
  const parsedUpstreamUrl = new URL(upstreamBaseUrl);
  const isLoopbackHttp = parsedUpstreamUrl.protocol === "http:" && LOOPBACK_HOSTNAMES.has(parsedUpstreamUrl.hostname);
  if (parsedUpstreamUrl.protocol !== "https:" && !isLoopbackHttp) {
    throw new Error("Worker var UPSTREAM_BASE_URL must be https (plain http only for a loopback mock router).");
  }
  return {
    modelPrices,
    defaultModel,
    maxTokensCap: readPositiveIntegerVar(env, "MAX_TOKENS_CAP"),
    requestBodyMaxBytes: readPositiveIntegerVar(env, "REQUEST_BODY_MAX_BYTES"),
    upstreamChatCompletionsUrl: `${upstreamBaseUrl}/chat/completions`,
    upstreamTimeoutMs: readPositiveIntegerVar(env, "UPSTREAM_TIMEOUT_MS"),
    otariApiKey: readRequiredStringVar(env, "OTARI_API_KEY"),
    ipHashSalt: readRequiredStringVar(env, "IP_HASH_SALT"),
    reasoningControlFields: readReasoningControlFields(env),
  };
}

/**
 * UPSTREAM_REASONING_CONTROL_FIELDS: an optional JSON object (or TOML table) of fields the
 * Worker sets on every upstream body, overriding the client, to turn off or bound model
 * reasoning. Empty or missing means off. Which field Otari honours for Qwen is unconfirmed
 * (see proxy/README.md), so nothing is invented here.
 * @param {Record<string, unknown>} env
 * @returns {Record<string, unknown>}
 */
function readReasoningControlFields(env) {
  const rawFields = env.UPSTREAM_REASONING_CONTROL_FIELDS;
  if (rawFields === undefined || rawFields === null || rawFields === "") return {};
  const parsedFields = typeof rawFields === "string" ? JSON.parse(rawFields) : rawFields;
  if (!parsedFields || typeof parsedFields !== "object" || Array.isArray(parsedFields)) {
    throw new Error("Worker var UPSTREAM_REASONING_CONTROL_FIELDS must be a JSON object.");
  }
  return /** @type {Record<string, unknown>} */ (parsedFields);
}

/**
 * The address the per-visitor limits count against: a full IPv4 address, or the /64
 * prefix of an IPv6 address (one household or phone usually gets a whole /64).
 * @param {string} visitorIp
 */
export function visitorAddressForLimits(visitorIp) {
  const address = visitorIp.trim().toLowerCase().replace(/%.*$/, "");
  if (!address.includes(":")) return address;
  const ipv4MappedMatch = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (ipv4MappedMatch) return ipv4MappedMatch[1];
  const [leftPart, rightPart] = address.split("::");
  const leftGroups = leftPart ? leftPart.split(":") : [];
  const rightGroups = rightPart ? rightPart.split(":") : [];
  const missingGroupCount = address.includes("::") ? 8 - leftGroups.length - rightGroups.length : 0;
  const allGroups = [...leftGroups, ...Array(Math.max(0, missingGroupCount)).fill("0"), ...rightGroups];
  const prefixGroups = allGroups.slice(0, 4).map((group) => (parseInt(group, 16) || 0).toString(16));
  return `${prefixGroups.join(":")}::/64`;
}

/**
 * @param {string} ipHashSalt
 * @param {string} visitorAddress the address from visitorAddressForLimits
 */
async function hashVisitorIp(ipHashSalt, visitorAddress) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ipHashSalt}:${visitorAddress}`));
  return [...new Uint8Array(digest)]
    .map((byteValue) => byteValue.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, VISITOR_IP_HASH_HEX_LENGTH);
}

/**
 * @param {number} promptTokens
 * @param {number} completionTokens
 * @param {ModelPrice} modelPrice
 */
function costInMicroDollars(promptTokens, completionTokens, modelPrice) {
  return Math.ceil(
    (promptTokens * modelPrice.inputMicroDollarsPerMillionTokens +
      completionTokens * modelPrice.outputMicroDollarsPerMillionTokens) /
      1_000_000,
  );
}

/**
 * @param {unknown} usage an OpenAI `usage` object
 * @param {ModelPrice} modelPrice
 * @returns {number | null} null when the usage is missing or malformed
 */
function costFromReportedUsage(usage, modelPrice) {
  const usageFields = /** @type {{ prompt_tokens?: unknown, completion_tokens?: unknown } | null} */ (usage);
  const promptTokens = usageFields?.prompt_tokens;
  const completionTokens = usageFields?.completion_tokens;
  if (!Number.isSafeInteger(promptTokens) || !Number.isSafeInteger(completionTokens)) return null;
  if (Number(promptTokens) < 0 || Number(completionTokens) < 0) return null;
  return costInMicroDollars(Number(promptTokens), Number(completionTokens), modelPrice);
}

/**
 * Read the body, stopping as soon as it passes the cap (so a chunked upload cannot dodge
 * the Content-Length check). Returns null when too large.
 * @param {Request} request
 * @param {number} maxBytes
 */
async function readRequestBodyWithinLimit(request, maxBytes) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let totalBytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(totalBytes);
  let writeOffset = 0;
  for (const chunk of chunks) {
    body.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }
  return body;
}

/**
 * Pulls `usage` and the reply's `model` out of an SSE stream as it passes through. Keeps
 * only the current unfinished line, never the reply text.
 */
function createSseMetadataReader() {
  const decoder = new TextDecoder();
  let unfinishedLine = "";
  /** @type {unknown} */
  let latestUsage = null;
  /** @type {string | null} */
  let replyModel = null;
  /**
   * @param {string} line
   */
  const readLine = (line) => {
    const trimmedLine = line.trim();
    if (!trimmedLine.startsWith("data:")) return;
    const payload = trimmedLine.slice(5).trim();
    if (replyModel !== null && !payload.includes('"usage"')) return;
    try {
      const parsedEvent = JSON.parse(payload);
      if (parsedEvent?.usage) latestUsage = parsedEvent.usage;
      if (replyModel === null && typeof parsedEvent?.model === "string") replyModel = parsedEvent.model;
    } catch {
      // Not JSON ([DONE], a keep-alive or a partial line): nothing to read.
    }
  };
  return {
    /** @param {Uint8Array} chunk */
    push(chunk) {
      const lines = (unfinishedLine + decoder.decode(chunk, { stream: true })).split("\n");
      unfinishedLine = lines.pop() ?? "";
      lines.forEach(readLine);
    },
    finish() {
      readLine(unfinishedLine + decoder.decode());
      unfinishedLine = "";
      return { usage: latestUsage, replyModel };
    },
  };
}

/**
 * Aborts the upstream call when no bytes arrive for `timeoutMs`. Waiting for the headers
 * counts as the first idle period, which may be shorter (`firstIdlePeriodMs`) so a retry
 * shares the first attempt's header deadline instead of getting a fresh one.
 * @param {AbortController} upstreamAbortController
 * @param {number} timeoutMs
 * @param {number} [firstIdlePeriodMs]
 */
function createUpstreamIdleTimer(upstreamAbortController, timeoutMs, firstIdlePeriodMs = timeoutMs) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timerHandle;
  let timedOut = false;
  /**
   * @param {number} idlePeriodMs
   */
  const startIdlePeriod = (idlePeriodMs) => {
    clearTimeout(timerHandle);
    timerHandle = setTimeout(() => {
      timedOut = true;
      upstreamAbortController.abort(new DOMException("Upstream model call timed out.", "TimeoutError"));
    }, idlePeriodMs);
  };
  const restart = () => startIdlePeriod(timeoutMs);
  startIdlePeriod(firstIdlePeriodMs);
  return {
    restart,
    stop: () => clearTimeout(timerHandle),
    hasTimedOut: () => timedOut,
  };
}

/**
 * @param {Record<string, unknown>} env
 */
function budgetStub(env) {
  const namespace = /** @type {DurableObjectNamespaceLike} */ (env.BUDGET);
  return namespace.get(namespace.idFromName(BUDGET_OBJECT_NAME));
}

/**
 * @param {Record<string, unknown>} env
 * @param {string} budgetPath
 * @param {unknown} [requestBody]
 */
async function callBudget(env, budgetPath, requestBody) {
  const budgetResponse = await budgetStub(env).fetch(`https://budget${budgetPath}`, requestBody === undefined
    ? { method: "GET" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(requestBody) });
  if (!budgetResponse.ok) throw new Error(`Budget object answered HTTP ${budgetResponse.status} on ${budgetPath}.`);
  return budgetResponse.json();
}

/**
 * Schedule the reconcile so it outlives the response (streams finish after it returns).
 * @param {Record<string, unknown>} env
 * @param {ExecutionContextLike} executionContext
 * @param {string} reservationId
 * @param {number | null} actualMicroDollars
 */
function scheduleReconcile(env, executionContext, reservationId, actualMicroDollars) {
  executionContext.waitUntil(
    callBudget(env, "/reconcile", { reservationId, actualMicroDollars }).catch((error) => {
      logStructured({ event: "reconcile_failed", error_message: describeError(error) });
    }),
  );
}

/**
 * Check the parts of the request the free demo does not support. Returns an error message,
 * or null when the request is fine.
 * @param {Record<string, unknown>} chatRequest
 */
function findUnsupportedRequestContent(chatRequest) {
  const messages = /** @type {unknown[]} */ (chatRequest.messages);
  for (const message of messages) {
    if (!message || typeof message !== "object") return "Every message must be an object.";
    const content = /** @type {{ content?: unknown }} */ (message).content;
    if (!Array.isArray(content)) continue;
    for (const contentPart of content) {
      if (contentPart?.type !== "text") return "Only text message content is supported on the free demo.";
    }
  }
  if (chatRequest.tools !== undefined) {
    if (!Array.isArray(chatRequest.tools)) return "tools must be an array.";
    for (const toolDefinition of chatRequest.tools) {
      if (toolDefinition?.type !== "function") return "Only function tools are supported on the free demo.";
    }
  }
  return null;
}

// Upstream answers that will not fix themselves on a retry: our key or account is wrong,
// out of funds (402) or the provider is not set up (424, e.g. "provider_not_configured").
// Visitors are sent to their own key instead of "try again".
const UPSTREAM_STATUSES_MEANING_SITE_MODEL_UNAVAILABLE = new Set([401, 402, 403, 404, 424]);
const UPSTREAM_ERROR_BODY_MAX_BYTES = 4096;

/**
 * Upstream refusals (400–429, and 424) are not billed, so their reservation drops to 0.
 * Anything else (3xx, 5xx, and no response at all) may have done work, so the worst case
 * stays charged, also for a failed attempt that was retried (see reconcileAllAttempts).
 * @param {number} upstreamStatus
 */
function isUnbilledUpstreamRefusal(upstreamStatus) {
  return (upstreamStatus >= 400 && upstreamStatus <= 429) || UPSTREAM_STATUSES_MEANING_SITE_MODEL_UNAVAILABLE.has(upstreamStatus);
}

/**
 * The machine-readable `code` of an upstream error body (`code` or `error.code`), for the
 * log only. Never the message or detail: those can carry URLs with an organisation id.
 * Returns null when there is no short identifier-like code.
 * @param {Response} upstreamResponse
 */
async function readUpstreamErrorCode(upstreamResponse) {
  try {
    const errorBodyText = (await upstreamResponse.text()).slice(0, UPSTREAM_ERROR_BODY_MAX_BYTES);
    const errorBody = JSON.parse(errorBodyText);
    const errorCode = errorBody?.code ?? errorBody?.error?.code;
    return typeof errorCode === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(errorCode) ? errorCode : null;
  } catch {
    return null;
  }
}

// Transient upstream failures (gateway errors, or no answer at all) get one more attempt,
// e.g. Otari's occasional 502 "All upstream providers failed" after about a second. 4xx
// (429 included) is never retried, and nothing is retried once a 2xx reply has started.
const UPSTREAM_STATUSES_WORTH_ONE_RETRY = new Set([502, 503, 504]);
const UPSTREAM_MAX_ATTEMPTS = 2;
const UPSTREAM_RETRY_BACKOFF_MIN_MS = 300;
const UPSTREAM_RETRY_BACKOFF_JITTER_MS = 500;

/**
 * @typedef {{
 *   upstreamResponse: Response | null,
 *   upstreamErrorCode: string | null,
 *   upstreamAbortController: AbortController,
 *   upstreamIdleTimer: ReturnType<typeof createUpstreamIdleTimer>,
 *   upstreamAttemptCount: number,
 *   possiblyBilledFailedAttemptCount: number,
 * }} UpstreamAttemptResult
 */

/**
 * Call the provider, retrying once on a transient failure before anything reaches the
 * visitor. All attempts share one header deadline (UPSTREAM_TIMEOUT_MS from the first
 * attempt's start), and a retry only happens while at least half of it is left, so a
 * request never waits longer for headers than it did without retries.
 * `upstreamResponse` is null when the last attempt got no response (see
 * `upstreamIdleTimer.hasTimedOut()`); for a non-2xx response its body has already been
 * read into `upstreamErrorCode`. No retry once the visitor has gone (`clientSignal`
 * aborted), checked before and after the backoff.
 * `possiblyBilledFailedAttemptCount` counts the earlier attempts that, by the rule in
 * isUnbilledUpstreamRefusal, may have done work (every retried failure today).
 * @param {ProxyConfig} proxyConfig
 * @param {Omit<RequestInit, "signal">} upstreamFetchInit
 * @param {AbortSignal} clientSignal the visitor's request signal
 * @param {(retryFields: Record<string, unknown>) => void} logUpstreamRetry
 * @returns {Promise<UpstreamAttemptResult>}
 */
async function fetchUpstreamWithOneRetry(proxyConfig, upstreamFetchInit, clientSignal, logUpstreamRetry) {
  const firstAttemptStartMs = Date.now();
  let possiblyBilledFailedAttemptCount = 0;
  for (let upstreamAttemptCount = 1; ; upstreamAttemptCount += 1) {
    const remainingHeaderWaitMs = proxyConfig.upstreamTimeoutMs - (Date.now() - firstAttemptStartMs);
    const upstreamAbortController = new AbortController();
    const upstreamIdleTimer = createUpstreamIdleTimer(upstreamAbortController, proxyConfig.upstreamTimeoutMs, remainingHeaderWaitMs);
    /** @type {Response | null} */
    let upstreamResponse = null;
    /** @type {string | null} */
    let upstreamErrorCode = null;
    try {
      upstreamResponse = await fetch(proxyConfig.upstreamChatCompletionsUrl, { ...upstreamFetchInit, signal: upstreamAbortController.signal });
    } catch {
      upstreamIdleTimer.stop();
    }
    if (upstreamResponse !== null && (upstreamResponse.status < 200 || upstreamResponse.status > 299)) {
      // The provider's error body is never passed on (it is not ours and could echo request
      // details); only its `code` is logged. The idle timer still bounds this read.
      upstreamErrorCode = await readUpstreamErrorCode(upstreamResponse);
      upstreamIdleTimer.stop();
    }

    const failedTransiently = upstreamResponse === null || UPSTREAM_STATUSES_WORTH_ONE_RETRY.has(upstreamResponse.status);
    const backoffMs = UPSTREAM_RETRY_BACKOFF_MIN_MS + Math.floor(Math.random() * UPSTREAM_RETRY_BACKOFF_JITTER_MS);
    const headerWaitLeftAfterBackoffMs = proxyConfig.upstreamTimeoutMs - (Date.now() - firstAttemptStartMs) - backoffMs;
    const attemptResult = {
      upstreamResponse,
      upstreamErrorCode,
      upstreamAbortController,
      upstreamIdleTimer,
      upstreamAttemptCount,
      possiblyBilledFailedAttemptCount,
    };
    const shouldRetry =
      failedTransiently &&
      upstreamAttemptCount < UPSTREAM_MAX_ATTEMPTS &&
      headerWaitLeftAfterBackoffMs >= proxyConfig.upstreamTimeoutMs / 2 &&
      !clientSignal.aborted;
    if (!shouldRetry) return attemptResult;
    logUpstreamRetry({
      failed_attempt: upstreamAttemptCount,
      failure: upstreamResponse === null ? (upstreamIdleTimer.hasTimedOut() ? "timeout" : "unreachable") : "upstream_status",
      upstream_status: upstreamResponse?.status ?? null,
      upstream_error_code: upstreamErrorCode,
      backoff_ms: backoffMs,
      elapsed_ms: Date.now() - firstAttemptStartMs,
    });
    await new Promise((resolveBackoff) => setTimeout(resolveBackoff, backoffMs));
    if (clientSignal.aborted) {
      logUpstreamRetry({ failed_attempt: upstreamAttemptCount, retry_skipped: "client_gone" });
      return attemptResult;
    }
    if (upstreamResponse === null || !isUnbilledUpstreamRefusal(upstreamResponse.status)) possiblyBilledFailedAttemptCount += 1;
  }
}

/**
 * @param {Request} request
 * @param {Record<string, unknown>} env
 * @param {ExecutionContextLike} executionContext
 * @param {ProxyConfig} proxyConfig
 * @param {string} visitorIpHash
 * @returns {Promise<Response>}
 */
async function handleChatCompletion(request, env, executionContext, proxyConfig, visitorIpHash) {
  const requestStartMs = Date.now();
  /**
   * @param {string} outcome
   * @param {number} status
   * @param {Record<string, unknown>} [extraFields]
   */
  const logChatOutcome = (outcome, status, extraFields = {}) =>
    logStructured({
      event: "chat_completion",
      outcome,
      status,
      visitor_ip_hash: visitorIpHash,
      duration_ms: Date.now() - requestStartMs,
      ...extraFields,
    });

  const declaredContentLength = Number(request.headers.get("Content-Length") ?? "0");
  const requestBodyBytes =
    declaredContentLength > proxyConfig.requestBodyMaxBytes
      ? null
      : await readRequestBodyWithinLimit(request, proxyConfig.requestBodyMaxBytes);
  if (requestBodyBytes === null) {
    logChatOutcome("body_too_large", 413);
    return plainTextResponse(VISITOR_MESSAGES.request_too_large, 413);
  }

  /** @type {Record<string, unknown>} */
  let chatRequest;
  try {
    chatRequest = JSON.parse(new TextDecoder().decode(requestBodyBytes));
  } catch {
    logChatOutcome("invalid_json", 400);
    return jsonErrorResponse("Request body is not valid JSON.", "invalid_request_error", 400);
  }
  if (!chatRequest || typeof chatRequest !== "object" || Array.isArray(chatRequest) || !Array.isArray(chatRequest.messages)) {
    logChatOutcome("invalid_request", 400);
    return jsonErrorResponse("Request body must be a JSON object with a messages array.", "invalid_request_error", 400);
  }

  const requestedModel = chatRequest.model ?? proxyConfig.defaultModel;
  const modelPrice = typeof requestedModel === "string" ? proxyConfig.modelPrices.get(requestedModel) : undefined;
  if (!modelPrice) {
    logChatOutcome("model_not_allowed", 400);
    return jsonErrorResponse(
      `Model not available on the free demo. Allowed: ${[...proxyConfig.modelPrices.keys()].join(", ")}.`,
      "model_not_allowed",
      400,
    );
  }
  if (chatRequest.n !== undefined && chatRequest.n !== 1) {
    logChatOutcome("multiple_choices_not_allowed", 400);
    return jsonErrorResponse("Only n = 1 is allowed on the free demo.", "invalid_request_error", 400);
  }
  const unsupportedContentMessage = findUnsupportedRequestContent(chatRequest);
  if (unsupportedContentMessage) {
    logChatOutcome("unsupported_content", 400);
    return jsonErrorResponse(unsupportedContentMessage, "invalid_request_error", 400);
  }

  // max_tokens is clamped, not rejected: the runtime sends none, so a missing or larger
  // value becomes the cap. max_completion_tokens counts too, so it cannot bypass the cap.
  const requestedMaxTokens = chatRequest.max_tokens ?? chatRequest.max_completion_tokens;
  if (requestedMaxTokens !== undefined && (!Number.isSafeInteger(requestedMaxTokens) || Number(requestedMaxTokens) <= 0)) {
    logChatOutcome("invalid_max_tokens", 400);
    return jsonErrorResponse("max_tokens must be a positive integer.", "invalid_request_error", 400);
  }
  const effectiveMaxTokens = Math.min(Number(requestedMaxTokens ?? proxyConfig.maxTokensCap), proxyConfig.maxTokensCap);
  const isStreaming = chatRequest.stream === true;

  /** @type {Record<string, unknown>} */
  const upstreamChatRequest = {};
  for (const fieldName of UPSTREAM_ALLOWED_BODY_FIELDS) {
    if (chatRequest[fieldName] !== undefined) upstreamChatRequest[fieldName] = chatRequest[fieldName];
  }
  upstreamChatRequest.model = requestedModel;
  upstreamChatRequest.max_tokens = effectiveMaxTokens;
  if (isStreaming) {
    const clientStreamOptions = chatRequest.stream_options && typeof chatRequest.stream_options === "object" ? chatRequest.stream_options : {};
    upstreamChatRequest.stream_options = { ...clientStreamOptions, include_usage: true };
  }
  Object.assign(upstreamChatRequest, proxyConfig.reasoningControlFields);
  const upstreamRequestBody = JSON.stringify(upstreamChatRequest);

  // Worst case: every body byte is a prompt token (tokens are never shorter than a byte
  // in practice) and the reply uses all of max_tokens.
  const reservedMicroDollars = costInMicroDollars(
    new TextEncoder().encode(upstreamRequestBody).byteLength,
    effectiveMaxTokens,
    modelPrice,
  );
  /** @type {Record<string, unknown>} */
  const outcomeFields = { model: requestedModel, stream: isStreaming, reserved_microdollars: reservedMicroDollars };

  let reservation;
  try {
    reservation = await callBudget(env, "/reserve", { visitorIpHash, reservedMicroDollars });
  } catch (error) {
    logChatOutcome("budget_unavailable", 503, { ...outcomeFields, error_message: describeError(error) });
    return plainTextResponse(VISITOR_MESSAGES.budget_unavailable, 503);
  }
  if (!reservation.allowed) {
    const limitReason = /** @type {keyof typeof OVER_LIMIT_MESSAGES} */ (reservation.reason);
    logChatOutcome(limitReason, 429, outcomeFields);
    return plainTextResponse(OVER_LIMIT_MESSAGES[limitReason], 429, reservation.retryAfterSeconds);
  }
  const reservationId = /** @type {string} */ (reservation.reservationId);

  /**
   * @param {string | null} replyModel
   */
  const logModelMismatch = (replyModel) => {
    if (replyModel !== null && replyModel !== requestedModel) {
      logStructured({ event: "model_mismatch", requested_model: requestedModel, reply_model: replyModel });
    }
  };

  // Only these headers go upstream: never the visitor's Authorization or cookies. A
  // redirect is not followed (it would carry the key elsewhere); it counts as an error.
  // The body is a string, so a retry resends exactly the same bytes.
  const {
    upstreamResponse,
    upstreamErrorCode,
    upstreamAbortController,
    upstreamIdleTimer,
    upstreamAttemptCount,
    possiblyBilledFailedAttemptCount,
  } =
    await fetchUpstreamWithOneRetry(
      proxyConfig,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: isStreaming ? "text/event-stream" : "application/json",
          Authorization: `Bearer ${proxyConfig.otariApiKey}`,
        },
        body: upstreamRequestBody,
        redirect: "manual",
      },
      request.signal,
      (retryFields) => logStructured({ event: "upstream_retry", visitor_ip_hash: visitorIpHash, model: requestedModel, stream: isStreaming, ...retryFields }),
    );
  outcomeFields.upstream_attempts = upstreamAttemptCount;

  /**
   * One reservation covers every attempt and is reconciled once. A failed attempt that was
   * retried may still have been billed (same rule as isUnbilledUpstreamRefusal), so each
   * one adds the worst case on top of the last attempt's cost. That can put recorded spend
   * over a cap by up to one worst case per retry; the next reserve then refuses.
   * @param {number | null} lastAttemptMicroDollars null: unknown, the worst case stays charged
   */
  const reconcileAllAttempts = (lastAttemptMicroDollars) => {
    const failedAttemptsMicroDollars = possiblyBilledFailedAttemptCount * reservedMicroDollars;
    const totalMicroDollars =
      failedAttemptsMicroDollars === 0
        ? lastAttemptMicroDollars
        : (lastAttemptMicroDollars ?? reservedMicroDollars) + failedAttemptsMicroDollars;
    scheduleReconcile(env, executionContext, reservationId, totalMicroDollars);
    return totalMicroDollars;
  };

  if (upstreamResponse === null) {
    // The provider may have started work, so the worst case stays charged.
    reconcileAllAttempts(null);
    if (upstreamIdleTimer.hasTimedOut()) {
      logChatOutcome("upstream_timeout", 504, outcomeFields);
      return plainTextResponse(VISITOR_MESSAGES.upstream_timeout, 504);
    }
    logChatOutcome("upstream_unreachable", 502, outcomeFields);
    return plainTextResponse(VISITOR_MESSAGES.upstream_error, 502);
  }

  if (upstreamResponse.status < 200 || upstreamResponse.status > 299) {
    reconcileAllAttempts(isUnbilledUpstreamRefusal(upstreamResponse.status) ? 0 : null);
    const upstreamStatusFields = { ...outcomeFields, upstream_status: upstreamResponse.status, upstream_error_code: upstreamErrorCode };
    if (UPSTREAM_STATUSES_MEANING_SITE_MODEL_UNAVAILABLE.has(upstreamResponse.status)) {
      logChatOutcome("site_model_unavailable", 429, upstreamStatusFields);
      return plainTextResponse(OVER_LIMIT_MESSAGES.site_model_unavailable, 429);
    }
    if (upstreamResponse.status === 429) {
      logChatOutcome("upstream_busy", 429, upstreamStatusFields);
      return plainTextResponse(OVER_LIMIT_MESSAGES.upstream_busy, 429, 60);
    }
    logChatOutcome("upstream_error", 502, upstreamStatusFields);
    return plainTextResponse(VISITOR_MESSAGES.upstream_error, 502);
  }

  const responseHeaders = {
    "Content-Type": upstreamResponse.headers.get("Content-Type") ?? (isStreaming ? "text/event-stream" : "application/json"),
    "Cache-Control": "no-store",
  };

  if (!isStreaming || !upstreamResponse.body) {
    let upstreamResponseText;
    try {
      upstreamResponseText = await upstreamResponse.text();
    } catch {
      upstreamIdleTimer.stop();
      reconcileAllAttempts(null);
      const timedOut = upstreamIdleTimer.hasTimedOut();
      logChatOutcome(timedOut ? "upstream_timeout" : "upstream_body_error", timedOut ? 504 : 502, outcomeFields);
      return timedOut
        ? plainTextResponse(VISITOR_MESSAGES.upstream_timeout, 504)
        : plainTextResponse(VISITOR_MESSAGES.upstream_error, 502);
    }
    upstreamIdleTimer.stop();
    /** @type {{ usage?: unknown, model?: unknown } | null} */
    let parsedReply;
    try {
      parsedReply = isStreaming ? null : JSON.parse(upstreamResponseText);
    } catch {
      parsedReply = null;
    }
    const actualMicroDollars = costFromReportedUsage(parsedReply?.usage, modelPrice);
    const chargedMicroDollars = reconcileAllAttempts(actualMicroDollars);
    logModelMismatch(typeof parsedReply?.model === "string" ? parsedReply.model : null);
    logChatOutcome("completed", upstreamResponse.status, {
      ...outcomeFields,
      actual_microdollars: actualMicroDollars,
      charged_microdollars: chargedMicroDollars,
    });
    return new Response(upstreamResponseText, { status: upstreamResponse.status, headers: responseHeaders });
  }

  const upstreamReader = upstreamResponse.body.getReader();
  const sseMetadataReader = createSseMetadataReader();
  let streamFinished = false;
  /**
   * @param {string} outcome
   */
  const finishStream = (outcome) => {
    if (streamFinished) return;
    streamFinished = true;
    upstreamIdleTimer.stop();
    const { usage, replyModel } = sseMetadataReader.finish();
    const actualMicroDollars = costFromReportedUsage(usage, modelPrice);
    const chargedMicroDollars = reconcileAllAttempts(actualMicroDollars);
    logModelMismatch(replyModel);
    logChatOutcome(outcome, upstreamResponse.status, {
      ...outcomeFields,
      actual_microdollars: actualMicroDollars,
      charged_microdollars: chargedMicroDollars,
    });
  };

  const clientStream = new ReadableStream({
    async pull(streamController) {
      try {
        const { value, done } = await upstreamReader.read();
        if (done) {
          finishStream("completed");
          streamController.close();
          return;
        }
        upstreamIdleTimer.restart();
        sseMetadataReader.push(value);
        streamController.enqueue(value);
      } catch (error) {
        finishStream(upstreamIdleTimer.hasTimedOut() ? "upstream_timeout_mid_stream" : "upstream_stream_error");
        streamController.error(error);
      }
    },
    cancel(reason) {
      finishStream("client_cancelled");
      upstreamAbortController.abort();
      upstreamReader.cancel(reason).catch(() => {});
    },
  });
  return new Response(clientStream, { status: upstreamResponse.status, headers: responseHeaders });
}
/**
 * @param {Request} request
 * @param {Record<string, unknown>} env
 * @param {ExecutionContextLike} executionContext
 * @param {boolean} originAllowed
 * @returns {Promise<Response>}
 */
async function routeRequest(request, env, executionContext, originAllowed) {
  const pathname = new URL(request.url).pathname;
  const knownPaths = [CHAT_COMPLETIONS_PATH, MODELS_PATH, USAGE_PATH];

  if (request.method === "OPTIONS") {
    if (!originAllowed) return plainTextResponse(VISITOR_MESSAGES.origin_not_allowed, 403);
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  // A browser always sends Origin on cross-origin calls; one we don't list is refused on
  // every route. Requests without Origin (curl, monitoring) may read /usage and /v1/models.
  if (request.headers.has("Origin") && !originAllowed) {
    return plainTextResponse(VISITOR_MESSAGES.origin_not_allowed, 403);
  }
  if (!knownPaths.includes(pathname)) return jsonErrorResponse("Not found.", "not_found", 404);

  let proxyConfig;
  try {
    proxyConfig = readProxyConfig(env);
  } catch (error) {
    logStructured({ event: "config_error", error_message: describeError(error) });
    return jsonErrorResponse("The free demo proxy is not configured.", "proxy_not_configured", 500);
  }

  if (pathname === USAGE_PATH && request.method === "GET") {
    try {
      return new Response(JSON.stringify(await callBudget(env, USAGE_PATH)), {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    } catch (error) {
      logStructured({ event: "usage_unavailable", error_message: describeError(error) });
      return jsonErrorResponse("Usage is unavailable right now.", "budget_unavailable", 503);
    }
  }
  if (pathname === MODELS_PATH && request.method === "GET") {
    const modelIds = [proxyConfig.defaultModel, ...[...proxyConfig.modelPrices.keys()].filter((id) => id !== proxyConfig.defaultModel)];
    return new Response(
      JSON.stringify({ object: "list", data: modelIds.map((id) => ({ id, object: "model", owned_by: "tenderlens-proxy" })) }),
      { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
    );
  }
  if (pathname === CHAT_COMPLETIONS_PATH && request.method === "POST") {
    if (!originAllowed) return plainTextResponse(VISITOR_MESSAGES.origin_not_allowed, 403);
    const visitorIpHash = await hashVisitorIp(
      proxyConfig.ipHashSalt,
      visitorAddressForLimits(request.headers.get("CF-Connecting-IP") ?? "unknown"),
    );
    return handleChatCompletion(request, env, executionContext, proxyConfig, visitorIpHash);
  }
  return jsonErrorResponse("Method not allowed.", "method_not_allowed", 405);
}

export default {
  /**
   * @param {Request} request
   * @param {Record<string, unknown>} env
   * @param {ExecutionContextLike} executionContext
   */
  async fetch(request, env, executionContext) {
    const requestOrigin = request.headers.get("Origin");
    const originAllowed = requestOrigin !== null && readAllowedOrigins(env).has(requestOrigin);
    let response;
    try {
      response = await routeRequest(request, env, executionContext, originAllowed);
    } catch (error) {
      logStructured({ event: "internal_error", error_message: describeError(error) });
      response = jsonErrorResponse("The free demo proxy hit an internal error.", "internal_error", 500);
    }
    // CORS on every response, errors included. Unlisted origins get no Allow-Origin.
    response.headers.append("Vary", "Origin");
    if (originAllowed && requestOrigin) {
      response.headers.set("Access-Control-Allow-Origin", requestOrigin);
      response.headers.set("Access-Control-Expose-Headers", "Retry-After");
    }
    return response;
  },
};
