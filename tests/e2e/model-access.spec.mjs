// @ts-check
/* global window -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Model access: the publisher-funded Worker's plain-text 429 with "Use your own key", a
 * transient 502 recovered with "Try again", and the BYOK path (the key goes to the router
 * directly; the Worker and market supplier origins never see it), on the build's byok_router
 * and on OpenRouter (allowed in every site's connect-src).
 */

import { readDefaultModelFromWranglerConfig } from "../mock-router/scripted-router.mjs";
import { controlRouter, expect, PROXY_ORIGIN, readRouterRecords, ROUTER_ORIGIN, test, TEST_VISITOR_API_KEY } from "./support/fixtures.mjs";
import { answerPermissionCards, chooseSampleBid, openTenderLens, readState, waitForRunToSettle } from "./support/tenderlens.mjs";

/** More failures than the runtime could retry within one turn. */
const PERSISTENT_FAILURE_COUNT = 50;
/** OpenRouter's API, as the runtime's settings panel fills it in for an OpenRouter key (runtime/openrouter-connect.js). */
const OPENROUTER_ROUTER_URL = "https://openrouter.ai/api/v1";
/** A fake OpenRouter-format key; it contains the visitor key so the guards' leak checks cover it. */
const TEST_OPENROUTER_API_KEY = `sk-or-${TEST_VISITOR_API_KEY}`;

test("429 from the site-paid model: the Worker's plain-text message and 'Use your own key'", async ({ page }) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  await controlRouter({ failNextChatCompletions: { status: 429, count: PERSISTENT_FAILURE_COUNT } });
  const refusalResponse = page.waitForResponse((response) => response.url().startsWith(`${PROXY_ORIGIN}/v1/chat/completions`) && response.request().method() === "POST");
  await page.locator("#check-start-button").click();
  await answerPermissionCards(page, 4, () => "allow");
  const response = await refusalResponse;
  expect(response.status()).toBe(429);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  const workerMessage = await response.text();
  expect(workerMessage).toContain("own key");

  expect(await waitForRunToSettle(page)).toBe("failed");
  await expect(page.locator("#run-status-message")).toHaveText(workerMessage);
  const recoveryButton = page.locator("#run-status-action");
  await expect(recoveryButton).toHaveText("Use your own key");
  const routerRecords = await readRouterRecords();
  expect(routerRecords.length).toBeGreaterThan(0);
  for (const record of routerRecords) expect(record.authorization).toBe("worker-dummy-key");

  await recoveryButton.click();
  await expect(page.locator("#view-settings")).toBeVisible();
  await expect(page.locator("#ns-key")).toBeAttached();
});

test("a transient 502 shows a retry, and 'Try again' completes the check", async ({ page }) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  await controlRouter({ failNextChatCompletions: { status: 502, count: PERSISTENT_FAILURE_COUNT } });
  await page.locator("#check-start-button").click();
  await answerPermissionCards(page, 4, () => "allow");
  expect(await waitForRunToSettle(page)).toBe("failed");
  await expect(page.locator("#run-status-message")).toHaveText("The AI model's provider had a temporary problem (HTTP 502). Try again in a moment.");
  const retryButton = page.locator("#run-status-action");
  await expect(retryButton).toHaveText("Try again");

  await controlRouter({ failNextChatCompletions: null });
  await retryButton.click();
  await answerPermissionCards(page, 4, () => "allow");
  expect(await waitForRunToSettle(page)).toBe("done");
  expect((await readState(page)).results.totals.bidTotalCents).toBe(40035500);
});

test("own key (BYOK): the router receives the visitor's key directly; the Worker and market suppliers never do", async ({ page }) => {
  await controlRouter({ expectedVisitorBearerToken: TEST_VISITOR_API_KEY });
  await openTenderLens(page);
  await page.locator("#ai-model-button").click();
  await expect(page.locator("#view-settings")).toBeVisible();
  const keyInput = page.locator("#ns-key");
  if (!(await keyInput.isVisible())) await page.locator(".ns-settings > summary").first().click();
  await keyInput.fill(TEST_VISITOR_API_KEY);
  await Promise.all([page.waitForEvent("load"), page.locator("#ns-apply").click()]);
  await page.waitForFunction(() => Boolean(/** @type {any} */ (window).__tenderLens), null, { timeout: 60_000 });

  /** @type {string[]} */
  const workerChatRequests = [];
  /** @type {Array<string | undefined>} */
  const routerAuthorizationHeaders = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${PROXY_ORIGIN}/v1/`)) workerChatRequests.push(request.url());
    if (request.url().startsWith(`${ROUTER_ORIGIN}/v1/chat/completions`)) routerAuthorizationHeaders.push(request.headers().authorization);
  });

  await chooseSampleBid(page, "bid-b");
  await page.locator("#check-start-button").click();
  await answerPermissionCards(page, 4, () => "allow");
  expect(await waitForRunToSettle(page)).toBe("done");

  expect(workerChatRequests).toEqual([]);
  expect(routerAuthorizationHeaders.length).toBeGreaterThan(0);
  for (const header of routerAuthorizationHeaders) expect(header).toBe(`Bearer ${TEST_VISITOR_API_KEY}`);
  const routerRecords = await readRouterRecords();
  expect(routerRecords.filter((record) => record.role === "supplier").length).toBeGreaterThan(0);
  for (const record of routerRecords) expect(record.authorization).toBe("visitor-byok-key");
  // Market supplier origins: no Authorization, key or cookie with it (checked by the guards fixture).
});

test("own key on OpenRouter: the panel selects OpenRouter and every model call goes there, with no CSP violation", async ({ page, context }) => {
  // OpenRouter is stubbed at the network layer by forwarding to the scripted router. A
  // connect-src block would stop the request in the browser before it reached this route,
  // and the guards fail the test on any securitypolicyviolation.
  // The whole origin is stubbed so the test never reaches the real OpenRouter: the runtime
  // also probes the router origin's /agent-manifest.json (engine.js isPublishedMockRouter).
  await context.route(`${new URL(OPENROUTER_ROUTER_URL).origin}/**`, async (route) => {
    const requestedUrl = route.request().url();
    if (!requestedUrl.startsWith(`${OPENROUTER_ROUTER_URL}/`)) return route.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" }, body: "" });
    const forwardedUrl = requestedUrl.replace(OPENROUTER_ROUTER_URL, `${ROUTER_ORIGIN}/v1`);
    return route.fulfill({ response: await route.fetch({ url: forwardedUrl }) });
  });
  await controlRouter({ expectedVisitorBearerToken: TEST_OPENROUTER_API_KEY });
  await openTenderLens(page);
  await page.locator("#ai-model-button").click();
  await expect(page.locator("#view-settings")).toBeVisible();
  const keyInput = page.locator("#ns-key");
  if (!(await keyInput.isVisible())) await page.locator(".ns-settings > summary").first().click();
  await keyInput.fill(TEST_OPENROUTER_API_KEY);
  await expect(page.locator("#ns-router")).toHaveValue(OPENROUTER_ROUTER_URL);
  // The visitor picks a model their OpenRouter account offers (the stub serves the site's model).
  const modelInput = page.locator("#ns-model");
  if (!(await modelInput.isVisible())) await page.locator(".ns-settings-advanced > summary").click();
  await modelInput.fill(readDefaultModelFromWranglerConfig());
  await Promise.all([page.waitForEvent("load"), page.locator("#ns-apply").click()]);
  await page.waitForFunction(() => Boolean(/** @type {any} */ (window).__tenderLens), null, { timeout: 60_000 });

  /** @type {string[]} */
  const otherModelRequests = [];
  /** @type {Array<string | undefined>} */
  const openRouterAuthorizationHeaders = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.startsWith(`${PROXY_ORIGIN}/v1/`) || url.startsWith(`${ROUTER_ORIGIN}/`)) otherModelRequests.push(url);
    if (url === `${OPENROUTER_ROUTER_URL}/chat/completions`) openRouterAuthorizationHeaders.push(request.headers().authorization);
  });

  await chooseSampleBid(page, "bid-b");
  await page.locator("#check-start-button").click();
  await answerPermissionCards(page, 4, () => "allow");
  expect(await waitForRunToSettle(page)).toBe("done");
  expect((await readState(page)).results.totals.bidTotalCents).toBe(40035500);

  expect(otherModelRequests).toEqual([]);
  expect(openRouterAuthorizationHeaders.length).toBeGreaterThan(0);
  for (const header of openRouterAuthorizationHeaders) expect(header).toBe(`Bearer ${TEST_OPENROUTER_API_KEY}`);
  const routerRecords = await readRouterRecords();
  expect(routerRecords.filter((record) => record.role === "supplier").length).toBeGreaterThan(0);
  for (const record of routerRecords) expect(record.authorization).toBe("visitor-byok-key");
});
