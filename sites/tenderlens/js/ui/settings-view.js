// @ts-check
/**
 * Screen 5 "AI model settings" (DESIGN.md screen 5, docs/design/screens/Settings.dc.html).
 *
 * Inserts our content before the runtime's own settings slot (`[data-ns-slot="settings"]`,
 * which handles own-key entry, Connect buttons and "Delete setup") and the existing
 * "Session activity" section in `#view-settings`; it never replaces them.
 *
 * - Site-paid card with a usage bar from the publisher-funded proxy's `GET /usage`
 *   (proxy/README.md: micro-dollars; "spent" includes in-flight reservations). The fetch
 *   has a timeout and never blocks the page: on failure or offline it says "Usage
 *   unavailable".
 * - A short own-key (BYOK) explanation above the runtime slot.
 * - "Forget always-allow choices", calling the injected `forgetAlwaysAllow`.
 *
 * Built with DOM APIs only (Trusted Types safe).
 */

import { createElement, requireElement } from "./shell.js";

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */

/** Publisher-funded proxy; build-env.mjs substitutes the environment's URL. */
const PROXY_USAGE_URL = "%%PROXY_URL%%/usage";
const PROXY_ROUTER_URL = "%%PROXY_URL%%/v1";
const USAGE_FETCH_TIMEOUT_MILLISECONDS = 5000;

/**
 * The part of `GET /usage` the usage bar needs, validated.
 * @typedef {object} TodayUsage
 * @property {number} spentMicrodollars
 * @property {number} capMicrodollars
 * @property {boolean} budgetAvailable
 */

/**
 * Validates a `GET /usage` body. Returns null when it isn't the documented shape, so a
 * changed or broken proxy shows "usage unavailable" instead of a wrong bar.
 * @param {unknown} body
 * @returns {TodayUsage | null}
 */
export function readTodayUsage(body) {
  if (body === null || typeof body !== "object") return null;
  const { today, budget_available: budgetAvailable } = /** @type {Record<string, any>} */ (body);
  const spentMicrodollars = today?.spent_microdollars;
  const capMicrodollars = today?.cap_microdollars;
  if (!Number.isSafeInteger(spentMicrodollars) || spentMicrodollars < 0) return null;
  if (!Number.isSafeInteger(capMicrodollars) || capMicrodollars <= 0) return null;
  if (typeof budgetAvailable !== "boolean") return null;
  return { spentMicrodollars, capMicrodollars, budgetAvailable };
}

/**
 * Whole percent of today's cap used, 0–100.
 * @param {TodayUsage} usage
 */
export function percentOfTodayUsed(usage) {
  return Math.min(100, Math.round((usage.spentMicrodollars / usage.capMicrodollars) * 100));
}

/**
 * Fetches today's usage. Never throws: any failure is `{ ok: false, reason }`.
 * @param {{ fetchImplementation?: typeof fetch, timeoutMilliseconds?: number }} [options]
 * @returns {Promise<{ ok: true, usage: TodayUsage } | { ok: false, reason: 'offline' | 'unavailable' }>}
 */
export async function fetchTodayUsage({ fetchImplementation = fetch, timeoutMilliseconds = USAGE_FETCH_TIMEOUT_MILLISECONDS } = {}) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, reason: "offline" };
  try {
    const response = await fetchImplementation(PROXY_USAGE_URL, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMilliseconds),
    });
    if (!response.ok) return { ok: false, reason: "unavailable" };
    const usage = readTodayUsage(await response.json());
    return usage ? { ok: true, usage } : { ok: false, reason: "unavailable" };
  } catch {
    // Network error, timeout or invalid JSON: the bar is informative only, so say so and move on.
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * @param {{ store: TenderLensStore, forgetAlwaysAllow: () => void }} options
 */
export function mountSettingsView({ store, forgetAlwaysAllow }) {
  if (!store || typeof store.getState !== "function" || typeof store.subscribe !== "function") {
    throw new Error("mountSettingsView: pass the TenderLens store from createStore().");
  }
  if (typeof forgetAlwaysAllow !== "function") throw new Error("mountSettingsView: pass forgetAlwaysAllow (js/agent/consent.js).");
  const container = requireElement("#view-settings");
  const runtimeSettingsSlot = requireElement('[data-ns-slot="settings"]', container);
  requireElement("#activity-log", container);

  const usage = createUsageBar();
  const forgetPanel = createForgetPanel(forgetAlwaysAllow);

  const intro = createElement("div", { className: "settings-intro" }, [
    createElement("h1", { className: "page-title page-title--settings", text: "AI model settings" }),
    createElement("p", { className: "page-lead page-lead--small", text: "The agents run in your browser. Choose who pays for the AI model they use." }),
  ]);
  const sitePaidCard = createElement("section", { className: "card settings-card settings-card--selected", attributes: { "aria-labelledby": "settings-site-paid-heading" } }, [
    createElement("h2", { className: "settings-card__title", text: "Site-paid (default)", attributes: { id: "settings-site-paid-heading" } }),
    createElement("p", { className: "settings-card__text", text: "TenderLens pays for model use in this demo, up to a daily limit. No key needed." }),
    usage.element,
    createElement("p", { className: "settings-card__router num", text: `Router: ${PROXY_ROUTER_URL}` }),
  ]);
  const ownKeyCard = createElement("section", { className: "card settings-card", attributes: { "aria-labelledby": "settings-own-key-heading" } }, [
    createElement("h2", { className: "settings-card__title", text: "Use your own key", attributes: { id: "settings-own-key-heading" } }),
    createElement("p", {
      className: "settings-card__text",
      text: "Use an Otari or OpenRouter key; this site's security policy blocks other routers. Use a key with a low spending limit. Set it up below; when the free daily budget is used up, this is how you keep going.",
    }),
    createElement("p", {
      className: "settings-card__text",
      text: "Your key is saved in this browser and sent only to the router you choose. It is never sent to market supplier sites and never appears in prompts, reports or the check record.",
    }),
  ]);

  container.insertBefore(intro, runtimeSettingsSlot);
  container.insertBefore(sitePaidCard, runtimeSettingsSlot);
  container.insertBefore(ownKeyCard, runtimeSettingsSlot);
  container.insertBefore(forgetPanel.element, runtimeSettingsSlot);
  container.classList.add("settings-view");

  store.subscribe(forgetPanel.update);
  forgetPanel.update(store.getState());

  // Refresh the bar whenever the view is shown; the first load happens now.
  usage.refresh();
  new MutationObserver(() => {
    if (!container.hidden) usage.refresh();
  }).observe(container, { attributes: true, attributeFilter: ["hidden"] });
}

function createUsageBar() {
  const fill = createElement("span", { className: "usage-bar__fill" });
  const track = createElement("span", { className: "usage-bar__track", attributes: { "aria-hidden": "true" } }, [fill]);
  const text = createElement("span", { className: "usage-bar__text", text: "Checking today's usage…" });
  const element = createElement("p", { className: "usage-bar", attributes: { role: "status", "aria-live": "polite" } }, [track, text]);
  let requestInFlight = false;

  async function refresh() {
    if (requestInFlight) return;
    requestInFlight = true;
    element.dataset.state = "loading";
    try {
      const outcome = await fetchTodayUsage();
      if (!outcome.ok) {
        element.dataset.state = "unavailable";
        fill.style.width = "0%";
        text.textContent = outcome.reason === "offline" ? "Usage unavailable: you seem to be offline." : "Usage unavailable right now. The site-paid model may still work.";
        return;
      }
      const percentUsed = percentOfTodayUsed(outcome.usage);
      element.dataset.state = outcome.usage.budgetAvailable ? "available" : "used-up";
      fill.style.width = `${percentUsed}%`;
      text.textContent = outcome.usage.budgetAvailable
        ? `${percentUsed}% of today's limit used`
        : "Today's free budget is used up. Add your own key below to keep going.";
    } finally {
      requestInFlight = false;
    }
  }
  return { element, refresh };
}

/** @param {() => void} forgetAlwaysAllow */
function createForgetPanel(forgetAlwaysAllow) {
  const countText = createElement("p", { className: "settings-card__text" });
  const message = createElement("p", { className: "settings-forget__message", attributes: { role: "status" } });
  const button = /** @type {HTMLButtonElement} */ (
    createElement("button", { className: "button button--secondary", text: "Forget “always allow” choices", attributes: { type: "button" } })
  );
  button.addEventListener("click", () => {
    forgetAlwaysAllow();
    message.textContent = "Done. TenderLens will show the permission card again before contacting each market supplier site.";
  });
  const element = createElement("section", { className: "card settings-card settings-forget", attributes: { "aria-labelledby": "settings-forget-heading" } }, [
    createElement("h2", { className: "settings-card__title", text: "Market supplier permissions", attributes: { id: "settings-forget-heading" } }),
    countText,
    createElement("div", { className: "button-row" }, [button]),
    message,
  ]);

  /** @param {TenderLensState} state */
  function update(state) {
    const alwaysAllowedNames = Object.values(state.consent.approvals)
      .filter((approval) => approval.choice === "always")
      .map((approval) => state.suppliers.find((supplier) => supplier.origin === approval.peerOrigin)?.name ?? approval.peerOrigin);
    countText.textContent =
      alwaysAllowedNames.length === 0
        ? "No market supplier site is set to “always allow”. You'll see a permission card before each one is contacted."
        : `Always allowed: ${alwaysAllowedNames.join(", ")}. They are asked without a card while the request is exactly the same.`;
  }
  return { element, update };
}
