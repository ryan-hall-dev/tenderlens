// @ts-check
/**
 * Site chrome on all five sites: every page (404 included) links its own SVG tab icon, so the
 * browser never asks for /favicon.ico; and the runtime's technical bits a visitor does not
 * need (the Developer toggle, the neutral "awaiting verification" badge) stay hidden.
 */

import { expect, LOCAL_SITE_ORIGINS, test } from "./support/fixtures.mjs";

const TENDERLENS_PAGE_PATHS = ["/", "/how-it-works.html", "/verify.html", "/conformance.html", "/404.html"];
const SUPPLIER_PAGE_PATHS = ["/", "/404.html"];
const FAVICON_PATH = "/favicon.svg";

// Full Chromium in new headless mode loads tab icons like a desktop browser; the default
// headless shell never asks for one, so it could not show which icon a page asks for.
test.use({ channel: "chromium" });

/** Every page of every site, as [siteId, origin, path]. */
const EVERY_PAGE = Object.entries(LOCAL_SITE_ORIGINS).flatMap(([siteId, origin]) =>
  (siteId === "tenderlens" ? TENDERLENS_PAGE_PATHS : SUPPLIER_PAGE_PATHS).map((pagePath) => /** @type {const} */ ([siteId, origin, pagePath])),
);

test("every page of every site loads its own SVG tab icon; /favicon.ico is never requested", async ({ page, guards }) => {
  /** @type {string[]} */
  const faviconIcoRequests = [];
  page.context().on("request", (request) => {
    if (new URL(request.url()).pathname === "/favicon.ico") faviconIcoRequests.push(request.url());
  });
  for (const [siteId, origin, pagePath] of EVERY_PAGE) {
    const iconUrl = `${origin}${FAVICON_PATH}`;
    const iconRequestedByTheBrowser = page.waitForRequest(iconUrl);
    await page.goto(`${origin}${pagePath}`);
    const iconLinks = page.locator('link[rel="icon"]');
    await expect(iconLinks, `${siteId} ${pagePath}`).toHaveCount(1);
    await expect(iconLinks).toHaveAttribute("type", "image/svg+xml");
    const iconResponse = await (await iconRequestedByTheBrowser).response();
    expect(iconResponse?.status(), `${siteId} ${pagePath}`).toBe(200);
    expect(iconResponse?.headers()["content-type"]).toBe("image/svg+xml");
    expect(await iconResponse?.text()).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  }
  expect(faviconIcoRequests).toEqual([]);
  expect(guards.cspViolations).toEqual([]);
});

test("the chat on every site hides the Developer toggle and the neutral 'awaiting verification' badge", async ({ page }) => {
  for (const [siteId, origin] of Object.entries(LOCAL_SITE_ORIGINS)) {
    await page.goto(`${origin}/`);
    const developerToggle = page.locator("#agent-app #ns-devtoggle");
    await expect(developerToggle, siteId).toBeAttached({ timeout: 60_000 });
    await expect(developerToggle, siteId).toBeHidden();
    const pendingBadge = page.locator("#agent-app .ns-llmbadge.pending");
    await expect(pendingBadge, siteId).toBeAttached();
    await expect(pendingBadge, siteId).toBeHidden();
  }
});

// The buyer's chat is only on screen with results (price-check.spec.mjs checks its badge after a
// real reply); a supplier chat is on screen at once, so it shows every state the runtime draws.
test("badges that matter stay visible: verified model, error and mock states", async ({ page }) => {
  await page.goto(`${LOCAL_SITE_ORIGINS.bulkline}/`);
  const badge = page.locator("#agent-app .ns-llmbadge");
  await expect(badge).toBeAttached({ timeout: 60_000 });
  for (const visibleState of ["real", "error", "mock"]) {
    // The runtime switches the badge's class after a model reply (runtime/ui.js); the site CSS
    // must hide only the pending state, so each other state is shown as the runtime draws it.
    await badge.evaluate((element, state) => element.setAttribute("class", `ns-llmbadge ${state}`), visibleState);
    await expect(badge, visibleState).toBeVisible();
  }
});
