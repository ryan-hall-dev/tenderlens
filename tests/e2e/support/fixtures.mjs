// @ts-check
/* global document, location -- used inside page.evaluate / addInitScript callbacks, which run in the browser */
/**
 * Playwright fixtures for the TenderLens e2e suite. Every test gets:
 * - a reset scripted router (records, injected failures, expected visitor key);
 * - `guards`: what the browser and router saw, checked after EVERY test:
 *   - no `securitypolicyviolation` in any frame (an init script reports them);
 *   - no uncaught page errors;
 *   - no Authorization header, and no cookie or body carrying a key, sent to a market
 *     supplier origin (a request whose full headers never arrive is checked with its
 *     provisional headers, marked `headersAreProvisional` and noted in `testInfo.annotations`);
 *   - independent of request capture: no cookie the browser holds for a market supplier origin
 *     contains the visitor key, and none is the runtime's BYOK profile cookie;
 *   - the bidder name and tender number of either sample bid never reach the model router
 *     or a market supplier origin;
 *   - the Worker never sends the router an Authorization other than its dummy key (so the
 *     real key in proxy/.dev.vars is not picked up), and the visitor's own key only ever
 *     arrives on direct BYOK calls.
 */

import { readFileSync } from "node:fs";
import { test as base, expect } from "playwright/test";

const environments = JSON.parse(readFileSync(new URL("../../../config/environments.json", import.meta.url), "utf8"));
/** @type {Record<string, string>} */
export const LOCAL_SITE_ORIGINS = environments.environments.local.siteOrigins;
export const TENDERLENS_ORIGIN = LOCAL_SITE_ORIGINS.tenderlens;
export const PROXY_ORIGIN = environments.environments.local.proxyUrl;
export const ROUTER_ORIGIN = new URL(environments.environments.local.byokRouterBaseUrl).origin;
export const SUPPLIER_ORIGINS = Object.entries(LOCAL_SITE_ORIGINS)
  .filter(([siteId]) => siteId !== "tenderlens")
  .map(([, origin]) => origin);

/** @param {string} relativePath from the repository root */
export function readRepositoryJson(relativePath) {
  return JSON.parse(readFileSync(new URL(`../../../${relativePath}`, import.meta.url), "utf8"));
}

export const EXPECTED_BID_A = readRepositoryJson("data/expected/bid-a.json");
export const EXPECTED_BID_B = readRepositoryJson("data/expected/bid-b.json");
/** How long the guards wait for a market supplier request's full headers (see the request listener). */
const FULL_HEADERS_WAIT_MILLISECONDS = 10_000;
/** The cookie in which the runtime mirrors saved BYOK profiles, with keys, on loopback hosts (runtime/byok.js). */
const RUNTIME_BYOK_COOKIE_NAME = "nsweb_byok_profiles_v1";

/** Text that must never reach the model or a market supplier (privacy decision in the plan). */
export const PRIVATE_TENDER_TEXTS = [...new Set([EXPECTED_BID_A, EXPECTED_BID_B].flatMap((expected) => [expected.tender.bidderName, expected.tender.tenderNumber]))];

/** A fake visitor key for the BYOK test; never a real one. */
export const TEST_VISITOR_API_KEY = "fake-fake-fake-fake";

/**
 * @typedef {import("../../mock-router/scripted-router.mjs").ChatRecord} ChatRecord
 * @typedef {{url: string, method: string, headers: Record<string, string>, postData: string, headersAreProvisional: boolean}} ObservedRequest
 * @typedef {object} Guards
 * @property {string[]} cspViolations
 * @property {string[]} pageErrors
 * @property {Promise<ObservedRequest>[]} supplierRequestPromises
 * @property {(origin: string, sinceMilliseconds?: number) => Promise<ObservedRequest[]>} requestsTo
 * @property {number[]} supplierRequestTimes parallel to supplierRequestPromises
 */

/** @returns {Promise<ChatRecord[]>} */
export async function readRouterRecords() {
  const response = await fetch(`${ROUTER_ORIGIN}/mock-router/records`);
  if (!response.ok) throw new Error(`Router records: HTTP ${response.status}`);
  return response.json();
}

/** @param {object} control see scripted-router.mjs */
export async function controlRouter(control) {
  const response = await fetch(`${ROUTER_ORIGIN}/mock-router/control`, { method: "POST", body: JSON.stringify(control) });
  if (!response.ok) throw new Error(`Router control: HTTP ${response.status} ${await response.text()}`);
}

async function resetRouter() {
  const response = await fetch(`${ROUTER_ORIGIN}/mock-router/reset`, { method: "POST" });
  if (!response.ok) throw new Error(`Router reset: HTTP ${response.status}`);
}

const CSP_MARKER = "[e2e-securitypolicyviolation]";

/** @param {string} text */
function safelyDecodeURIComponent(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** @type {import("playwright/test").Fixtures<{guards: Guards}, {}, import("playwright/test").PlaywrightTestArgs & import("playwright/test").PlaywrightTestOptions, import("playwright/test").PlaywrightWorkerArgs & import("playwright/test").PlaywrightWorkerOptions>} */
const guardFixtures = {
    guards: [
      async ({ context }, use, testInfo) => {
        await resetRouter();
        await context.addInitScript((marker) => {
          document.addEventListener("securitypolicyviolation", (event) => {
            console.error(`${marker} ${JSON.stringify({ directive: event.violatedDirective, blocked: event.blockedURI, source: event.sourceFile, document: location.href })}`);
          });
        }, CSP_MARKER);

        /** @type {Guards} */
        const guards = {
          cspViolations: [],
          pageErrors: [],
          supplierRequestPromises: [],
          supplierRequestTimes: [],
          async requestsTo(origin, sinceMilliseconds = 0) {
            const requests = await Promise.all(guards.supplierRequestPromises);
            return requests.filter((request, index) => new URL(request.url).origin === origin && guards.supplierRequestTimes[index] >= sinceMilliseconds);
          },
        };
        context.on("console", (message) => {
          if (message.text().startsWith(CSP_MARKER)) guards.cspViolations.push(message.text());
        });
        context.on("page", (page) => page.on("pageerror", (error) => guards.pageErrors.push(String(error))));
        context.on("request", (request) => {
          if (!SUPPLIER_ORIGINS.includes(new URL(request.url()).origin)) return;
          guards.supplierRequestTimes.push(Date.now());
          /** @type {ObservedRequest} */
          const requestWithProvisionalHeaders = { url: request.url(), method: request.method(), headers: request.headers(), postData: request.postData() ?? "", headersAreProvisional: true };
          /** @type {ReturnType<typeof setTimeout> | undefined} */
          let fullHeadersTimer;
          guards.supplierRequestPromises.push(
            Promise.race([
              request.allHeaders().then((headers) => ({ ...requestWithProvisionalHeaders, headers, headersAreProvisional: false })),
              // allHeaders() never settles for a request the browser drops unfinished (seen
              // rarely for a bridge iframe at the end of a test), which hung the teardown. Such a
              // request is still checked, with the headers the page set (incl. Authorization),
              // but those lack browser-added ones such as Cookie: the cookie-jar check below
              // covers that gap.
              new Promise((resolve) => {
                fullHeadersTimer = setTimeout(() => {
                  testInfo.annotations.push({ type: "provisional-headers", description: `Full headers never arrived for ${request.method()} ${request.url()}; checked with the headers the page set.` });
                  resolve(requestWithProvisionalHeaders);
                }, FULL_HEADERS_WAIT_MILLISECONDS);
              }),
            ]).finally(() => clearTimeout(fullHeadersTimer)),
          );
        });

        await use(guards);

        expect(guards.cspViolations, "Content-Security-Policy violations").toEqual([]);
        expect(guards.pageErrors, "uncaught page errors").toEqual([]);
        const supplierRequests = await Promise.all(guards.supplierRequestPromises);
        for (const request of supplierRequests) {
          const requestText = `${request.url}\n${request.postData}\n${request.headers.cookie ?? ""}`;
          expect(request.headers.authorization, `Authorization sent to ${request.url}`).toBeUndefined();
          expect(requestText, `key sent to ${request.url}`).not.toContain(TEST_VISITOR_API_KEY);
          for (const privateText of PRIVATE_TENDER_TEXTS) {
            expect(requestText, `bidder name or tender number sent to ${request.url}`).not.toContain(privateText);
            expect(requestText).not.toContain(encodeURIComponent(privateText));
          }
        }
        const supplierCookies = await context.cookies(SUPPLIER_ORIGINS);
        for (const cookie of supplierCookies) {
          expect(cookie.name, `runtime BYOK cookie for market supplier host ${cookie.domain}`).not.toBe(RUNTIME_BYOK_COOKIE_NAME);
          for (const cookieText of [cookie.value, safelyDecodeURIComponent(cookie.value)]) {
            expect(cookieText, `visitor key in cookie ${cookie.name} for market supplier host ${cookie.domain}`).not.toContain(TEST_VISITOR_API_KEY);
          }
        }
        const routerRecords = await readRouterRecords();
        for (const record of routerRecords) {
          expect(record.authorization, "Authorization the router received").not.toBe("unrecognised");
          for (const privateText of PRIVATE_TENDER_TEXTS) {
            expect(record.requestBody, `bidder name or tender number in a ${record.role} model request`).not.toContain(privateText);
          }
        }
      },
      { auto: true },
    ],
};

export const test = base.extend(guardFixtures);

export { expect };
