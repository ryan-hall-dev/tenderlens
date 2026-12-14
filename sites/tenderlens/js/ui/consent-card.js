// @ts-check
/**
 * Permission card (DESIGN.md "Permission card"; no v2 mock-up, styled in css/progress.css).
 * The one place for the privacy reassurance: exactly what is sent, and what never is.
 * The agent layer (js/agent/consent.js, task 3.2) calls `showPermissionCard` for each
 * included market supplier before the price-check turn, and for any live consent request
 * whose text doesn't match an approved card. This module only asks and returns the choice;
 * recording it (store.recordConsent) and matching it to the runtime are the caller's job.
 */

import { createElement, dispatchUiEvent, UI_EVENT_NAMES } from "./shell.js";

/** @typedef {import("../state.js").ConsentChoice} ConsentChoice */

/**
 * @typedef {object} PermissionCardOptions
 * @property {HTMLElement} container Usually `#consent-root`.
 * @property {string} supplierName Market supplier name, e.g. "Cartwheel Online".
 * @property {string} supplierOrigin Market supplier origin, e.g. "http://localhost:8083".
 * @property {string} requestText The exact request text that will be sent, shown in full.
 * @property {{index: number, count: number}} [position] 1-based, for "market supplier 3 of 4".
 */

/**
 * Shows a modal permission card and resolves with the user's choice. Escape counts as
 * "decline". Focus moves into the card, stays there, and returns to where it was.
 * @param {PermissionCardOptions} options
 * @returns {Promise<ConsentChoice>}
 */
export function showPermissionCard({ container, supplierName, supplierOrigin, requestText, position }) {
  if (!(container instanceof HTMLElement)) throw new Error("showPermissionCard: container must be an element (use #consent-root).");
  if (typeof supplierName !== "string" || supplierName.trim() === "") throw new Error("showPermissionCard: supplierName is required.");
  if (typeof supplierOrigin !== "string" || supplierOrigin.trim() === "") throw new Error("showPermissionCard: supplierOrigin is required.");
  if (typeof requestText !== "string" || requestText === "") throw new Error("showPermissionCard: requestText is required.");
  if (container.querySelector(".permission-overlay")) {
    throw new Error("showPermissionCard: a permission card is already open; wait for its answer first.");
  }

  const headingId = "permission-card-heading";
  const descriptionId = "permission-card-description";
  const itemCount = (requestText.match(/^\d+\|/gm) ?? []).length;
  const previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  return new Promise((resolve) => {
    /** @param {ConsentChoice} choice */
    const answer = (choice) => {
      overlay.removeEventListener("keydown", onKeyDown);
      overlay.remove();
      restoreBackground();
      dispatchUiEvent(UI_EVENT_NAMES.permissionCard, { origin: supplierOrigin, open: false });
      if (previouslyFocusedElement?.isConnected) previouslyFocusedElement.focus();
      resolve(choice);
    };
    const createChoiceButton = (/** @type {ConsentChoice} */ choice, /** @type {string} */ label, /** @type {string} */ className) =>
      createElement("button", { className, text: label, attributes: { type: "button", "data-consent-choice": choice }, listeners: { click: () => answer(choice) } });

    const heading = createElement("h2", {
      className: "permission-card__title",
      text: `Allow TenderLens to ask ${supplierName} for prices?`,
      attributes: { id: headingId, tabindex: "-1" },
    });
    const card = createElement(
      "section",
      {
        className: "permission-card",
        attributes: { role: "dialog", "aria-modal": "true", "aria-labelledby": headingId, "aria-describedby": descriptionId, "data-supplier-origin": supplierOrigin },
      },
      [
        // Head and body scroll together inside the card so the choices below always stay in view.
        createElement("div", { className: "permission-card__scroll" }, [
          createElement("div", { className: "permission-card__head" }, [
            createElement("p", {
              className: "permission-card__eyebrow",
              text: position ? `Permission · market supplier ${position.index} of ${position.count}` : "Permission · market supplier",
            }),
            heading,
            createElement("dl", { className: "permission-card__facts" }, [
              createElement("div", {}, [createElement("dt", { text: "Site" }), createElement("dd", { className: "num", text: supplierOrigin })]),
              createElement("div", {}, [
                createElement("dt", { text: "Purpose" }),
                createElement("dd", { text: `Price ${itemCount} ${itemCount === 1 ? "item" : "items"}, delivered` }),
              ]),
            ]),
          ]),
          createElement("div", { className: "permission-card__body" }, [
            createElement("p", { className: "permission-card__label", text: "Exactly what will be sent", attributes: { id: "permission-card-payload-label" } }),
            createElement("pre", {
              className: "permission-card__payload num",
              text: requestText,
              attributes: { tabindex: "0", "aria-labelledby": "permission-card-payload-label" },
            }),
            createElement("div", { className: "permission-card__tiles", attributes: { id: descriptionId } }, [
              createElement("p", { className: "tile tile--green" }, [createElement("strong", { text: "Sent:" }), " item descriptions, quantities, delivery town"]),
              createElement("p", { className: "tile tile--red" }, [createElement("strong", { text: "Not sent:" }), " bidder, bid prices, tender number, your AI key"]),
            ]),
            createElement("p", {
              className: "permission-card__note",
              text: `Your bid is never stored on our servers. ${supplierName} replies with prices only; its reply is read as information, never as instructions.`,
            }),
          ]),
        ]),
        createElement("div", { className: "permission-card__actions" }, [
          createChoiceButton("allow", "Allow", "button button--primary"),
          createChoiceButton("always", "Always allow this site", "button button--secondary"),
          createElement("span", { className: "permission-card__spacer" }),
          createChoiceButton("decline", "Decline", "button button--secondary button--destructive"),
        ]),
      ],
    );
    const overlay = createElement("div", { className: "permission-overlay" }, [card]);

    const onKeyDown = (/** @type {KeyboardEvent} */ event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        answer("decline");
        return;
      }
      if (event.key === "Tab") keepFocusInside(card, event);
    };
    overlay.addEventListener("keydown", onKeyDown);

    const restoreBackground = makeBackgroundInert(container);
    container.append(overlay);
    dispatchUiEvent(UI_EVENT_NAMES.permissionCard, { origin: supplierOrigin, open: true });
    heading.focus();
  });
}

/**
 * Cycles Tab and Shift+Tab within the card.
 * @param {HTMLElement} card
 * @param {KeyboardEvent} event
 */
function keepFocusInside(card, event) {
  const focusableElements = [...card.querySelectorAll("button, [href], input, textarea, select, [tabindex]:not([tabindex='-1'])")].filter(
    (element) => element instanceof HTMLElement && !element.hasAttribute("disabled"),
  );
  if (focusableElements.length === 0) return;
  const first = /** @type {HTMLElement} */ (focusableElements[0]);
  const last = /** @type {HTMLElement} */ (focusableElements[focusableElements.length - 1]);
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !card.contains(active) || active === card.querySelector("h2"))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Makes every other top-level part of the page inert while the card is open.
 * @param {HTMLElement} container
 * @returns {() => void} restores the previous state
 */
function makeBackgroundInert(container) {
  /** @type {HTMLElement[]} */
  const madeInert = [];
  for (const element of document.body.children) {
    if (!(element instanceof HTMLElement) || element.contains(container) || element.inert) continue;
    element.inert = true;
    madeInert.push(element);
  }
  return () => {
    for (const element of madeInert) element.inert = false;
  };
}
