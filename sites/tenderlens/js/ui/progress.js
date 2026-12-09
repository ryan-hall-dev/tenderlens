// @ts-check
/**
 * Screen 2 progress list (DESIGN.md "Progress list", docs/design/screens/Consent.dc.html):
 * one row per market supplier with a status dot and status text, derived from the store
 * (consent answers, captured receipts, final supplier statuses) and the open permission card.
 */

import { hostOf } from "./check.js";
import { createElement, describeBidForHeading } from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").UiLocalState} UiLocalState */
/** @typedef {import("./shell.js").ViewUpdater} ViewUpdater */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Supplier} Supplier */

/** @typedef {'green' | 'amber' | 'grey' | 'red'} StatusTone */

/**
 * Status of one market supplier for the progress list and the agent panel.
 * @param {Supplier} supplier
 * @param {TenderLensState} state
 * @param {string | null} openPermissionCardOrigin origin whose card is open, if any
 * @returns {{tone: StatusTone, text: string}}
 */
export function describeMarketSupplierStatus(supplier, state, openPermissionCardOrigin) {
  if (!supplier.included) return { tone: "grey", text: `Left out: ${supplier.excludeReason ?? "no reason given"}` };

  const finalStatus = state.results?.supplierStatuses.find((supplierStatus) => supplierStatus.supplierId === supplier.id);
  if (finalStatus) {
    switch (finalStatus.status) {
      case "used": {
        const matchedCount = state.results?.supplierMatchCounts[supplier.id] ?? 0;
        return { tone: "green", text: `Replied · ${matchedCount} of ${state.results?.lines.length ?? 0} matched` };
      }
      case "declined":
        return { tone: "grey", text: "Declined, not used" };
      case "excluded":
        return { tone: "grey", text: `Left out: ${finalStatus.statusReason ?? "no reason given"}` };
      case "could_not_read_reply":
        return { tone: "red", text: "Couldn't read reply" };
      case "no_reply":
        return { tone: "red", text: finalStatus.statusReason ? `Not completed: ${finalStatus.statusReason}` : "No reply in time" };
      case "no_delivery":
        return { tone: "grey", text: `Replied · doesn't deliver to ${state.tender?.deliveryTown ?? "the delivery town"}` };
    }
  }

  if (openPermissionCardOrigin === supplier.origin) return { tone: "amber", text: "Waiting for your permission" };
  const receipt = state.receipts[supplier.origin];
  if (receipt) {
    const matchedCount = receipt.items.filter((item) => item.match === "exact" || item.match === "close").length;
    return { tone: "green", text: `Replied · ${matchedCount} of ${receipt.items.length} matched` };
  }
  const askFailureReason = state.supplierAskFailureReasons[supplier.origin];
  if (askFailureReason) return { tone: "red", text: `Not completed: ${askFailureReason}` };
  const approval = state.consent.approvals[supplier.origin];
  if (approval?.choice === "decline") return { tone: "grey", text: "Declined, not used" };
  if (state.run.status === "running" && approval) return { tone: "amber", text: "Asked, waiting for reply" };
  // A failed run never got this far (budget, provider or start errors, or a timeout).
  if (state.run.status === "failed") return { tone: "red", text: "Not completed" };
  if (state.run.status === "awaiting_consent" && approval) return { tone: "grey", text: "Allowed, queued" };
  return { tone: "grey", text: "Queued" };
}

/**
 * @param {HTMLElement} container `#view-progress`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountProgressView(container, { showView }) {
  const eyebrow = createElement("p", { className: "eyebrow" });
  const heading = createElement("h1", { className: "page-title page-title--medium", text: "Asking market supplier sites for prices…" });
  const summary = createElement("p", { className: "progress-summary", attributes: { role: "status" } });
  const list = createElement("ul", { className: "card progress-list", attributes: { "aria-label": "Market supplier progress" } });
  const failure = createElement("div", { className: "notice notice--error", attributes: { role: "alert" } });
  const failureText = createElement("p");
  failure.append(
    failureText,
    createElement("button", { className: "button button--secondary", text: "Back to the check", attributes: { type: "button" }, listeners: { click: () => showView("check") } }),
  );

  container.replaceChildren(
    createElement("div", { className: "page-narrow" }, [
      createElement("div", {}, [eyebrow, heading]),
      summary,
      failure,
      list,
      createElement("p", {
        className: "field-help",
        text: "Limits per check: 4 market supplier sites, 1 request each, 90 seconds. Your AI key is never sent to a market supplier.",
      }),
    ]),
  );

  let renderedRowsKey = "";
  return (state, ui) => {
    const lineCount = state.schedule?.lines.length ?? 0;
    eyebrow.textContent = `${describeBidForHeading(state, ui)} · ${lineCount} lines`;

    const failed = state.run.status === "failed";
    heading.textContent = failed
      ? "The price check stopped"
      : state.run.status === "done"
        ? "Market supplier replies"
        : "Asking market supplier sites for prices…";
    failure.hidden = !failed;
    // The page-level run-status message already shows this failure (with its recovery
    // button); repeat the run's error here only when that message is not about this run.
    const runStatusShowsThisFailure = ui.lastRunStatus?.status === "failed" && ui.lastRunStatus.turn === "price-check" && ui.lastRunStatus.runId === state.run.id;
    failureText.textContent = failed && !runStatusShowsThisFailure ? (state.run.error ?? "The price check stopped.") : "";
    failureText.hidden = failureText.textContent === "";

    const rows = state.suppliers.map((supplier) => ({ supplier, ...describeMarketSupplierStatus(supplier, state, ui.openPermissionCardOrigin) }));
    const rowsKey = JSON.stringify(rows.map((row) => [row.supplier.id, row.tone, row.text]));
    if (rowsKey !== renderedRowsKey) {
      renderedRowsKey = rowsKey;
      list.replaceChildren(
        ...rows.map(({ supplier, tone, text }) =>
          createElement("li", { className: "progress-list__row", attributes: { "data-market-supplier-id": supplier.id } }, [
            createElement("span", { className: "status-dot", attributes: { "data-tone": tone, "aria-hidden": "true" } }),
            createElement("div", { className: "progress-list__name" }, [
              createElement("p", { className: "progress-list__title", text: supplier.name }),
              createElement("p", { className: "progress-list__host num", text: hostOf(supplier.origin) }),
            ]),
            createElement("p", { className: "progress-list__status", text }),
          ]),
        ),
      );
      const asked = rows.filter((row) => row.supplier.included);
      const replied = asked.filter((row) => row.text.startsWith("Replied"));
      summary.textContent = `${replied.length} of ${asked.length} market suppliers replied.`;
    }
  };
}
