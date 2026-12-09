// @ts-check
/* global window -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Model access: the publisher-funded Worker's plain-text 429 with "Use your own key", a
 * transient 502 recovered with "Try again", one market supplier's asker failing with 502
 * (that supplier is marked failed at once; results use the other three), and the BYOK path (the key goes to the router
 * directly; the Worker and market supplier origins never see it), on the build's byok_router
 * and on OpenRouter (allowed in every site's connect-src).
 */

import { readDefaultModelFromWranglerConfig } from "../mock-router/scripted-router.mjs";
import { controlRouter, expect, LOCAL_SITE_ORIGINS, PROXY_ORIGIN, readRouterRecords, ROUTER_ORIGIN, test, TEST_VISITOR_API_KEY } from "./support/fixtures.mjs";
import { answerPermissionCards, chooseSampleBid, openTenderLens, readState, waitForAgentIdle, waitForRunToSettle } from "./support/tenderlens.mjs";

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

/** How long the scripted bid_checker takes for its step after the askers (a slow model call). */
const SLOW_BID_CHECKER_STEP_MILLISECONDS = 20_000;
/** "Within a few seconds" of the failure, for the failed supplier's row and for the results. */
const FAILED_SUPPLIER_MARKED_WITHIN_MILLISECONDS = 5_000;
const RESULTS_WITHOUT_FAILED_SUPPLIER_WITHIN_MILLISECONDS = 15_000;
const ASKER_FAILURE_REASON = "AI provider error, no prices from this market supplier";

test("one market supplier's asker gets HTTP 502: it is marked failed within seconds and results use the other three without waiting for the turn", async ({ page }) => {
  await openTenderLens(page);
  await chooseSampleBid(page, "bid-b");
  // Every model call of Bulkline's asker fails (also after any retry); bid_checker's step after
  // the askers is slow, so the turn itself keeps running long after the suppliers are done.
  await controlRouter({
    failSupplierAskerChatCompletions: { marketSupplierTool: "bulkline_quotes", status: 502 },
    delayPriceCheckFollowUpRepliesMilliseconds: SLOW_BID_CHECKER_STEP_MILLISECONDS,
  });
  await page.locator("#check-start-button").click();
  await answerPermissionCards(page, 4, () => "allow");
  const lastCardAnsweredAt = Date.now();

  await expect(page.locator('#view-progress [data-market-supplier-id="bulkline"] .progress-list__status')).toHaveText(`Not completed: ${ASKER_FAILURE_REASON}`, {
    timeout: FAILED_SUPPLIER_MARKED_WITHIN_MILLISECONDS,
  });
  await page.waitForFunction(
    () => {
      const state = /** @type {any} */ (window).__tenderLens.store.getState();
      return state.run.status === "done" && state.fingerprint !== null;
    },
    null,
    { timeout: RESULTS_WITHOUT_FAILED_SUPPLIER_WITHIN_MILLISECONDS },
  );
  expect(Date.now() - lastCardAnsweredAt).toBeLessThan(SLOW_BID_CHECKER_STEP_MILLISECONDS);
  await expect(page.locator(".ns-inputbar"), "the turn was still running when results were shown").toHaveAttribute("data-turn-active", "true");

  const state = await readState(page);
  expect(state.results.supplierStatuses.map((/** @type {any} */ status) => [status.supplierId, status.status, status.statusReason])).toEqual([
    ["bulkline", "no_reply", ASKER_FAILURE_REASON],
    ["umzimvelo-hardware", "used", null],
    ["cartwheel", "used", null],
    ["halo-hygiene", "used", null],
  ]);
  const runStatusMessage = page.locator("#run-status-message");
  await expect(runStatusMessage).toContainText("Results are ready: 3 of 4 market suppliers' prices used.");
  await expect(runStatusMessage).toContainText(`Bulkline Wholesale: ${ASKER_FAILURE_REASON}.`);
  await expect(page.locator("#view-results")).toContainText("3 of 4 market supplier agents used");
  const routerRecords = await readRouterRecords();
  const bulklineAskerCalls = routerRecords.filter((record) => record.role === "supplier_asker" && record.toolNames.includes("bulkline_quotes"));
  expect(bulklineAskerCalls.length).toBeGreaterThan(0);
  for (const record of bulklineAskerCalls) expect(record.responseStatus).toBe(502);

  // The slow turn ends later; it changes nothing on the page.
  await waitForAgentIdle(page);
  const stateAfterTurn = await readState(page);
  expect(stateAfterTurn.fingerprint).toEqual(state.fingerprint);
  expect(stateAfterTurn.results).toEqual(state.results);
  expect(stateAfterTurn.receipts[LOCAL_SITE_ORIGINS.bulkline]).toBeUndefined();

  // The report states the reason plainly, not "no reply in time".
  await page.getByRole("button", { name: "Evidence report", exact: true }).click();
  await expect(page.locator("#view-report")).toContainText(`Market supplier Bulkline Wholesale: not completed, not used. Reason: ${ASKER_FAILURE_REASON}`);
  await expect(page.locator("#view-report")).not.toContainText("Bulkline Wholesale: no reply in time");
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
