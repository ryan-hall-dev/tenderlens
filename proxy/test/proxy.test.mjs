// @ts-check
// The proxy Worker and its budget Durable Object, run in plain Node: a Map stands in for
// Durable Object storage and globalThis.fetch is mocked as the model provider. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import proxyWorker, { BudgetDurableObject, visitorAddressForLimits } from "../src/index.js";

const SERVER_KEY = "test-server-key-never-returned";
const IP_HASH_SALT = "test-salt";
const ALLOWED_ORIGIN = "http://127.0.0.1:8080";
const SUPPLIER_ORIGIN = "http://localhost:8081";
const VISITOR_IP = "203.0.113.77";
const DEFAULT_MODEL = "alibaba/qwen3-30b-a3b-instruct-2507";
const WORKER_URL = "http://localhost:8787";
const UPSTREAM_BASE_URL = "http://localhost:8790/v1";

function createMemoryStorage() {
  /** @type {Map<string, any>} */
  const entries = new Map();
  return {
    entries,
    /** @param {string} key */
    async get(key) {
      return structuredClone(entries.get(key));
    },
    /** @param {string} key @param {any} value */
    async put(key, value) {
      entries.set(key, structuredClone(value));
    },
    /** @param {string | string[]} keys */
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) entries.delete(key);
    },
    /** @param {{ prefix: string }} options */
    async list({ prefix }) {
      return new Map([...entries].filter(([key]) => key.startsWith(prefix)));
    },
  };
}

/**
 * Prices: 1 micro-dollar per prompt token and 2 per completion token, so a reply with
 * usage { prompt_tokens: p, completion_tokens: c } costs p + 2c micro-dollars.
 * @param {Record<string, unknown>} [varOverrides]
 */
function createTestEnvironment(varOverrides = {}) {
  const storage = createMemoryStorage();
  /** @type {Record<string, unknown>} */
  const env = {
    ALLOWED_ORIGINS: `${ALLOWED_ORIGIN},${SUPPLIER_ORIGIN},http://localhost:8082,http://localhost:8083,http://localhost:8084`,
    UPSTREAM_BASE_URL,
    DEFAULT_MODEL,
    ALLOWED_MODEL_PRICES: {
      [DEFAULT_MODEL]: { input_microdollars_per_million_tokens: 1_000_000, output_microdollars_per_million_tokens: 2_000_000 },
    },
    MAX_TOKENS_CAP: 100,
    REQUEST_BODY_MAX_BYTES: 2000,
    UPSTREAM_TIMEOUT_MS: 2000,
    DAILY_SPEND_CAP_MICRODOLLARS: 100_000,
    TOTAL_SPEND_CAP_MICRODOLLARS: 1_000_000,
    PER_VISITOR_DAILY_SPEND_CAP_MICRODOLLARS: 10_000,
    PER_VISITOR_HOURLY_REQUEST_LIMIT: 50,
    PER_VISITOR_DAILY_REQUEST_LIMIT: 100,
    SPEND_ALERT_PERCENT: 80,
    OTARI_API_KEY: SERVER_KEY,
    IP_HASH_SALT,
    ...varOverrides,
  };
  const budgetObject = new BudgetDurableObject({ storage }, env);
  env.BUDGET = {
    /** @param {string} name */
    idFromName: (name) => name,
    get: () => ({
      /** @param {string} url @param {RequestInit} [init] */
      fetch: (url, init) => budgetObject.fetch(new Request(url, init)),
    }),
  };
  /** @type {Promise<unknown>[]} */
  const pendingBackgroundWork = [];
  const executionContext = {
    /** @param {Promise<unknown>} promise */
    waitUntil: (promise) => pendingBackgroundWork.push(promise),
  };
  return {
    env,
    storage,
    /** @param {Request} request */
    callWorker: (request) => proxyWorker.fetch(request, env, executionContext),
    finishBackgroundWork: async () => {
      while (pendingBackgroundWork.length) await pendingBackgroundWork.shift();
    },
  };
}

/**
 * @param {Record<string, unknown>} [bodyFields]
 * @param {Record<string, string>} [extraHeaders]
 */
function chatRequest(bodyFields = {}, extraHeaders = {}) {
  return new Request(`${WORKER_URL}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ALLOWED_ORIGIN, "CF-Connecting-IP": VISITOR_IP, ...extraHeaders },
    body: JSON.stringify({ model: DEFAULT_MODEL, messages: [{ role: "user", content: "hi" }], ...bodyFields }),
  });
}

/**
 * @param {Record<string, string>} [headers]
 */
function usageRequest(headers = {}) {
  return new Request(`${WORKER_URL}/usage`, { headers });
}

/**
 * @param {{ prompt_tokens: number, completion_tokens: number }} usage
 */
function nonStreamingReply(usage) {
  return new Response(
    JSON.stringify({ id: "x", object: "chat.completion", model: DEFAULT_MODEL, choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage }),
    { status: 200, headers: { "Content-Type": "application/json", "Set-Cookie": "upstream=secret" } },
  );
}

/**
 * Mock the model provider. Records every call and answers with `answer(url, init)`.
 * @param {import("node:test").TestContext} testContext
 * @param {(url: string, init: RequestInit) => Response | Promise<Response>} answer
 */
function mockUpstream(testContext, answer) {
  /** @type {{ url: string, headers: Headers, body: any, redirect: RequestRedirect | undefined }[]} */
  const upstreamCalls = [];
  testContext.mock.method(globalThis, "fetch", async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
    upstreamCalls.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)), redirect: init.redirect });
    return answer(url, init);
  });
  return upstreamCalls;
}

/**
 * @param {import("node:test").TestContext} testContext
 */
function captureLogs(testContext) {
  const logMock = testContext.mock.method(console, "log", () => {});
  return () => logMock.mock.calls.map((call) => String(call.arguments[0]));
}

/**
 * Worst-case reservation at the test prices: body bytes + 2 x MAX_TOKENS_CAP (100).
 * @param {unknown} upstreamBody
 */
function worstCaseFor(upstreamBody) {
  return new TextEncoder().encode(JSON.stringify(upstreamBody)).byteLength + 2 * 100;
}

/**
 * @param {ReturnType<typeof createTestEnvironment>} testEnvironment
 */
async function readUsage(testEnvironment) {
  await testEnvironment.finishBackgroundWork();
  return (await testEnvironment.callWorker(usageRequest())).json();
}

test("preflight from an allowed origin gets CORS headers; an unlisted origin gets 403 without them", async () => {
  const testEnvironment = createTestEnvironment();
  const allowedPreflight = await testEnvironment.callWorker(
    new Request(`${WORKER_URL}/v1/chat/completions`, { method: "OPTIONS", headers: { Origin: SUPPLIER_ORIGIN, "Access-Control-Request-Method": "POST" } }),
  );
  assert.equal(allowedPreflight.status, 204);
  assert.equal(allowedPreflight.headers.get("Access-Control-Allow-Origin"), SUPPLIER_ORIGIN);
  assert.match(allowedPreflight.headers.get("Access-Control-Allow-Methods") ?? "", /POST/);
  assert.equal(allowedPreflight.headers.get("Access-Control-Allow-Headers"), "Content-Type");
  assert.match(allowedPreflight.headers.get("Vary") ?? "", /Origin/);

  const deniedPreflight = await testEnvironment.callWorker(
    new Request(`${WORKER_URL}/v1/chat/completions`, { method: "OPTIONS", headers: { Origin: "https://evil.example" } }),
  );
  assert.equal(deniedPreflight.status, 403);
  assert.equal(deniedPreflight.headers.get("Access-Control-Allow-Origin"), null);
});

test("chat from an unlisted or missing Origin is refused with 403 and never reaches the provider", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  const unlistedOrigin = await testEnvironment.callWorker(chatRequest({}, { Origin: "https://evil.example" }));
  assert.equal(unlistedOrigin.status, 403);
  assert.equal(unlistedOrigin.headers.get("Access-Control-Allow-Origin"), null);
  assert.match(unlistedOrigin.headers.get("Content-Type") ?? "", /^text\/plain/);

  const noOriginRequest = chatRequest();
  noOriginRequest.headers.delete("Origin");
  assert.equal((await testEnvironment.callWorker(noOriginRequest)).status, 403);
  assert.equal(upstreamCalls.length, 0);
});

test("a model outside the allow-list gets 400 with CORS headers; a missing model uses the default", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  const deniedModel = await testEnvironment.callWorker(chatRequest({ model: "openai/gpt-5-pro" }));
  assert.equal(deniedModel.status, 400);
  assert.equal(deniedModel.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.equal((await deniedModel.json()).error.type, "model_not_allowed");
  assert.equal(upstreamCalls.length, 0);

  const defaultModel = await testEnvironment.callWorker(chatRequest({ model: undefined }));
  assert.equal(defaultModel.status, 200);
  assert.equal(upstreamCalls[0].body.model, DEFAULT_MODEL);
});

test("bodies over the byte cap get 413, by Content-Length or by streamed size", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  const oversizedContent = "x".repeat(2500);
  const declaredTooLarge = await testEnvironment.callWorker(chatRequest({ messages: [{ role: "user", content: oversizedContent }] }));
  assert.equal(declaredTooLarge.status, 413);
  assert.equal(declaredTooLarge.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.match(declaredTooLarge.headers.get("Content-Type") ?? "", /^text\/plain/);

  const chunkedBody = new ReadableStream({
    start(streamController) {
      streamController.enqueue(new TextEncoder().encode(`{"messages":[{"role":"user","content":"${oversizedContent}"}]}`));
      streamController.close();
    },
  });
  const streamedTooLarge = await testEnvironment.callWorker(
    new Request(`${WORKER_URL}/v1/chat/completions`, {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN },
      body: chunkedBody,
      // @ts-expect-error Node needs duplex for a streamed request body.
      duplex: "half",
    }),
  );
  assert.equal(streamedTooLarge.status, 413);
  assert.equal(upstreamCalls.length, 0);
});

test("max_tokens is clamped to the cap, filled in when missing, and max_completion_tokens cannot bypass it", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  await testEnvironment.callWorker(chatRequest({ max_tokens: 5000 }));
  await testEnvironment.callWorker(chatRequest());
  await testEnvironment.callWorker(chatRequest({ max_tokens: 40 }));
  await testEnvironment.callWorker(chatRequest({ max_completion_tokens: 99999 }));
  assert.deepEqual(upstreamCalls.map((call) => call.body.max_tokens), [100, 100, 40, 100]);
  assert.equal("max_completion_tokens" in upstreamCalls[3].body, false);

  const invalidMaxTokens = await testEnvironment.callWorker(chatRequest({ max_tokens: -1 }));
  assert.equal(invalidMaxTokens.status, 400);
  assert.equal((await testEnvironment.callWorker(chatRequest({ n: 3 }))).status, 400);
  assert.equal(upstreamCalls.length, 4);
});

test("the server key goes upstream; the visitor's Authorization and cookies do not, and the key never comes back", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(
    chatRequest({}, { Authorization: "Bearer visitor-key", Cookie: "byok=visitor-key", "X-Custom": "1" }),
  );
  assert.equal(response.status, 200);
  assert.equal(upstreamCalls[0].url, `${UPSTREAM_BASE_URL}/chat/completions`);
  assert.equal(upstreamCalls[0].headers.get("Authorization"), `Bearer ${SERVER_KEY}`);
  assert.equal(upstreamCalls[0].headers.get("Cookie"), null);
  assert.equal(upstreamCalls[0].headers.get("X-Custom"), null);
  assert.equal(JSON.stringify(upstreamCalls[0].body).includes("visitor-key"), false);

  const responseText = await response.text();
  assert.equal(responseText.includes(SERVER_KEY), false);
  assert.equal([...response.headers].some(([, value]) => value.includes(SERVER_KEY)), false);
  assert.equal(response.headers.get("Set-Cookie"), null);
});

test("a non-streaming reply passes through and the spend is reconciled to the reported usage", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 10, completion_tokens: 5 }));
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.equal((await response.json()).choices[0].message.content, "ok");
  const usage = await readUsage(testEnvironment);
  assert.equal(usage.today.spent_microdollars, 20);
  assert.equal(usage.total.spent_microdollars, 20);
  assert.equal([...testEnvironment.storage.entries.keys()].some((key) => key.startsWith("reservation:")), false);
});

test("a streaming reply passes through byte for byte, include_usage is forced, and the final usage reconciles", async (testContext) => {
  captureLogs(testContext);
  const sseText =
    'data: {"choices":[{"index":0,"delta":{"content":"Hel"}}]}\n\n' +
    'data: {"choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n' +
    'data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":7,"total_tokens":37}}\n\n' +
    "data: [DONE]\n\n";
  const sseBytes = new TextEncoder().encode(sseText);
  const upstreamCalls = mockUpstream(testContext, () => {
    // Split mid-line so the usage reader has to stitch chunks together.
    const chunkBoundaries = [0, 17, 90, 150, sseBytes.length];
    return new Response(
      new ReadableStream({
        start(streamController) {
          for (let index = 1; index < chunkBoundaries.length; index += 1) {
            streamController.enqueue(sseBytes.slice(chunkBoundaries[index - 1], chunkBoundaries[index]));
          }
          streamController.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest({ stream: true, stream_options: { include_usage: false } }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "text/event-stream");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.deepEqual(upstreamCalls[0].body.stream_options, { include_usage: true });
  assert.equal(upstreamCalls[0].headers.get("Accept"), "text/event-stream");
  assert.equal(await response.text(), sseText);
  const usage = await readUsage(testEnvironment);
  assert.equal(usage.today.spent_microdollars, 30 + 2 * 7);
});

test("a stream the visitor cancels keeps the worst-case reservation charged", async (testContext) => {
  captureLogs(testContext);
  let upstreamCancelled = false;
  const upstreamCalls = mockUpstream(
    testContext,
    () =>
      new Response(
        new ReadableStream({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
          },
          cancel() {
            upstreamCancelled = true;
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest({ stream: true }));
  const responseReader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
  await responseReader.read();
  await responseReader.cancel();
  const usage = await readUsage(testEnvironment);
  assert.equal(usage.today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
  assert.equal(upstreamCancelled, true);
});

test("an upstream that does not answer in time gets a plain-text 504 with CORS headers", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(
    testContext,
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
  const testEnvironment = createTestEnvironment({ UPSTREAM_TIMEOUT_MS: 30 });
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 504);
  assert.equal(upstreamCalls.length, 1, "a timeout uses the whole header deadline, so there is no time left to retry");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.match(await response.text(), /did not answer in time/);
  assert.ok((await readUsage(testEnvironment)).today.spent_microdollars > 0, "unknown usage stays charged at worst case");
});

test("an upstream 5xx becomes a plain-text 502 without its body, and the worst case stays charged", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => new Response(`{"error":"bad key ${SERVER_KEY}"}`, { status: 500 }));
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.equal((await response.text()).includes(SERVER_KEY), false);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
});

/**
 * The per-visitor request counters the budget object keeps for VISITOR_IP.
 * @param {ReturnType<typeof createTestEnvironment>} testEnvironment
 */
function visitorCounters(testEnvironment) {
  const visitorEntries = [...testEnvironment.storage.entries].filter(([key]) => key.startsWith("visitor:"));
  assert.equal(visitorEntries.length, 1);
  return visitorEntries[0][1];
}

for (const transientStatus of [502, 503, 504]) {
  test(`an upstream ${transientStatus} is retried once; the visitor gets the 200, counted once, charged usage plus one worst case`, async (testContext) => {
    const readLogs = captureLogs(testContext);
    const upstreamCalls = mockUpstream(testContext, () =>
      upstreamCalls.length === 1
        ? new Response(JSON.stringify({ code: "all_providers_failed", detail: `key ${SERVER_KEY}` }), { status: transientStatus })
        : nonStreamingReply({ prompt_tokens: 10, completion_tokens: 5 }),
    );
    const testEnvironment = createTestEnvironment();
    const response = await testEnvironment.callWorker(
      chatRequest({ messages: [{ role: "user", content: "secret prompt words" }] }),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).choices[0].message.content, "ok");
    assert.equal(upstreamCalls.length, 2);
    assert.deepEqual(upstreamCalls[1].body, upstreamCalls[0].body, "the retry resends the same body");
    assert.equal(upstreamCalls[1].headers.get("Authorization"), `Bearer ${SERVER_KEY}`);

    // The failed attempt may have been billed (same rule as an unretried 5xx), so it stays
    // charged at the worst case on top of the successful attempt's usage.
    const expectedChargeMicroDollars = 20 + worstCaseFor(upstreamCalls[0].body);
    const usage = await readUsage(testEnvironment);
    assert.equal(usage.today.spent_microdollars, expectedChargeMicroDollars);
    assert.equal(usage.total.spent_microdollars, expectedChargeMicroDollars);
    assert.equal([...testEnvironment.storage.entries.keys()].some((key) => key.startsWith("reservation:")), false);
    assert.equal(visitorCounters(testEnvironment).hourCount, 1, "the retry is not a visitor request");
    assert.equal(visitorCounters(testEnvironment).daySpentMicroDollars, expectedChargeMicroDollars);

    const logEvents = readLogs().map((line) => JSON.parse(line));
    const retryEvents = logEvents.filter((logEvent) => logEvent.event === "upstream_retry");
    assert.equal(retryEvents.length, 1);
    assert.equal(retryEvents[0].failure, "upstream_status");
    assert.equal(retryEvents[0].upstream_status, transientStatus);
    assert.equal(retryEvents[0].upstream_error_code, "all_providers_failed");
    assert.ok(retryEvents[0].backoff_ms >= 300 && retryEvents[0].backoff_ms < 800);
    const chatEvent = logEvents.find((logEvent) => logEvent.event === "chat_completion");
    assert.equal(chatEvent.outcome, "completed");
    assert.equal(chatEvent.upstream_attempts, 2);
    assert.equal(chatEvent.actual_microdollars, 20);
    assert.equal(chatEvent.charged_microdollars, expectedChargeMicroDollars);
    const allLogs = readLogs().join("\n");
    for (const forbiddenText of [VISITOR_IP, SERVER_KEY, "secret prompt words"]) {
      assert.equal(allLogs.includes(forbiddenText), false, `logs must not contain ${forbiddenText}`);
    }
  });
}

test("two upstream 502s in a row give the visitor one plain-text 502 and charge the worst case for each attempt", async (testContext) => {
  const readLogs = captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => new Response('{"error":"bad gateway"}', { status: 502 }));
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 502);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.match(await response.text(), /provider returned an error/);
  assert.equal(upstreamCalls.length, 2, "one retry only");
  const usage = await readUsage(testEnvironment);
  assert.equal(usage.today.spent_microdollars, 2 * worstCaseFor(upstreamCalls[0].body));
  assert.equal(usage.total.spent_microdollars, 2 * worstCaseFor(upstreamCalls[0].body));
  assert.equal(visitorCounters(testEnvironment).hourCount, 1);
  const chatEvent = readLogs().map((line) => JSON.parse(line)).find((logEvent) => logEvent.event === "chat_completion");
  assert.equal(chatEvent.outcome, "upstream_error");
  assert.equal(chatEvent.upstream_status, 502);
  assert.equal(chatEvent.upstream_attempts, 2);
});

for (const { upstreamStatus, expectedVisitorStatus } of [
  { upstreamStatus: 429, expectedVisitorStatus: 429 },
  { upstreamStatus: 400, expectedVisitorStatus: 502 },
  { upstreamStatus: 500, expectedVisitorStatus: 502 },
]) {
  test(`an upstream ${upstreamStatus} is not retried`, async (testContext) => {
    const readLogs = captureLogs(testContext);
    const upstreamCalls = mockUpstream(testContext, () => new Response("no", { status: upstreamStatus }));
    const testEnvironment = createTestEnvironment();
    assert.equal((await testEnvironment.callWorker(chatRequest())).status, expectedVisitorStatus);
    assert.equal(upstreamCalls.length, 1);
    assert.equal(readLogs().some((line) => line.includes('"upstream_retry"')), false);
  });
}

test("a network error before any response is retried once; charged the 200 reply's usage plus one worst case", async (testContext) => {
  const readLogs = captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => {
    if (upstreamCalls.length === 1) throw new TypeError("fetch failed");
    return nonStreamingReply({ prompt_tokens: 10, completion_tokens: 5 });
  });
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 200);
  assert.equal(upstreamCalls.length, 2);
  // A network error may come after the provider got the request, so (as without a retry)
  // the failed attempt stays charged at the worst case.
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, 20 + worstCaseFor(upstreamCalls[0].body));
  assert.equal(visitorCounters(testEnvironment).hourCount, 1);
  const retryEvent = readLogs().map((line) => JSON.parse(line)).find((logEvent) => logEvent.event === "upstream_retry");
  assert.equal(retryEvent.failure, "unreachable");
  assert.equal(retryEvent.upstream_status, null);
});

test("two network errors give one plain-text 502 and the worst case charged for each attempt", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => {
    throw new TypeError("fetch failed");
  });
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 502);
  assert.equal(upstreamCalls.length, 2);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, 2 * worstCaseFor(upstreamCalls[0].body));
});

test("a 502 retried into an unbilled 400 refusal charges only the failed attempt's worst case", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () =>
    new Response('{"error":"no"}', { status: upstreamCalls.length === 1 ? 502 : 400 }),
  );
  const testEnvironment = createTestEnvironment();
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 502);
  assert.equal(upstreamCalls.length, 2);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
});

for (const { visitorLeaves, leavesWhen } of [
  { visitorLeaves: "before the backoff", leavesWhen: "with_the_502" },
  { visitorLeaves: "during the backoff", leavesWhen: "after_100_ms" },
]) {
  test(`no retry when the visitor has gone ${visitorLeaves}`, async (testContext) => {
    const readLogs = captureLogs(testContext);
    const visitorAbortController = new AbortController();
    const upstreamCalls = mockUpstream(testContext, () => {
      if (leavesWhen === "with_the_502") visitorAbortController.abort();
      else setTimeout(() => visitorAbortController.abort(), 100);
      return new Response("bad gateway", { status: 502 });
    });
    const testEnvironment = createTestEnvironment();
    const request = chatRequest();
    const response = await testEnvironment.callWorker(new Request(request, { signal: visitorAbortController.signal }));
    assert.equal(response.status, 502);
    assert.equal(upstreamCalls.length, 1);
    assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
    const retryEvents = readLogs().map((line) => JSON.parse(line)).filter((logEvent) => logEvent.event === "upstream_retry");
    if (leavesWhen === "with_the_502") assert.equal(retryEvents.length, 0);
    else assert.equal(retryEvents.at(-1).retry_skipped, "client_gone");
  });
}

test("a stream that breaks after bytes reached the visitor is not retried", async (testContext) => {
  const readLogs = captureLogs(testContext);
  const upstreamCalls = mockUpstream(
    testContext,
    () =>
      new Response(
        new ReadableStream({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
          },
          pull(streamController) {
            streamController.error(new TypeError("connection reset"));
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest({ stream: true }));
  assert.equal(response.status, 200);
  await assert.rejects(response.text());
  assert.equal(upstreamCalls.length, 1);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
  assert.equal(readLogs().some((line) => line.includes('"upstream_retry"')), false);
  assert.ok(readLogs().some((line) => line.includes('"outcome":"upstream_stream_error"')));
});

test("a retry shares the first attempt's header deadline instead of getting a fresh one", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, (_url, init) => {
    if (upstreamCalls.length === 1) return new Response("bad gateway", { status: 502 });
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  });
  const upstreamTimeoutMs = 2000;
  const testEnvironment = createTestEnvironment({ UPSTREAM_TIMEOUT_MS: upstreamTimeoutMs });
  const requestStartMs = Date.now();
  const response = await testEnvironment.callWorker(chatRequest());
  const requestDurationMs = Date.now() - requestStartMs;
  assert.equal(response.status, 504);
  assert.equal(upstreamCalls.length, 2);
  assert.ok(requestDurationMs < upstreamTimeoutMs + 250, `took ${requestDurationMs} ms, deadline ${upstreamTimeoutMs} ms`);
});

test("an upstream 4xx refusal becomes 502 and the reservation is released to 0", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => new Response('{"error":"context too long"}', { status: 400 }));
  const testEnvironment = createTestEnvironment();
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 502);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, 0);
});

test("upstream redirects are not followed: 3xx becomes 502 and the worst case stays charged", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(
    testContext,
    () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/v1/chat/completions" } }),
  );
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(upstreamCalls[0].redirect, "manual");
  assert.equal(upstreamCalls.length, 1);
  assert.equal(response.status, 502);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
});

test("an upstream 429 (provider rate limit) becomes a plain-text 'busy' 429 with Retry-After", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => new Response("slow down", { status: 429 }));
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 429);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.match(await response.text(), /busy.*add your own key/);
});

for (const { upstreamStatus, upstreamBody, expectedCode } of [
  {
    upstreamStatus: 424,
    upstreamBody: { code: "provider_not_configured", detail: "See https://otari.ai/org/org_secret123/providers" },
    expectedCode: "provider_not_configured",
  },
  {
    upstreamStatus: 402,
    upstreamBody: { error: { code: "insufficient_funds", message: "Top up at https://otari.ai/org/org_secret123/billing" } },
    expectedCode: "insufficient_funds",
  },
  { upstreamStatus: 401, upstreamBody: { error: { message: "bad key" } }, expectedCode: null },
  { upstreamStatus: 403, upstreamBody: "not json", expectedCode: null },
  { upstreamStatus: 404, upstreamBody: { code: "has spaces / not a code" }, expectedCode: null },
]) {
  test(`an upstream ${upstreamStatus} says the site-paid model is unavailable (plain-text 429), releases the spend and logs only the code`, async (testContext) => {
    const readLogs = captureLogs(testContext);
    mockUpstream(
      testContext,
      () => new Response(typeof upstreamBody === "string" ? upstreamBody : JSON.stringify(upstreamBody), { status: upstreamStatus }),
    );
    const testEnvironment = createTestEnvironment();
    const response = await testEnvironment.callWorker(chatRequest());
    assert.equal(response.status, 429);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
    assert.equal(response.headers.get("Retry-After"), null);
    const responseText = await response.text();
    assert.equal(responseText, "The free site-paid AI model is currently unavailable. Use your own key in AI model settings.");
    assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, 0);

    const allLogs = readLogs().join("\n");
    assert.equal(allLogs.includes("org_secret123"), false, "no upstream detail or URL in logs");
    assert.equal(allLogs.includes("otari.ai"), false);
    const chatEvent = readLogs().map((line) => JSON.parse(line)).find((logEvent) => logEvent.event === "chat_completion");
    assert.equal(chatEvent.outcome, "site_model_unavailable");
    assert.equal(chatEvent.upstream_status, upstreamStatus);
    assert.equal(chatEvent.upstream_error_code, expectedCode);
  });
}

test("the daily cap returns a plain-text 429 asking for the visitor's own key, with CORS headers", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 150, completion_tokens: 50 }));
  // Spent 250 after the first call; the next call's worst case (~ 120 bytes + 200) passes 500.
  const testEnvironment = createTestEnvironment({ DAILY_SPEND_CAP_MICRODOLLARS: 500 });
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 200);
  await testEnvironment.finishBackgroundWork();
  const overCap = await testEnvironment.callWorker(chatRequest());
  assert.equal(overCap.status, 429);
  assert.match(overCap.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.equal(overCap.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.ok(Number(overCap.headers.get("Retry-After")) > 0);
  assert.equal(await overCap.text(), "Free demo budget used up today. Add your own key in AI model settings.");
  assert.equal(upstreamCalls.length, 1);
});

test("the total cap returns its own plain-text 429", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 150, completion_tokens: 50 }));
  const testEnvironment = createTestEnvironment({ TOTAL_SPEND_CAP_MICRODOLLARS: 500 });
  await testEnvironment.callWorker(chatRequest());
  await testEnvironment.finishBackgroundWork();
  const overCap = await testEnvironment.callWorker(chatRequest());
  assert.equal(overCap.status, 429);
  assert.equal(await overCap.text(), "Free demo budget used up. Add your own key in AI model settings.");
  assert.equal(overCap.headers.get("Retry-After"), null, "the total cap does not reset, so no Retry-After");
});

test("the daily spend resets at the next UTC day while the total keeps counting", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 150, completion_tokens: 50 }));
  testContext.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T23:59:00Z") });
  const testEnvironment = createTestEnvironment({ DAILY_SPEND_CAP_MICRODOLLARS: 500 });
  await testEnvironment.callWorker(chatRequest());
  await testEnvironment.finishBackgroundWork();
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 429);

  testContext.mock.timers.setTime(Date.parse("2026-12-11T00:01:00Z"));
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 200);
  const usage = await readUsage(testEnvironment);
  assert.equal(usage.date_utc, "2026-12-11");
  assert.equal(usage.today.spent_microdollars, 250);
  assert.equal(usage.total.spent_microdollars, 500);
});

test("per-visitor hourly and daily limits apply per hashed IP", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const hourlyEnvironment = createTestEnvironment({ PER_VISITOR_HOURLY_REQUEST_LIMIT: 2 });
  assert.equal((await hourlyEnvironment.callWorker(chatRequest())).status, 200);
  assert.equal((await hourlyEnvironment.callWorker(chatRequest())).status, 200);
  const overHourly = await hourlyEnvironment.callWorker(chatRequest());
  assert.equal(overHourly.status, 429);
  assert.match(overHourly.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.match(await overHourly.text(), /hourly limit/);
  assert.equal((await hourlyEnvironment.callWorker(chatRequest({}, { "CF-Connecting-IP": "198.51.100.9" }))).status, 200);

  const dailyEnvironment = createTestEnvironment({ PER_VISITOR_DAILY_REQUEST_LIMIT: 1 });
  assert.equal((await dailyEnvironment.callWorker(chatRequest())).status, 200);
  const overDaily = await dailyEnvironment.callWorker(chatRequest());
  assert.equal(overDaily.status, 429);
  assert.match(await overDaily.text(), /daily limit/);
});

test("GET /usage reports today's and total spend against the caps, with CORS and no visitor data", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 10, completion_tokens: 5 }));
  const testEnvironment = createTestEnvironment();
  await testEnvironment.callWorker(chatRequest());
  await testEnvironment.finishBackgroundWork();
  const response = await testEnvironment.callWorker(usageRequest({ Origin: SUPPLIER_ORIGIN }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), SUPPLIER_ORIGIN);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const usage = await response.json();
  assert.deepEqual(Object.keys(usage).sort(), ["budget_available", "date_utc", "today", "total"]);
  assert.deepEqual(usage.today, { spent_microdollars: 20, cap_microdollars: 100_000 });
  assert.deepEqual(usage.total, { spent_microdollars: 20, cap_microdollars: 1_000_000 });
  assert.equal(usage.budget_available, true);
  assert.equal((await testEnvironment.callWorker(usageRequest({ Origin: "https://evil.example" }))).status, 403);
});

test("GET /v1/models lists only the allow-listed models, default first", async () => {
  const testEnvironment = createTestEnvironment();
  const response = await testEnvironment.callWorker(new Request(`${WORKER_URL}/v1/models`, { headers: { Origin: ALLOWED_ORIGIN } }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.deepEqual((await response.json()).data.map((/** @type {{ id: string }} */ model) => model.id), [DEFAULT_MODEL]);
});

test("unknown paths get 404 and wrong methods 405, both with CORS headers", async () => {
  const testEnvironment = createTestEnvironment();
  const notFound = await testEnvironment.callWorker(new Request(`${WORKER_URL}/nope`, { headers: { Origin: ALLOWED_ORIGIN } }));
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  const wrongMethod = await testEnvironment.callWorker(new Request(`${WORKER_URL}/v1/chat/completions`, { headers: { Origin: ALLOWED_ORIGIN } }));
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
});

test("a missing secret fails loudly with 500, naming the variable but not leaking values", async (testContext) => {
  const readLogs = captureLogs(testContext);
  const testEnvironment = createTestEnvironment({ OTARI_API_KEY: undefined });
  const response = await testEnvironment.callWorker(chatRequest());
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.equal((await response.json()).error.type, "proxy_not_configured");
  const logs = readLogs().join("\n");
  assert.match(logs, /OTARI_API_KEY/);
  assert.equal(logs.includes(IP_HASH_SALT), false);
});

test("daily spend crossing the alert threshold logs one spend_alert line", async (testContext) => {
  const readLogs = captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 400, completion_tokens: 200 }));
  const testEnvironment = createTestEnvironment({ DAILY_SPEND_CAP_MICRODOLLARS: 1000 });
  await testEnvironment.callWorker(chatRequest());
  await testEnvironment.finishBackgroundWork();
  const spendAlerts = readLogs()
    .map((line) => JSON.parse(line))
    .filter((logEvent) => logEvent.event === "spend_alert");
  assert.equal(spendAlerts.length, 1);
  assert.equal(spendAlerts[0].cap_scope, "daily");
  assert.equal(spendAlerts[0].spent_microdollars, 800);
});

test("logs carry a salted IP hash only: no raw IP, no key, no prompt or reply text", async (testContext) => {
  const readLogs = captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment({ PER_VISITOR_HOURLY_REQUEST_LIMIT: 1 });
  await testEnvironment.callWorker(chatRequest({ messages: [{ role: "user", content: "secret prompt words" }] }));
  await testEnvironment.callWorker(chatRequest());
  await testEnvironment.finishBackgroundWork();
  const logLines = readLogs();
  assert.ok(logLines.length >= 2);
  const allLogs = logLines.join("\n");
  for (const forbiddenText of [VISITOR_IP, SERVER_KEY, IP_HASH_SALT, "secret prompt words", '"ok"']) {
    assert.equal(allLogs.includes(forbiddenText), false, `logs must not contain ${forbiddenText}`);
  }
  const chatEvents = logLines.map((line) => JSON.parse(line)).filter((logEvent) => logEvent.event === "chat_completion");
  assert.match(chatEvents[0].visitor_ip_hash, /^[0-9a-f]{32}$/);
  assert.deepEqual(chatEvents.map((logEvent) => logEvent.outcome), ["completed", "visitor_hourly_limit"]);
});

test("only allow-listed body fields go upstream; unknown fields are stripped", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  const toolDefinition = { type: "function", function: { name: "quote_items", parameters: { type: "object" } } };
  const response = await testEnvironment.callWorker(
    chatRequest({
      tools: [toolDefinition],
      tool_choice: "auto",
      temperature: 0,
      n: 1,
      user: "visitor@example.com",
      logit_bias: { 50256: 100 },
      metadata: { a: 1 },
      store: true,
      reasoning_effort: "high",
      web_search_options: {},
      max_completion_tokens: 50,
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(upstreamCalls[0].body).sort(), ["max_tokens", "messages", "model", "temperature", "tool_choice", "tools"]);
  assert.equal(upstreamCalls[0].body.max_tokens, 50);
  assert.deepEqual(upstreamCalls[0].body.tools, [toolDefinition]);
});

test("the runtime's own request shape (llm.js: model, messages, stream, tools, tool_choice) passes unchanged", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(
    testContext,
    () => new Response('data: {"model":"alibaba/qwen3-30b-a3b-instruct-2507","choices":[]}\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } }),
  );
  const testEnvironment = createTestEnvironment();
  const runtimeMessages = [
    { role: "system", content: "You are TenderLens." },
    { role: "user", content: "check" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "quote_items", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "{}" },
  ];
  const runtimeTools = [{ type: "function", function: { name: "quote_items", description: "d", parameters: { type: "object" } } }];
  const response = await testEnvironment.callWorker(
    chatRequest({ messages: runtimeMessages, stream: true, tools: runtimeTools, tool_choice: "auto" }),
  );
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(upstreamCalls[0].body, {
    model: DEFAULT_MODEL,
    messages: runtimeMessages,
    stream: true,
    tools: runtimeTools,
    tool_choice: "auto",
    max_tokens: 100,
    stream_options: { include_usage: true },
  });
});

test("non-function tools and non-text content parts get 400", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment();
  const webSearchTool = await testEnvironment.callWorker(chatRequest({ tools: [{ type: "web_search" }] }));
  assert.equal(webSearchTool.status, 400);
  const imagePart = await testEnvironment.callWorker(
    chatRequest({ messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "image_url", image_url: { url: "https://x" } }] }] }),
  );
  assert.equal(imagePart.status, 400);
  const textParts = await testEnvironment.callWorker(chatRequest({ messages: [{ role: "user", content: [{ type: "text", text: "a" }] }] }));
  assert.equal(textParts.status, 200);
  assert.equal(upstreamCalls.length, 1);
});

test("UPSTREAM_REASONING_CONTROL_FIELDS is off by default and, when set, overrides the client's fields", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  await createTestEnvironment({ UPSTREAM_REASONING_CONTROL_FIELDS: "" }).callWorker(chatRequest());
  await createTestEnvironment({ UPSTREAM_REASONING_CONTROL_FIELDS: '{"reasoning_effort":"low"}' }).callWorker(chatRequest());
  assert.equal("reasoning_effort" in upstreamCalls[0].body, false);
  assert.equal(upstreamCalls[1].body.reasoning_effort, "low");
});

test("a reply whose model differs from the requested one logs model_mismatch", async (testContext) => {
  const readLogs = captureLogs(testContext);
  mockUpstream(
    testContext,
    () => new Response(JSON.stringify({ model: "alibaba/qwen-max", choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 }),
  );
  await createTestEnvironment().callWorker(chatRequest());
  const mismatchEvents = readLogs().map((line) => JSON.parse(line)).filter((logEvent) => logEvent.event === "model_mismatch");
  assert.deepEqual(mismatchEvents, [{ event: "model_mismatch", requested_model: DEFAULT_MODEL, reply_model: "alibaba/qwen-max" }]);
});

test("a plain-http upstream that is not loopback is refused as misconfiguration", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const response = await createTestEnvironment({ UPSTREAM_BASE_URL: "http://api.otari.ai/api/v1" }).callWorker(chatRequest());
  assert.equal(response.status, 500);
  assert.equal(upstreamCalls.length, 0);
});

test("a 2xx reply without usage keeps the worst case charged", async (testContext) => {
  captureLogs(testContext);
  const upstreamCalls = mockUpstream(testContext, () => new Response(JSON.stringify({ choices: [] }), { status: 200 }));
  const testEnvironment = createTestEnvironment();
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 200);
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
});

test("a stream that goes idle mid-way is cut and the worst case stays charged", async (testContext) => {
  const readLogs = captureLogs(testContext);
  const upstreamCalls = mockUpstream(
    testContext,
    (_url, init) =>
      new Response(
        new ReadableStream({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
            init.signal?.addEventListener("abort", () => streamController.error(init.signal?.reason));
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const testEnvironment = createTestEnvironment({ UPSTREAM_TIMEOUT_MS: 30 });
  const response = await testEnvironment.callWorker(chatRequest({ stream: true }));
  assert.equal(response.status, 200);
  await assert.rejects(response.text());
  assert.equal((await readUsage(testEnvironment)).today.spent_microdollars, worstCaseFor(upstreamCalls[0].body));
  assert.ok(readLogs().some((line) => line.includes('"outcome":"upstream_timeout_mid_stream"')));
});

test("a reservation made on day D and reconciled on day D+1 corrects day D, not D+1", async (testContext) => {
  captureLogs(testContext);
  testContext.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T23:59:59Z") });
  mockUpstream(testContext, () => {
    testContext.mock.timers.setTime(Date.parse("2026-12-11T00:00:05Z"));
    return nonStreamingReply({ prompt_tokens: 10, completion_tokens: 5 });
  });
  const testEnvironment = createTestEnvironment();
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 200);
  const usage = await readUsage(testEnvironment);
  assert.equal(usage.date_utc, "2026-12-11");
  assert.equal(usage.today.spent_microdollars, 0);
  assert.equal(usage.total.spent_microdollars, 20);
  assert.equal(testEnvironment.storage.entries.get("day_spent:2026-12-10"), 20);
});

test("the per-visitor daily spend cap refuses a visitor who used their share, but not others", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 300, completion_tokens: 100 }));
  // First call reconciles to 500; the next worst case (~120 bytes + 200) passes 700.
  const testEnvironment = createTestEnvironment({ PER_VISITOR_DAILY_SPEND_CAP_MICRODOLLARS: 700 });
  assert.equal((await testEnvironment.callWorker(chatRequest())).status, 200);
  await testEnvironment.finishBackgroundWork();
  const overVisitorSpend = await testEnvironment.callWorker(chatRequest());
  assert.equal(overVisitorSpend.status, 429);
  assert.match(overVisitorSpend.headers.get("Content-Type") ?? "", /^text\/plain/);
  assert.match(await overVisitorSpend.text(), /allowance for one visitor/);
  assert.equal((await testEnvironment.callWorker(chatRequest({}, { "CF-Connecting-IP": "198.51.100.9" }))).status, 200);
});

test("per-visitor limits count a whole IPv6 /64 as one visitor", async (testContext) => {
  captureLogs(testContext);
  mockUpstream(testContext, () => nonStreamingReply({ prompt_tokens: 1, completion_tokens: 1 }));
  const testEnvironment = createTestEnvironment({ PER_VISITOR_HOURLY_REQUEST_LIMIT: 1 });
  assert.equal((await testEnvironment.callWorker(chatRequest({}, { "CF-Connecting-IP": "2001:db8:1:2::1" }))).status, 200);
  assert.equal((await testEnvironment.callWorker(chatRequest({}, { "CF-Connecting-IP": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }))).status, 429);
  assert.equal((await testEnvironment.callWorker(chatRequest({}, { "CF-Connecting-IP": "2001:db8:1:3::1" }))).status, 200);
});

test("visitorAddressForLimits keeps IPv4 whole and reduces IPv6 to its /64", () => {
  assert.equal(visitorAddressForLimits("203.0.113.77"), "203.0.113.77");
  assert.equal(visitorAddressForLimits("2001:0DB8:0001:0002:0000:0000:0000:0001"), "2001:db8:1:2::/64");
  assert.equal(visitorAddressForLimits("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(visitorAddressForLimits("::1"), "0:0:0:0::/64");
  assert.equal(visitorAddressForLimits("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(visitorAddressForLimits("::ffff:198.51.100.9"), "198.51.100.9");
});

test("wrangler.toml origin lists match config/environments.json for every environment", async () => {
  const wranglerToml = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  const environmentsConfig = JSON.parse(await readFile(new URL("../../config/environments.json", import.meta.url), "utf8"));
  /** @type {Record<string, string>} */
  const allowedOriginsBySection = {};
  let currentSection = "";
  for (const line of wranglerToml.split("\n")) {
    const sectionMatch = line.match(/^\[+([^\]]+)\]+\s*$/);
    if (sectionMatch) currentSection = sectionMatch[1];
    const originsMatch = line.match(/^ALLOWED_ORIGINS\s*=\s*"([^"]*)"/);
    if (originsMatch) allowedOriginsBySection[currentSection] = originsMatch[1];
  }
  const sectionByEnvironment = { local: "vars", staging: "env.staging.vars", production: "env.production.vars" };
  for (const [environmentName, sectionName] of Object.entries(sectionByEnvironment)) {
    const expectedOrigins = Object.values(environmentsConfig.environments[environmentName].siteOrigins).sort();
    const tomlOrigins = (allowedOriginsBySection[sectionName] ?? "").split(",").sort();
    assert.deepEqual(tomlOrigins, expectedOrigins, `${environmentName} origins`);
  }
});
