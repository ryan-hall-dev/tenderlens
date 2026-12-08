// @ts-check
// Critical-path spike checks (a)-(h). Evidence JSON goes to spikes/critical-path/dist/evidence/.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "playwright/test";

const TENDERLENS_ORIGIN = "http://127.0.0.1:8080";
const SUPPLIER_ORIGINS = ["http://localhost:8081", "http://localhost:8082", "http://localhost:8083", "http://localhost:8084"];
const [BULKLINE_ORIGIN, UMZIMVELO_ORIGIN, CARTWHEEL_ORIGIN, HALO_ORIGIN] = SUPPLIER_ORIGINS;
const ROUTER_URL = "http://localhost:8790";
const WORKER_STUB_URL = "http://localhost:8787";
const RUNTIME_TURN_DEADLINE_MILLISECONDS = 90000;
const EXPECTED_MODEL = "alibaba/qwen3.8-flash";
const EVIDENCE_DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "evidence");
const CSP_VIOLATION_PREFIX = "SPIKE-CSP-VIOLATION ";
const IS_REAL_MODEL_RUN = process.env.SPIKE_UPSTREAM === "otari";

test.describe.configure({ mode: "serial" });

/** @param {string} evidenceName @param {object} evidence */
async function saveEvidence(evidenceName, evidence) {
  await mkdir(EVIDENCE_DIRECTORY, { recursive: true });
  await writeFile(path.join(EVIDENCE_DIRECTORY, `${evidenceName}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`SPIKE-EVIDENCE ${evidenceName} ${JSON.stringify(evidence)}`);
}

/** @param {number} delayMilliseconds */
async function resetBackends(delayMilliseconds) {
  await fetch(`${ROUTER_URL}/spike-reset`, { method: "POST" });
  await fetch(`${WORKER_STUB_URL}/spike-reset`, { method: "POST" });
  const controlResponse = await fetch(`${ROUTER_URL}/spike-control`, { method: "POST", body: JSON.stringify({ delayMilliseconds }) });
  expect(controlResponse.ok).toBe(true);
}

async function routerRecords() {
  return (await fetch(`${ROUTER_URL}/spike-records`)).json();
}

async function workerStubUsage() {
  return (await fetch(`${WORKER_STUB_URL}/spike-usage`)).json();
}

/**
 * Every frame (page and bridge iframes) reports CSP / Trusted Types violations to the console.
 * @param {import("playwright/test").Page} page
 */
async function collectSecurityViolations(page) {
  const violations = [];
  await page.context().addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error("SPIKE-CSP-VIOLATION " + JSON.stringify({
        directive: event.effectiveDirective, blockedURI: event.blockedURI, documentURI: event.documentURI, sample: event.sample,
      }));
    });
  });
  page.context().on("console", (message) => {
    const text = message.text();
    if (text.startsWith(CSP_VIOLATION_PREFIX)) violations.push(JSON.parse(text.slice(CSP_VIOLATION_PREFIX.length)));
    else if (/Content Security Policy|TrustedHTML|TrustedScript|Trusted Type/i.test(text)) violations.push({ consoleText: text });
  });
  page.on("pageerror", (error) => violations.push({ pageError: error.message }));
  return violations;
}

/** @param {import("playwright/test").Page} page */
async function openTenderLens(page) {
  await page.goto(`${TENDERLENS_ORIGIN}/`);
  await expect(page.locator("#assistant-status")).toHaveAttribute("data-ready", "true");
}

/**
 * @param {import("playwright/test").Page} page
 * @param {"allow" | "always" | "decline"} decision
 */
async function decideAllConsentCards(page, decision) {
  await page.click("#prepare-check");
  const cards = page.locator(".consent-card");
  const cardCount = await cards.count();
  for (let cardIndex = 0; cardIndex < cardCount; cardIndex += 1) {
    await cards.nth(cardIndex).locator(`button[data-decision="${decision}"]`).click();
  }
  return cardCount;
}

/**
 * Click a page button and resolve with the tl:run-status detail that ends that turn.
 * @param {import("playwright/test").Page} page
 * @param {string} buttonSelector
 * @param {string} turnName
 * @param {string[]} [ignoredStatuses] statuses that do not end the awaited turn
 */
async function clickAndWaitForTurnEnd(page, buttonSelector, turnName, ignoredStatuses = ["running"]) {
  const turnEnded = page.evaluate(({ expectedTurnName, statusesToIgnore }) => new Promise((resolve) => {
    document.addEventListener("tl:run-status", (/** @type {any} */ event) => {
      if (event.detail.turn === expectedTurnName && !statusesToIgnore.includes(event.detail.status)) resolve(event.detail);
    });
  }), { expectedTurnName: turnName, statusesToIgnore: ignoredStatuses });
  await page.click(buttonSelector);
  return turnEnded;
}

/** @param {import("playwright/test").Page} page */
async function capturedRunSummary(page) {
  return page.evaluate(() => {
    const spike = /** @type {any} */ (window).__spike;
    const expectedText = spike.expectedRequestText();
    const remoteCallEnds = spike.trace.events.filter((event) => event.kind === "remote_call" && event.phase === "end");
    const modelCallEnds = spike.trace.events.filter((event) => event.kind === "model_call" && event.phase === "end");
    return {
      run: spike.pageState.run,
      receipts: [...spike.pageState.receiptsByOrigin.values()].map((receipt) => ({
        origin: receipt.origin,
        argsRequestTextMatchesExpected: receipt.args.request_text === expectedText,
        resultRequestTextMatchesExpected: receipt.result.request_text === expectedText,
        supplierId: receipt.result.supplierId,
        itemCount: receipt.result.items.length,
        firstItem: receipt.result.items[0],
      })),
      consentGateStatistics: spike.consentGateStatistics,
      runtimeRememberedAlwaysHosts: [...spike.engine.consent.keys()],
      remoteCallStatuses: remoteCallEnds.map((event) => ({ peerOrigin: event.peerOrigin, status: event.status })),
      modelCallUsage: modelCallEnds.map((event) => ({ origin: event.origin, model: event.model, usage: event.usage })),
      consentNotes: spike.trace.events.filter((event) => event.kind === "consent").map((event) => ({ peerOrigin: event.peerOrigin, decision: event.decision })),
      liveConsentCardsInChat: document.querySelectorAll("#ns-msgs .ns-consent").length,
      activityLogLines: [...document.querySelectorAll("#activity-log li")].map((item) => item.textContent),
    };
  });
}

/** @param {any[]} usageRecords */
function sumTokens(usageRecords) {
  return usageRecords.reduce((totals, record) => ({
    promptTokens: totals.promptTokens + (record.usage?.prompt_tokens ?? 0),
    completionTokens: totals.completionTokens + (record.usage?.completion_tokens ?? 0),
    totalTokens: totals.totalTokens + (record.usage?.total_tokens ?? 0),
    modelCalls: totals.modelCalls + 1,
  }), { promptTokens: 0, completionTokens: 0, totalTokens: 0, modelCalls: 0 });
}

test("(g) headers: strict CSP with Trusted Types, CORS on agent JSON, frameable bridge", async ({ request }) => {
  const tenderLensPage = await request.get(`${TENDERLENS_ORIGIN}/`);
  const tenderLensPolicy = tenderLensPage.headers()["content-security-policy"];
  for (const directive of ["script-src 'self'", "style-src 'self' 'unsafe-inline'", "require-trusted-types-for 'script'", "trusted-types agentify-website", "frame-ancestors 'none'"]) {
    expect(tenderLensPolicy).toContain(directive);
  }
  for (const supplierOrigin of SUPPLIER_ORIGINS) {
    expect(tenderLensPolicy).toMatch(new RegExp(`connect-src [^;]*${supplierOrigin}`));
    expect(tenderLensPolicy).toMatch(new RegExp(`frame-src [^;]*${supplierOrigin}`));
    const manifestResponse = await request.get(`${supplierOrigin}/agent-manifest.json`);
    expect(manifestResponse.headers()["access-control-allow-origin"]).toBe("*");
    const bridgeResponse = await request.get(`${supplierOrigin}/bridge/action-bridge.html`);
    const bridgePolicy = bridgeResponse.headers()["content-security-policy"];
    expect(bridgePolicy).toContain("trusted-types agentify-website");
    expect(bridgePolicy).not.toContain("frame-ancestors");
    expect(bridgeResponse.headers()["x-frame-options"]).toBeUndefined();
  }
  const sandboxWorkerResponse = await request.get(`${TENDERLENS_ORIGIN}/runtime/sandbox-worker.js`);
  expect(sandboxWorkerResponse.headers()["content-security-policy"]).toBe("default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'");
  await saveEvidence("g-headers", { tenderLensPolicy, bridgePolicy: (await request.get(`${BULKLINE_ORIGIN}/bridge/action-bridge.html`)).headers()["content-security-policy"] });
});

test("(a)(b)(c)(d)(e)(g) four market suppliers via bridge quote_items, pre-collected consent, tap, button turn", async ({ page }) => {
  test.skip(IS_REAL_MODEL_RUN, "scripted-router check");
  await resetBackends(0);
  const violations = await collectSecurityViolations(page);
  await openTenderLens(page);
  expect(await decideAllConsentCards(page, "allow")).toBe(4);
  // The consent card shows the full request text, not the runtime's 140-character preview.
  const expectedRequestText = await page.evaluate(() => /** @type {any} */ (window).__spike.expectedRequestText());
  await expect(page.locator(".consent-card pre").first()).toHaveText(expectedRequestText);

  const runStatus = await clickAndWaitForTurnEnd(page, "#start-check", "price-check");
  const summary = await capturedRunSummary(page);
  const records = await routerRecords();
  const stubUsage = await workerStubUsage();

  expect(runStatus.status).toBe("ok");
  expect(runStatus.receiptCount).toBe(4);
  expect(summary.receipts.map((receipt) => receipt.origin).sort()).toEqual([...SUPPLIER_ORIGINS].sort());
  for (const receipt of summary.receipts) {
    expect(receipt.argsRequestTextMatchesExpected).toBe(true);
    expect(receipt.resultRequestTextMatchesExpected).toBe(true);
    expect(receipt.itemCount).toBe(5);
  }
  expect(summary.liveConsentCardsInChat).toBe(0);
  expect(summary.consentGateStatistics).toMatchObject({ calls: 4, matchedApprovals: 4, liveCards: 0, autoDeclined: 0 });
  expect(summary.consentGateStatistics.lastInfo.peerOrigin).toMatch(/^localhost:808[1-4]$/);
  expect(summary.remoteCallStatuses.filter((call) => call.status === "ok")).toHaveLength(4);

  const callerRecords = records.filter((record) => record.role === "caller");
  const supplierRecords = records.filter((record) => record.role === "supplier");
  expect(callerRecords).toHaveLength(3);
  expect(supplierRecords).toHaveLength(8);
  expect(callerRecords[1].replyToolCalls.sort()).toEqual(["bulkline_quotes", "cartwheel_quotes", "halo_hygiene_quotes", "umzimvelo_hardware_quotes"]);
  for (const supplierRecord of supplierRecords) {
    expect(supplierRecord.toolNames).toEqual(["website_quote_items"]);
  }
  expect(records.every((record) => record.model === EXPECTED_MODEL && record.authorizationHeaderPresent === false)).toBe(true);
  expect(stubUsage.browserAuthorizationHeadersSeen).toBe(0);
  expect(runStatus.durationMilliseconds).toBeLessThan(RUNTIME_TURN_DEADLINE_MILLISECONDS);
  expect(violations).toEqual([]);

  await saveEvidence("a-e-main-flow", {
    runStatus,
    receipts: summary.receipts,
    consentGateStatistics: summary.consentGateStatistics,
    remoteCallStatuses: summary.remoteCallStatuses,
    activityLogLines: summary.activityLogLines,
    routerRoles: records.map((record) => ({ role: record.role, toolNames: record.toolNames, replyToolCalls: record.replyToolCalls })),
    estimatedTokensPerCheck: sumTokens(stubUsage.usageRecords),
    requestTextCharacters: expectedRequestText.length,
    securityViolations: violations,
  });
});

test("(c) excluded supplier auto-declined with no contact; stale approval shows the live card; decline honoured", async ({ page }) => {
  test.skip(IS_REAL_MODEL_RUN, "scripted-router check");
  await resetBackends(0);
  const violations = await collectSecurityViolations(page);
  const requestedUrls = [];
  page.context().on("request", (request) => requestedUrls.push(request.url()));
  await openTenderLens(page);
  await page.uncheck(`input[data-supplier-include="${HALO_ORIGIN}"]`);
  expect(await decideAllConsentCards(page, "allow")).toBe(3);
  // A stale approval: Cartwheel's stored text no longer equals what the model sends.
  await page.evaluate((cartwheelOrigin) => {
    /** @type {any} */ (window).__spike.pageState.consentApprovals.get(cartwheelOrigin).requestText += "\n(edited)";
  }, CARTWHEEL_ORIGIN);

  const turnEnded = clickAndWaitForTurnEnd(page, "#start-check", "price-check");
  const liveCard = page.locator("#ns-msgs .ns-consent");
  await expect(liveCard).toHaveCount(1);
  await expect(liveCard).toContainText("Cartwheel Online");
  await liveCard.locator('button[data-d="decline"]').click();
  const runStatus = await turnEnded;
  const summary = await capturedRunSummary(page);

  expect(runStatus.status).toBe("ok");
  expect(summary.receipts.map((receipt) => receipt.origin).sort()).toEqual([BULKLINE_ORIGIN, UMZIMVELO_ORIGIN]);
  expect(summary.consentGateStatistics).toMatchObject({ calls: 4, matchedApprovals: 2, autoDeclined: 1, liveCards: 1 });
  expect(summary.consentNotes.map((note) => note.peerOrigin).sort()).toEqual(["localhost:8083", "localhost:8084"]);
  const contactedDeclinedOrigins = requestedUrls.filter((url) => url.startsWith(CARTWHEEL_ORIGIN) || url.startsWith(HALO_ORIGIN));
  expect(contactedDeclinedOrigins).toEqual([]);
  expect(violations).toEqual([]);
  await saveEvidence("c-consent-decline-exclude", { runStatus, summary, contactedDeclinedOrigins, securityViolations: violations });
});

test("(c) 'always' never reaches the runtime's per-host memory, which would bypass the exact-text gate", async ({ page }) => {
  test.skip(IS_REAL_MODEL_RUN, "scripted-router check");
  await resetBackends(0);
  await openTenderLens(page);
  await decideAllConsentCards(page, "always");
  await clickAndWaitForTurnEnd(page, "#start-check", "price-check");
  // Stale approval for Bulkline, then pick "Always allow" on the live card.
  await page.evaluate((bulklineOrigin) => {
    /** @type {any} */ (window).__spike.pageState.consentApprovals.get(bulklineOrigin).requestText = "stale";
  }, BULKLINE_ORIGIN);
  const secondRunEnded = clickAndWaitForTurnEnd(page, "#start-check", "price-check");
  await page.locator('#ns-msgs .ns-consent button[data-d="always"]').click();
  const secondRunStatus = await secondRunEnded;
  const summary = await capturedRunSummary(page);
  expect(secondRunStatus.receiptCount).toBe(4);
  expect(summary.runtimeRememberedAlwaysHosts).toEqual([]);

  // The runtime pitfall itself: once engine.consent holds "always" for a host, onConsent is skipped.
  const pitfall = await page.evaluate(async () => {
    const spike = /** @type {any} */ (window).__spike;
    const callsBefore = spike.consentGateStatistics.calls;
    spike.engine.consent.set("localhost:8081", "always");
    const decision = await spike.engine.requestConsent({ kind: "network", peerLabel: "Bulkline Wholesale", peerOrigin: "localhost:8081", requestText: "ANY OTHER TEXT", est: {} });
    spike.engine.consent.clear();
    return { decision, gateCallsDuringRequest: spike.consentGateStatistics.calls - callsBefore };
  });
  expect(pitfall).toEqual({ decision: "allow", gateCallsDuringRequest: 0 });
  await saveEvidence("c-always-handling", { secondRunStatus, runtimeRememberedAlwaysHosts: summary.runtimeRememberedAlwaysHosts, consentGateStatistics: summary.consentGateStatistics, pitfall });
});

test("(b) tap accepts only an active run, succeeded status, included origin, schema-valid result", async ({ page }) => {
  await openTenderLens(page);
  const outcomes = await page.evaluate(({ bulklineOrigin, haloOrigin }) => {
    const spike = /** @type {any} */ (window).__spike;
    const requestText = spike.expectedRequestText();
    const validResult = {
      format: "TENDERLENS-QUOTE/1", supplierId: "bulkline", town: "Umzimvelo", request_text: requestText,
      items: [{ line: 1, match: "exact", sku: "b-1", productName: "x", spec: "x", unitPriceExclVatCents: 100, deliveryCents: 0, deliveryPerUnitCents: 0, deliveredInclVatCents: 115 }],
    };
    const candidate = (overrides = {}) => ({
      origin: bulklineOrigin, actionName: "quote_items", args: { request_text: requestText },
      receipt: { status: "succeeded", requestId: "r", result: structuredClone(validResult) }, ...overrides,
    });
    const tap = spike.receiptTap;
    const results = {};
    results.noActiveRun = tap.considerReceipt(candidate());
    tap.beginRun("spike-test-run", [bulklineOrigin]);
    results.statusUnknown = tap.considerReceipt(candidate({ receipt: { status: "unknown", error: "x" } }));
    results.excludedOrigin = tap.considerReceipt(candidate({ origin: haloOrigin }));
    results.otherAction = tap.considerReceipt(candidate({ actionName: "get_site_state" }));
    results.wrongFormat = tap.considerReceipt(candidate({ receipt: { status: "succeeded", result: { ...validResult, format: "OTHER" } } }));
    results.requestTextMismatch = tap.considerReceipt(candidate({ args: { request_text: `${requestText}\nextra` } }));
    results.fractionalCents = tap.considerReceipt(candidate({ receipt: { status: "succeeded", result: { ...validResult, items: [{ ...validResult.items[0], unitPriceExclVatCents: 1.5 }] } } }));
    results.valid = tap.considerReceipt(candidate());
    results.duplicate = tap.considerReceipt(candidate());
    const finishedRun = tap.endRun();
    results.afterRunEnded = tap.considerReceipt(candidate());
    return { results, capturedOrigins: [...finishedRun.receiptsByOrigin.keys()] };
  }, { bulklineOrigin: BULKLINE_ORIGIN, haloOrigin: HALO_ORIGIN });
  const accepted = Object.entries(outcomes.results).filter(([, outcome]) => outcome.accepted).map(([name]) => name);
  expect(accepted).toEqual(["valid"]);
  expect(outcomes.capturedOrigins).toEqual([BULKLINE_ORIGIN]);
  await saveEvidence("b-tap-rules", outcomes);
});

test("(d) a second click while a turn runs is refused and does not reset the running check", async ({ page }) => {
  test.skip(IS_REAL_MODEL_RUN, "scripted-router check");
  await resetBackends(1500);
  await openTenderLens(page);
  await decideAllConsentCards(page, "allow");
  const firstRunEnded = clickAndWaitForTurnEnd(page, "#start-check", "price-check", ["running", "busy"]);
  await expect(page.locator(".ns-inputbar")).toHaveAttribute("data-turn-active", "true");
  const busyStatus = await clickAndWaitForTurnEnd(page, "#start-check", "price-check");
  const firstRunStatus = await firstRunEnded;
  expect(busyStatus.status).toBe("busy");
  expect(firstRunStatus.status).toBe("ok");
  expect(firstRunStatus.receiptCount).toBe(4);
  await expect(page.locator(".ns-inputbar")).toHaveAttribute("data-turn-active", "false");
  await saveEvidence("d-busy-guard", { busyStatus, firstRunStatus });
});

for (const delayMilliseconds of [3000, 8000, 20000]) {
  test(`(f) four market suppliers with ${delayMilliseconds} ms simulated latency per model call`, async ({ page }) => {
    test.skip(IS_REAL_MODEL_RUN, "scripted-router check");
    await resetBackends(delayMilliseconds);
    await openTenderLens(page);
    await decideAllConsentCards(page, "allow");
    const runStatus = await clickAndWaitForTurnEnd(page, "#start-check", "price-check");
    const summary = await capturedRunSummary(page);
    const records = await routerRecords();
    const firstSupplierRecordAt = Math.min(...records.filter((record) => record.role === "supplier").map((record) => record.receivedAt));
    const evidence = {
      delayMilliseconds,
      runStatus,
      receiptCount: summary.receipts.length,
      millisecondsUntilFirstSupplierModelCall: firstSupplierRecordAt - records[0].receivedAt,
      sequentialModelRounds: 5,
    };
    await saveEvidence(`f-latency-${delayMilliseconds}`, evidence);
    expect(runStatus.status).toBe("ok");
    expect(summary.receipts).toHaveLength(4);
  });
}

test("(h) download inside the irreversible export_files action after the custom onActionConfirm", async ({ page }) => {
  test.skip(IS_REAL_MODEL_RUN, "scripted-router check");
  await resetBackends(0);
  const violations = await collectSecurityViolations(page);
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  await openTenderLens(page);

  const exportEnded = clickAndWaitForTurnEnd(page, "#export-turn", "export");
  const confirmDialog = page.locator("dialog#action-confirm");
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog.locator(".action-confirm-summary")).toHaveText(`export_files on ${TENDERLENS_ORIGIN} (irreversible)`);
  const shownArguments = JSON.parse(await confirmDialog.locator(".action-confirm-arguments").textContent() ?? "{}");
  expect(shownArguments).toEqual({ file_names: ["tenderlens-report.txt", "clarification-request.txt", "check-record.json"] });
  await page.click("#action-confirm-approve");
  const exportStatus = await exportEnded;
  await expect.poll(() => downloads.length).toBe(3);
  const agentDownloadNames = downloads.map((download) => download.suggestedFilename());
  const checkRecordDownload = downloads.find((download) => download.suggestedFilename() === "check-record.json");
  const checkRecordText = await readFile(await checkRecordDownload.path(), "utf8");

  const cancelEnded = clickAndWaitForTurnEnd(page, "#export-turn", "export");
  await page.click("#action-confirm-cancel");
  const cancelStatus = await cancelEnded;
  const downloadsAfterCancel = downloads.length;

  await page.click("#direct-export");
  await expect.poll(() => downloads.length).toBe(6);
  const exportReceipts = await page.evaluate(() => /** @type {any} */ (window).__spike.trace.events
    .filter((event) => event.kind === "tool" && event.phase === "end" && event.tool === "website_export_files")
    .map((event) => event.resultPreview));

  expect(exportStatus.status).toBe("ok");
  expect(agentDownloadNames.sort()).toEqual(["check-record.json", "clarification-request.txt", "tenderlens-report.txt"]);
  expect(JSON.parse(checkRecordText)).toHaveProperty("receipts");
  expect(downloadsAfterCancel).toBe(3);
  expect(exportReceipts[1]).toContain("cancelled");
  expect(violations).toEqual([]);
  await saveEvidence("h-download-after-confirm", { exportStatus, cancelStatus, agentDownloadNames, downloadsAfterCancel, directDownloadNames: downloads.slice(3).map((download) => download.suggestedFilename()), exportReceipts, securityViolations: violations });
});

test("(g) Trusted Types is enforced (string innerHTML throws and is reported) and supplier pages load clean", async ({ page }) => {
  const violations = await collectSecurityViolations(page);
  await openTenderLens(page);
  const assignmentError = await page.evaluate(() => {
    try {
      document.querySelector("#run-status").innerHTML = "<b>plain string</b>";
      return null;
    } catch (error) {
      return String(error);
    }
  });
  expect(assignmentError).toContain("TrustedHTML");
  await expect.poll(() => violations.some((violation) => violation.directive === "require-trusted-types-for")).toBe(true);
  const tenderLensViolations = [...violations];

  const supplierViolations = [];
  for (const supplierOrigin of SUPPLIER_ORIGINS) {
    violations.length = 0;
    await page.goto(`${supplierOrigin}/`);
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected.");
    supplierViolations.push({ supplierOrigin, violations: [...violations] });
  }
  expect(supplierViolations.every((entry) => entry.violations.length === 0)).toBe(true);
  await saveEvidence("g-trusted-types", { assignmentError, deliberateViolationCaught: tenderLensViolations, supplierViolations });
});

test("(e-real)(f-real) real Otari model through the Worker stub @real-model", async ({ page, request }) => {
  test.skip(!IS_REAL_MODEL_RUN, "Needs SPIKE_UPSTREAM=otari and proxy/.dev.vars with OTARI_API_KEY.");
  const modelList = await (await request.get(`${WORKER_STUB_URL}/v1/models`, { headers: { Origin: TENDERLENS_ORIGIN } })).json();
  const modelIds = (modelList.data ?? []).map((model) => model.id);
  const evidence = { expectedModelListed: modelIds.includes(EXPECTED_MODEL), qwenModelIds: modelIds.filter((id) => /qwen/i.test(id)) };
  await fetch(`${WORKER_STUB_URL}/spike-reset`, { method: "POST" });
  const violations = await collectSecurityViolations(page);
  await openTenderLens(page);
  await decideAllConsentCards(page, "allow");
  const runStatus = await clickAndWaitForTurnEnd(page, "#start-check", "price-check");
  const summary = await capturedRunSummary(page);
  const stubUsage = await workerStubUsage();
  Object.assign(evidence, {
    runStatus,
    receipts: summary.receipts,
    consentGateStatistics: summary.consentGateStatistics,
    liveConsentCardsInChat: summary.liveConsentCardsInChat,
    remoteCallStatuses: summary.remoteCallStatuses,
    perCall: stubUsage.usageRecords.map((record) => ({ model: record.model, httpStatus: record.httpStatus, durationMilliseconds: record.durationMilliseconds, usage: record.usage })),
    tokensPerCheck: sumTokens(stubUsage.usageRecords),
    browserAuthorizationHeadersSeen: stubUsage.browserAuthorizationHeadersSeen,
    securityViolations: violations,
  });
  await saveEvidence("e-real-otari", evidence);
  expect(evidence.expectedModelListed).toBe(true);
  expect(runStatus.status).toBe("ok");
  expect(summary.receipts).toHaveLength(4);
});
