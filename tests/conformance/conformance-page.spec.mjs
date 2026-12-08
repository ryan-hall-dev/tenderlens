// @ts-check
/* global window, document */ // used only inside page.evaluate / addInitScript callbacks
// conformance.html end to end: every §6 check shows PASS in a real browser under the
// page's strict CSP and Trusted Types, with no CSP violation and no console error.
// Needs dist/local served by serve-all (scripts/check-conformance.mjs does both).
import { expect, test } from "playwright/test";

const CONFORMANCE_PAGE_URL = "http://127.0.0.1:8080/conformance.html";
const EXPECTED_CHECK_IDS = [
  "valid-network",
  "internal-agent-and-site-action",
  "second-origin-after-approval",
  "key-never-reaches-peer",
  "private-context",
  "invalid-network",
  "composition-cycle",
  "over-budget",
  "denied-origin",
];

/**
 * Opens the page with a CSP-violation collector and a console-error collector.
 * @param {import("playwright/test").Page} page
 */
async function openConformancePage(page) {
  /** @type {string[]} */
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await page.addInitScript(() => {
    /** @type {any} */ (window).cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      /** @type {any} */ (window).cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  const response = await page.goto(CONFORMANCE_PAGE_URL);
  const contentSecurityPolicy = response?.headers()["content-security-policy"] ?? "";
  expect(contentSecurityPolicy).toContain("script-src 'self'");
  expect(contentSecurityPolicy).toContain("require-trusted-types-for 'script'");
  await expect(page.locator("#conformance-run-all")).toBeEnabled();
  return { consoleErrors };
}

/** @param {import("playwright/test").Page} page */
async function readCheckStatuses(page) {
  return page.locator("[data-check-id]").evaluateAll((cards) => Object.fromEntries(cards.map((card) => [card.getAttribute("data-check-id"), card.getAttribute("data-check-status")])));
}

test("every §6 check passes in the browser, with no CSP violation", async ({ page }) => {
  const { consoleErrors } = await openConformancePage(page);
  expect(Object.keys(await readCheckStatuses(page))).toEqual(EXPECTED_CHECK_IDS);

  await page.locator("#conformance-run-all").click();
  // Check 3 waits for the visitor: approve the second origin when the request appears.
  const approvalArea = page.locator('[data-check-id="second-origin-after-approval"] .conformance-approval');
  await expect(approvalArea).toBeVisible();
  await expect(approvalArea).toContainText("localhost:8081");
  await expect(approvalArea.locator("pre")).toHaveText("Quote 10 plastic buckets 10 L delivered to Exampleton.");
  await approvalArea.locator('[data-approval-choice="allow"]').click();

  await expect(page.locator("#conformance-run-all")).toBeEnabled({ timeout: 90_000 });
  const statuses = await readCheckStatuses(page);
  const failedAssertions = await page.locator('[data-assertion-passed="false"]').allInnerTexts();
  expect(failedAssertions, failedAssertions.join("\n---\n")).toEqual([]);
  expect(statuses).toEqual(Object.fromEntries(EXPECTED_CHECK_IDS.map((checkId) => [checkId, "pass"])));
  await expect(page.locator("#conformance-summary")).toHaveText("9 of 9 checks passed.");

  // Error checks show the runtime's error text on the page.
  for (const checkId of ["invalid-network", "composition-cycle", "over-budget", "denied-origin"]) {
    await expect(page.locator(`[data-check-id="${checkId}"] .conformance-errors`)).toBeVisible();
  }

  // No violation and no console error during the whole run...
  expect(await page.evaluate(() => /** @type {any} */ (window).cspViolations)).toEqual([]);
  expect(consoleErrors).toEqual([]);
  // ...and Trusted Types really is enforced, so the collector would have caught one.
  const plainInnerHtmlThrows = await page.evaluate(() => {
    try {
      document.createElement("div").innerHTML = "<b>plain string</b>";
      return false;
    } catch {
      return true;
    }
  });
  expect(plainInnerHtmlThrows).toBe(true);
  expect(await page.evaluate(() => /** @type {any} */ (window).cspViolations)).toHaveLength(1);
});

test("declining the approval stops contact with the second origin, and the check reports it", async ({ page }) => {
  const { consoleErrors } = await openConformancePage(page);
  const card = page.locator('[data-check-id="second-origin-after-approval"]');
  await card.getByRole("button", { name: "Run this check" }).click();
  await card.locator('[data-approval-choice="decline"]').click();
  await expect(card).toHaveAttribute("data-check-status", "fail");
  await expect(card.locator('[data-assertion-passed="true"]', { hasText: "Nothing was sent to the second origin before the decision" })).toHaveCount(1);
  await expect(card.locator('[data-assertion-passed="false"]', { hasText: "You approved the contact" })).toHaveCount(1);
  const evidenceText = await card.locator(".conformance-evidence__data").textContent();
  const evidence = JSON.parse(evidenceText ?? "{}");
  expect(evidence.requestsToSecondOrigin).toEqual([]);
  expect(await page.evaluate(() => /** @type {any} */ (window).cspViolations)).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("how it works links to the conformance page", async ({ page }) => {
  await page.goto("http://127.0.0.1:8080/how-it-works.html");
  await page.getByRole("link", { name: "conformance.html" }).click();
  await expect(page).toHaveURL(CONFORMANCE_PAGE_URL);
  await expect(page.locator("#conformance-run-all")).toBeEnabled();
});
