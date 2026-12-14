// @ts-check
/**
 * "Evidence report and clarification request" (DESIGN.md "Report and letter"; no v2 mock-up),
 * rendered into `#view-report`: a dark band header, then the report and letter as sober white
 * documents (css/report.css) that print in black and white (css/print.css).
 *
 * - The report document: Summary, flagged-line table, Method (delivery rule), Limitations,
 *   changes from policy and exclusions (each with its reason), Integrity, Annex A (market
 *   supplier evidence per line) and Annex B (full SHA-256 hashes). print.css prints it.
 * - The clarification request preview: code renders addressee, line list and prices
 *   (letter.js); the model wrote only the neutral prose paragraphs in `state.reportDraft`.
 * - The approval box: one button per file, each a direct user action (no model involved):
 *   "Save report (PDF)" opens the print dialog; "Download clarification request" and
 *   "Download check record" call the injected `exportReportFiles` for exactly one file. One
 *   click starts at most one download, because browsers may block a second download from
 *   the same click. Nothing downloads before a click, and every button is disabled, with
 *   the reason shown, while results are stale or the fingerprint isn't ready.
 *
 * Built with DOM APIs only (Trusted Types safe). Every number comes from the store.
 */

import { findExportRefusal, savedFileNameFor } from "../agent/export.js";
import { formatClarificationLetterText, renderClarificationLetter, selectLinesNeedingExplanation } from "../agent/letter.js";
import { formatAmountAbovePercentOfBidTotal, formatPercentAboveTopOfRange } from "../fair-range.js";
import { SAMPLE_BIDS, SETTING_LABELS, hostOf } from "./check.js";
import { RATING_PRESENTATION } from "./results.js";
import { UI_EVENT_NAMES, createElement, dispatchUiEvent, formatPercentFromBasisPoints, formatRandFromCents, requireElement, setLinkOpensInNewTab } from "./shell.js";

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Results} Results */
/** @typedef {import("../state.js").Supplier} Supplier */
/** @typedef {import("../fair-range.js").RatedLine} RatedLine */
/** @typedef {import("../fair-range.js").SupplierStatus} SupplierStatus */
/** @typedef {import("../agent/letter.js").ClarificationLetter} ClarificationLetter */

/**
 * The export function from js/agent/export.js, injected so this view never decides what a
 * file contains. Returns (or resolves to) the outcome; a refusal saves nothing.
 * @typedef {(request: { store: TenderLensStore, fileNames: string[] }) =>
 *   ({ ok: true, downloadStarted: string } | { ok: false, reason: string }) |
 *   Promise<{ ok: true, downloadStarted: string } | { ok: false, reason: string }>} ExportReportFiles
 */

/** Export file names understood by exportReportFiles (js/agent/export.js EXPORT_FILE_NAMES). */
const CLARIFICATION_REQUEST_FILE_NAME = "clarification-request.txt";
const CHECK_RECORD_FILE_NAME = "check-record.json";

/** Why a market supplier wasn't used, as printed in the report. */
const UNUSED_SUPPLIER_DESCRIPTIONS = /** @type {Record<string, string>} */ ({
  declined: "declined on the permission card, not asked",
  could_not_read_reply: "reply couldn't be read, not used",
  no_reply: "no reply in time, not used",
  no_delivery: "doesn't deliver to the delivery town, not used",
});

/**
 * @param {number} count
 * @param {string} singular
 * @param {string} plural
 */
function pluralise(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * @param {string} setting
 * @param {number} value
 */
function formatSettingValue(setting, value) {
  return setting === "smallOrderBelowQuantity" ? `${value} units` : `${formatPercentFromBasisPoints(value)}%`;
}

/** @param {string} text */
function money(text) {
  return createElement("span", { className: "num", text });
}

/**
 * ISO timestamp as "07 Dec 2026, 12:42" in the visitor's time zone.
 * @param {string} isoTimestamp
 */
function formatCheckedAt(isoTimestamp) {
  return new Date(isoTimestamp).toLocaleString("en-ZA", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** @param {TenderLensState} state */
function isSampleBid(state) {
  return SAMPLE_BIDS.some((sample) => sample.fileName === state.schedule?.fileName);
}

/**
 * "Bid B — Goldline Projects (fictional)" for a sample, the bidder name otherwise. Shown once,
 * in the band; the report document names the bidder without repeating it.
 * @param {TenderLensState} state
 */
function describeBid(state) {
  const bidderName = bidderNameOf(state);
  const sample = SAMPLE_BIDS.find((candidate) => candidate.fileName === state.schedule?.fileName);
  return sample ? `${sample.label} — ${bidderName} (fictional)` : bidderName;
}

/** @param {TenderLensState} state */
function bidderNameOf(state) {
  return state.tender?.bidderName ?? "Bidder not named";
}

/**
 * @param {TenderLensState} state
 * @param {string} supplierId
 */
function supplierNameFor(state, supplierId) {
  return state.suppliers.find((supplier) => supplier.id === supplierId)?.name ?? supplierId;
}

/**
 * Clarification letter for the current draft: the letter, a refusal reason, or null when
 * there is nothing to show yet.
 * @param {TenderLensState} state
 * @returns {{ letter: ClarificationLetter } | { problem: string } | null}
 */
function buildLetterPreview(state) {
  if (state.results === null || state.reportDraft === null || state.tender === null) return null;
  try {
    return { letter: renderClarificationLetter({ tender: state.tender, results: state.results, reportDraft: state.reportDraft }) };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @param {{ store: TenderLensStore, exportReportFiles: ExportReportFiles }} options
 */
export function mountReportView({ store, exportReportFiles }) {
  if (!store || typeof store.getState !== "function" || typeof store.subscribe !== "function") {
    throw new Error("mountReportView: pass the TenderLens store from createStore().");
  }
  if (typeof exportReportFiles !== "function") {
    throw new Error("mountReportView: pass exportReportFiles from js/agent/export.js.");
  }
  const container = requireElement("#view-report");

  // The top bar's logo link routes to results when they exist (ready or the first page otherwise).
  const goBackToTheCheck = () => requireElement("#app-logo-link").click();

  // Dark band header
  const bidLabel = createElement("p", { className: "report-band__bid" });
  const backButton = createElement("button", {
    className: "report-band__back",
    text: "← Back to results",
    attributes: { type: "button" },
    listeners: { click: goBackToTheCheck },
  });
  const toolbar = createElement("header", { className: "report-band" }, [
    backButton,
    bidLabel,
    createElement("h1", { className: "report-band__title", text: "Evidence report & clarification request", attributes: { id: "report-heading" } }),
  ]);
  const staleNotice = createElement("p", { className: "notice notice--info", attributes: { role: "status" }, text: "" });

  // Empty state
  const emptyState = createElement("section", { className: "report-empty", attributes: { "aria-labelledby": "report-empty-heading" } }, [
    createElement("h2", { className: "card__title", text: "No finished check yet", attributes: { id: "report-empty-heading" } }),
    createElement("p", { className: "card__text", text: "The report is built from a finished price check." }),
    createElement("div", { className: "button-row report-empty__actions" }, [
      createElement("button", {
        className: "button button--primary",
        text: "Check a bid",
        attributes: { type: "button" },
        listeners: { click: goBackToTheCheck },
      }),
    ]),
  ]);

  // Report document column
  const reportDocument = createElement("article", { className: "report-document", attributes: { "aria-labelledby": "report-document-title" } });
  const reportColumn = createElement("section", { className: "report-column report-column--document", attributes: { "aria-labelledby": "report-document-heading" } }, [
    createElement("div", { className: "report-column__header" }, [
      createElement("h2", { className: "report-column__title", text: "Evidence report · for the committee file", attributes: { id: "report-document-heading" } }),
    ]),
    reportDocument,
  ]);

  // Letter column
  const letterStatus = createElement("span", { className: "report-column__status" });
  const letterElement = createElement("div", { className: "letter", attributes: { id: "report-letter" } });
  const draftButton = createElement("button", {
    className: "button button--secondary",
    text: "Draft clarification request",
    attributes: { type: "button" },
  });
  const draftNote = createElement("p", { className: "field-help", attributes: { id: "report-draft-note" } });
  draftButton.setAttribute("aria-describedby", "report-draft-note");
  const draftActions = createElement("div", { className: "report-draft-actions" }, [createElement("div", { className: "button-row" }, [draftButton]), draftNote]);

  const approval = createApprovalBox();
  const letterColumn = createElement("section", { className: "report-column report-column--letter", attributes: { "aria-labelledby": "report-letter-heading" } }, [
    createElement("div", { className: "report-column__header" }, [
      createElement("h2", { className: "report-column__title", text: "Clarification request · draft to the bidder", attributes: { id: "report-letter-heading" } }),
      letterStatus,
    ]),
    letterElement,
    draftActions,
    approval.element,
  ]);
  const layout = createElement("div", { className: "report-layout" }, [reportColumn, letterColumn]);
  container.replaceChildren(toolbar, staleNotice, emptyState, layout);

  /** @type {TenderLensState} */
  let latestState = store.getState();
  let draftTurnIsRunning = false;
  /** The check record file this view's button last started downloading (its name carries the fingerprint). */
  let downloadedRecordFileName = "";
  /** @type {unknown[]} */
  let lastDocumentInputs = [];

  draftButton.addEventListener("click", () => {
    const state = latestState;
    if (!canDraft(state) || state.run.id === null) return;
    dispatchUiEvent(UI_EVENT_NAMES.draftRequest, { runId: state.run.id });
  });

  approval.reportButton.addEventListener("click", () => {
    if (findSharedDownloadBlocker(latestState) !== null) return;
    approval.showMessage("Print dialog opened. Choose “Save as PDF” there to save the evidence report.", "success");
    window.print();
  });

  /**
   * Starts the download of one file; the page can't see whether the browser kept it.
   * @param {HTMLButtonElement} button
   * @param {string} fileName an export file name (js/agent/export.js EXPORT_FILE_NAMES)
   */
  const downloadOneFile = async (button, fileName) => {
    if (findSharedDownloadBlocker(latestState) !== null || findFileBlocker(latestState, fileName) !== null) return;
    button.disabled = true;
    try {
      const outcome = await exportReportFiles({ store, fileNames: [fileName] });
      if (outcome.ok && fileName === CHECK_RECORD_FILE_NAME) downloadedRecordFileName = outcome.downloadStarted;
      approval.showMessage(
        outcome.ok ? `Download started: ${outcome.downloadStarted}. Check your Downloads folder.` : `Nothing was downloaded: ${outcome.reason}`,
        outcome.ok ? "success" : "error",
      );
    } catch (error) {
      approval.showMessage(`Nothing was downloaded: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      updateApproval(latestState);
    }
  };
  approval.requestButton.addEventListener("click", () => downloadOneFile(approval.requestButton, CLARIFICATION_REQUEST_FILE_NAME));
  approval.recordButton.addEventListener("click", () => downloadOneFile(approval.recordButton, CHECK_RECORD_FILE_NAME));

  approval.copyButton.addEventListener("click", async () => {
    if (latestState.resultsAreStale) return;
    const preview = buildLetterPreview(latestState);
    if (!preview || !("letter" in preview)) return;
    try {
      await navigator.clipboard.writeText(formatClarificationLetterText(preview.letter));
      approval.showMessage("Request text copied. Paste it into your normal letter or email.", "success");
    } catch {
      approval.showMessage("Couldn't copy to the clipboard in this browser. Use “Download clarification request” instead.", "error");
    }
  });

  /** @param {TenderLensState} state */
  function updateApproval(state) {
    const preview = buildLetterPreview(state);
    const letterAvailable = preview !== null && "letter" in preview;
    const sharedBlocker = findSharedDownloadBlocker(state);
    approval.setSharedBlocker(sharedBlocker);
    approval.reportButton.disabled = sharedBlocker !== null;
    const requestBlocker = sharedBlocker === null ? findFileBlocker(state, CLARIFICATION_REQUEST_FILE_NAME) : null;
    approval.requestButton.disabled = sharedBlocker !== null || requestBlocker !== null;
    approval.setFileBlocker(approval.requestButton, requestBlocker);
    const recordBlocker = sharedBlocker === null ? findFileBlocker(state, CHECK_RECORD_FILE_NAME) : null;
    approval.recordButton.disabled = sharedBlocker !== null || recordBlocker !== null;
    approval.setFileBlocker(approval.recordButton, recordBlocker);
    const recordFileName = sharedBlocker === null && recordBlocker === null ? savedFileNameFor(state, CHECK_RECORD_FILE_NAME) : null;
    approval.setRecordFileName(recordFileName, recordFileName !== null && recordFileName === downloadedRecordFileName);
    approval.copyButton.disabled = !letterAvailable || state.resultsAreStale;
    approval.setVerifyFingerprint(sharedBlocker === null && state.fingerprint ? state.fingerprint.fullHash : null);
  }

  /** @param {TenderLensState} state */
  function updateDraftControls(state) {
    const hasDraft = state.reportDraft !== null;
    const nothingToExplain = state.results !== null && selectLinesNeedingExplanation(state.results).length === 0;
    draftActions.hidden = hasDraft || nothingToExplain;
    // One primary next step: drafting while it is still to do, then the downloads.
    const draftIsTheNextStep = !draftActions.hidden;
    draftButton.className = draftIsTheNextStep ? "button button--primary" : "button button--secondary";
    approval.setSaveReportIsPrimary(!draftIsTheNextStep);
    draftButton.disabled = !canDraft(state) || draftTurnIsRunning;
    draftNote.textContent = draftTurnIsRunning
      ? "The agent is drafting the neutral paragraphs…"
      : canDraft(state)
        ? "The agent writes the wording; TenderLens fills in the lines and prices."
        : state.resultsAreStale
          ? "Waiting for the fair ranges to be recalculated."
          : "Available once the price check has finished.";
    letterStatus.textContent = hasDraft ? "Wording by the agent · figures by TenderLens" : "";
  }

  /** @param {TenderLensState} state */
  function render(state) {
    latestState = state;
    const hasResults = state.results !== null;
    emptyState.hidden = hasResults;
    layout.hidden = !hasResults;
    bidLabel.textContent = hasResults ? describeBid(state) : "";
    staleNotice.hidden = !state.resultsAreStale;
    staleNotice.textContent = state.resultsAreStale
      ? "A setting or exclusion changed after the check. The report and downloads wait until the fair ranges are recalculated."
      : "";
    if (!hasResults) return;

    const documentInputs = [state.results, state.checkRecord, state.fingerprint, state.tender, state.schedule, state.suppliers, state.settings, state.excludedMatches, state.receipts];
    if (documentInputs.some((input, index) => input !== lastDocumentInputs[index])) {
      // A message about an earlier export must not linger next to a changed report.
      if (lastDocumentInputs.length > 0 && state.fingerprint !== lastDocumentInputs[2]) approval.showMessage("", "success");
      lastDocumentInputs = documentInputs;
      reportDocument.replaceChildren(...renderReportDocument(state));
    }
    letterElement.replaceChildren(...renderLetter(state));
    updateDraftControls(state);
    updateApproval(state);
  }

  document.addEventListener(UI_EVENT_NAMES.runStatus, (event) => {
    const detail = /** @type {CustomEvent<{turn?: string, status?: string}>} */ (event).detail ?? {};
    if (detail.turn !== "draft-request") return;
    draftTurnIsRunning = detail.status === "running";
    updateDraftControls(latestState);
  });

  store.subscribe(render);
  render(store.getState());
}

/** @param {TenderLensState} state */
function canDraft(state) {
  return state.results !== null && !state.resultsAreStale && state.run.status === "done" && state.reportDraft === null;
}

/**
 * Why no file can be saved now (shown once for all download buttons), or null when the
 * check is finished and up to date.
 * @param {TenderLensState} state
 * @returns {string | null}
 */
function findSharedDownloadBlocker(state) {
  if (state.results === null) return "There is no finished check yet.";
  if (state.resultsAreStale) return "Waiting for the fair ranges to be recalculated.";
  if (state.checkRecord === null || state.fingerprint === null) return "Waiting for the fingerprint to be computed.";
  return null;
}

/**
 * Why this one file can't be downloaded although the check is ready, or null when it can.
 * @param {TenderLensState} state
 * @param {string} fileName
 * @returns {string | null}
 */
function findFileBlocker(state, fileName) {
  if (fileName === CLARIFICATION_REQUEST_FILE_NAME) {
    if (state.results !== null && selectLinesNeedingExplanation(state.results).length === 0) {
      return "No line is above the fair range, so there is no request to download.";
    }
    const preview = buildLetterPreview(state);
    if (preview === null) return "Draft the clarification request first.";
    if ("problem" in preview) return "The draft can't be shown, so it can't be downloaded.";
  }
  return findExportRefusal({ store: { getState: () => state }, fileNames: [fileName] });
}

/**
 * A link to verify.html that opens in a new tab, so the report stays on screen.
 * @param {string} href
 * @param {string} text
 * @returns {HTMLAnchorElement}
 */
function createVerifyLink(href, text) {
  const link = /** @type {HTMLAnchorElement} */ (createElement("a", { text, attributes: { href } }));
  setLinkOpensInNewTab(link, true);
  return link;
}

// ---------------------------------------------------------------------------
// Approval box
// ---------------------------------------------------------------------------

function createApprovalBox() {
  /**
   * One file's button, what the file is, and why it can't be saved yet (hidden when it can).
   * @param {string} id
   * @param {string} buttonText
   * @param {string} descriptionText
   */
  const createDownloadRow = (id, buttonText, descriptionText) => {
    const description = createElement("p", { className: "field-help approval-box__file-description", text: descriptionText, attributes: { id: `${id}-description` } });
    const blocker = createElement("p", { className: "field-help approval-box__file-blocker", attributes: { id: `${id}-blocker` } });
    blocker.hidden = true;
    const button = /** @type {HTMLButtonElement} */ (
      createElement("button", {
        className: "button button--secondary",
        text: buttonText,
        attributes: { type: "button", id, "aria-describedby": `${id}-description ${id}-blocker report-approval-blocker` },
      })
    );
    const row = createElement("li", { className: "approval-box__download" }, [button, createElement("div", { className: "approval-box__file-notes" }, [description, blocker])]);
    return { button, description, blocker, row };
  };
  const reportRow = createDownloadRow("report-save-report", "Save report (PDF)", "Evidence report with Annex A and B. Opens the print dialog; choose “Save as PDF”.");
  const requestRow = createDownloadRow("report-download-request", "Download clarification request", "Word-compatible .txt to send through your normal channel.");
  const recordRow = createDownloadRow("report-download-record", "Download check record", "");
  const recordDescriptionSuffix = "Verify a report needs this check record (.json), not the PDF.";
  const copyButton = /** @type {HTMLButtonElement} */ (createElement("button", { className: "button button--secondary", text: "Copy request text", attributes: { type: "button" } }));
  const verifyLink = createVerifyLink("verify.html", "Verify this report");
  verifyLink.id = "report-verify-link";
  verifyLink.classList.add("link-strong");
  verifyLink.setAttribute("aria-describedby", "report-verify-help");
  const verifyRow = createElement("p", { className: "approval-box__verify" }, [
    verifyLink,
    createElement("span", {
      className: "field-help approval-box__verify-help",
      text: "Opens in a new tab with this fingerprint filled in; add the check record you downloaded.",
      attributes: { id: "report-verify-help" },
    }),
  ]);
  const sharedBlockerText = createElement("p", { className: "field-help", attributes: { id: "report-approval-blocker" } });
  const message = createElement("p", { className: "approval-box__message", attributes: { role: "status" } });

  const element = createElement("div", { className: "approval-box", attributes: { role: "region", "aria-labelledby": "report-approval-heading" } }, [
    createElement("h3", { className: "approval-box__title", text: "Approve before export", attributes: { id: "report-approval-heading" } }),
    createElement("p", {
      className: "approval-box__text",
      text: "Each button saves one file to this device. You send the request to the bidder yourself.",
    }),
    createElement("ul", { className: "approval-box__downloads", attributes: { "aria-label": "Files to save" } }, [reportRow.row, requestRow.row, recordRow.row]),
    sharedBlockerText,
    createElement("div", { className: "button-row approval-box__actions" }, [copyButton]),
    verifyRow,
    message,
  ]);

  const downloadRows = [reportRow, requestRow, recordRow];
  /** @type {Map<HTMLButtonElement, HTMLElement>} */
  const blockerByButton = new Map(downloadRows.map((downloadRow) => [downloadRow.button, downloadRow.blocker]));
  return {
    element,
    reportButton: reportRow.button,
    requestButton: requestRow.button,
    recordButton: recordRow.button,
    copyButton,
    /** @param {string | null} blocker */
    setSharedBlocker(blocker) {
      sharedBlockerText.textContent = blocker ?? "";
      sharedBlockerText.hidden = blocker === null;
    },
    /**
     * @param {HTMLButtonElement} button
     * @param {string | null} blocker
     */
    setFileBlocker(button, blocker) {
      const blockerText = /** @type {HTMLElement} */ (blockerByButton.get(button));
      blockerText.textContent = blocker ?? "";
      blockerText.hidden = blocker === null;
    },
    /**
     * One gold button per screen: "Save report (PDF)" once drafting is done; until then the
     * draft button is the primary and every download is secondary.
     * @param {boolean} saveReportIsPrimary false while drafting the request is the next step
     */
    setSaveReportIsPrimary(saveReportIsPrimary) {
      for (const downloadRow of downloadRows) {
        const isPrimary = saveReportIsPrimary && downloadRow === reportRow;
        downloadRow.button.className = isPrimary ? "button button--primary" : "button button--secondary";
      }
    },
    /** @param {string | null} fullHash the report's fingerprint, or null while it isn't ready */
    setVerifyFingerprint(fullHash) {
      verifyRow.hidden = fullHash === null;
      if (fullHash !== null) verifyLink.href = `verify.html?fingerprint=${encodeURIComponent(fullHash)}`;
    },
    /**
     * @param {string | null} recordFileName the name the check record is saved under, when known
     * @param {boolean} recordWasDownloaded true once this button started that file's download
     */
    setRecordFileName(recordFileName, recordWasDownloaded) {
      recordRow.description.textContent =
        recordFileName === null ? recordDescriptionSuffix : `${recordWasDownloaded ? "Saved" : "Saves"} as ${recordFileName}. ${recordDescriptionSuffix}`;
    },
    /**
     * @param {string} text
     * @param {'success' | 'error'} tone
     */
    showMessage(text, tone) {
      message.textContent = text;
      message.dataset.tone = tone;
    },
  };
}

// ---------------------------------------------------------------------------
// Letter preview
// ---------------------------------------------------------------------------

/**
 * @param {TenderLensState} state
 * @returns {Node[]}
 */
function renderLetter(state) {
  const results = /** @type {Results} */ (state.results);
  if (selectLinesNeedingExplanation(results).length === 0) {
    return [createElement("p", { className: "letter__placeholder", text: "No line is above the fair range, so there is nothing to ask the bidder to explain." })];
  }
  const preview = buildLetterPreview(state);
  if (preview === null) {
    return [createElement("p", { className: "letter__placeholder", text: "No draft yet. Use “Draft clarification request” below." })];
  }
  if ("problem" in preview) {
    return [createElement("p", { className: "notice notice--error", attributes: { role: "alert" }, text: `The draft can't be shown: ${preview.problem} Draft it again.` })];
  }
  const { letter } = preview;
  return [
    createElement("p", { className: "letter__meta", text: `${letter.addresseeLine}${isSampleBid(state) ? " (fictional)" : ""} · ${letter.referenceLine}` }),
    createElement("p", { className: "letter__paragraph", text: letter.salutation }),
    createElement("p", { className: "letter__paragraph", text: letter.openingParagraph }),
    createElement("ol", { className: "letter__lines" }, letter.lineItems.map((lineItem) => createElement("li", { text: lineItem.text }))),
    createElement("p", { className: "letter__paragraph", text: `${letter.closingParagraph} ${letter.replyBySentence}` }),
    createElement("p", { className: "letter__paragraph letter__sign-off" }, letter.signOffLines.flatMap((line, index) => (index === 0 ? [line] : [createElement("br"), line]))),
  ];
}

// ---------------------------------------------------------------------------
// Report document
// ---------------------------------------------------------------------------

/**
 * @param {TenderLensState} state
 * @returns {Node[]}
 */
function renderReportDocument(state) {
  const results = /** @type {Results} */ (state.results);
  return [
    renderDocumentHeader(state),
    createElement("h3", { className: "report-document__heading", text: "Summary" }),
    createElement("p", {}, describeSummary(state, results)),
    renderFlaggedLinesTable(results),
    createElement("h3", { className: "report-document__heading", text: "Method" }),
    ...describeMethod(state, results),
    createElement("h3", { className: "report-document__heading", text: "Limitations" }),
    createElement("ul", { className: "report-document__list" }, describeLimitations(results).map((text) => createElement("li", { text }))),
    createElement("h3", { className: "report-document__heading", text: "Changes from policy and exclusions" }),
    renderChangesAndExclusions(state, results),
    createElement("h3", { className: "report-document__heading", text: "Integrity" }),
    renderIntegrityTable(state, results),
    createElement("h3", { className: "report-document__heading report-document__heading--annex", text: "Annex A · Market supplier evidence per line" }),
    createElement(
      "p",
      { className: "report-document__note" },
      [
        "Every comparable product each market supplier's agent returned, per unit: unit price excl. VAT, delivery per unit, and delivered incl. VAT. Prices as supplied by the market suppliers.",
      ],
    ),
    ...results.lines.map((line) => renderAnnexLine(state, line)),
    createElement("h3", { className: "report-document__heading report-document__heading--annex", text: "Annex B · Integrity details" }),
    renderAnnexB(state),
    createElement("p", { className: "report-document__disclaimer" }, [
      createElement("strong", { text: "Decision support only; the committee decides." }),
      " Prices come from sample market suppliers in this demo. All organisations are fictional.",
    ]),
  ];
}

/** @param {TenderLensState} state */
function renderDocumentHeader(state) {
  const municipality = state.tender?.municipality?.trim() || "Municipality not named";
  return createElement("div", { className: "report-document__header" }, [
    createElement("div", {}, [
      createElement("p", { className: "report-document__org", attributes: { id: "report-document-title" }, text: `${municipality}${isSampleBid(state) ? " (fictional)" : ""}` }),
      createElement("p", { className: "report-document__subtitle", text: "Bid evaluation · price reasonableness evidence" }),
      createElement("p", { className: "report-document__subtitle", text: `Bidder: ${bidderNameOf(state)}` }),
    ]),
    createElement("p", { className: "report-document__reference num" }, [
      state.tender?.tenderNumber ?? "",
      createElement("br"),
      state.checkRecord ? `Checked ${formatCheckedAt(state.checkRecord.createdAt)}` : "Check record being prepared…",
    ]),
  ]);
}

/**
 * @param {TenderLensState} state
 * @param {Results} results
 * @returns {Array<Node | string>}
 */
function describeSummary(state, results) {
  const { totals } = results;
  const counts = totals.ratingCounts;
  /** @type {Array<Node | string>} */
  const parts = [`Of ${pluralise(results.lines.length, "line", "lines")} (total `, money(formatRandFromCents(totals.bidTotalCents)), " incl. VAT, delivered), "];
  if (totals.linesAboveRange > 0) {
    parts.push(
      createElement("strong", { text: `${pluralise(totals.linesAboveRange, "line is", "lines are")} above the fair range` }),
      counts.significantly_above > 0 ? `: ${counts.significantly_above} significantly. ` : ". ",
      `Together ${totals.linesAboveRange === 1 ? "it is" : "they are"} `,
      createElement("strong", { className: "num", text: formatRandFromCents(totals.amountAboveCents) }),
      ` above the top of the range (${formatAmountAbovePercentOfBidTotal(totals)} of the bid total). `,
    );
  } else {
    parts.push(createElement("strong", { text: "no line is above the fair range" }), ". ");
  }
  parts.push(`${pluralise(counts.within_range, "line is", "lines are")} within range`);
  parts.push(counts.not_checked > 0 ? `; ${pluralise(counts.not_checked, "line was", "lines were")} not checked.` : ".");
  return parts;
}

/** @param {Results} results */
function renderFlaggedLinesTable(results) {
  const flaggedLines = selectLinesNeedingExplanation(results);
  if (flaggedLines.length === 0) return createElement("p", { className: "report-document__note", text: "No line needs an explanation from the bidder." });
  return createElement("div", { className: "table-scroll", attributes: { role: "region", "aria-label": "Lines above the fair range", tabindex: "0" } }, [
    createElement("table", { className: "report-table" }, [
      createElement("caption", { className: "visually-hidden", text: "Lines above the fair range, most serious first" }),
      createElement("thead", {}, [
        createElement("tr", {}, [
          createElement("th", { text: "Line", attributes: { scope: "col" } }),
          createElement("th", { text: "Item", attributes: { scope: "col" } }),
          createElement("th", { className: "is-number", text: "Bid (unit)", attributes: { scope: "col" } }),
          createElement("th", { className: "is-number", text: "Top of range", attributes: { scope: "col" } }),
          createElement("th", { className: "is-number", text: "Above, total", attributes: { scope: "col" } }),
          createElement("th", { text: "Rating", attributes: { scope: "col" } }),
        ]),
      ]),
      createElement(
        "tbody",
        {},
        flaggedLines.map((line) =>
          createElement("tr", {}, [
            createElement("td", { className: "num", text: String(line.line) }),
            createElement("td", { text: line.description }),
            createElement("td", { className: "num is-number", text: formatRandFromCents(line.bidUnitCents) }),
            createElement("td", { className: "num is-number", text: formatRandFromCents(/** @type {number} */ (line.topCents)) }),
            createElement("td", { className: "num is-number is-strong", text: formatRandFromCents(/** @type {number} */ (line.amountAboveCents)) }),
            createElement("td", { className: "report-table__rating", text: `${RATING_PRESENTATION[line.rating].label} (+${formatPercentAboveTopOfRange(/** @type {number} */ (line.percentAbove))})`, attributes: { "data-tone": RATING_PRESENTATION[line.rating].tone } }),
          ]),
        ),
      ),
    ]),
  ]);
}

/**
 * @param {TenderLensState} state
 * @param {Results} results
 * @returns {HTMLElement[]}
 */
function describeMethod(state, results) {
  const { settings } = state;
  const usedSupplierNames = results.supplierStatuses.filter((status) => status.status === "used").map((status) => supplierNameFor(state, status.supplierId));
  const town = state.tender?.deliveryTown ?? "the delivery town";
  return [
    createElement("p", {
      text: `${pluralise(usedSupplierNames.length, "market supplier site", "market supplier sites")} quoted each item, delivered to ${town}: ${usedSupplierNames.join(", ")}${isSampleBid(state) ? " (all fictional)" : ""}. Each market supplier's agent matched the item descriptions to its own catalogue. All prices are compared per unit, delivered and VAT-inclusive, like the bid.`,
    }),
    createElement("p", { className: "report-document__paragraph" }, [
      createElement("strong", { text: "Delivery rule: each line is priced as a stand-alone order." }),
      ` A market supplier's delivery charge for that order is divided by the line's quantity (rounded to the cent) and added to its unit price excl. VAT; then VAT of ${formatPercentFromBasisPoints(settings.vatBp)}% is added.`,
    ]),
    createElement("p", {
      className: "report-document__paragraph",
      text: `Fair range = lowest delivered price to the median delivered price plus allowances (payment delay ${formatPercentFromBasisPoints(settings.paymentDelayAllowanceBp)}%, handling ${formatPercentFromBasisPoints(settings.handlingAllowanceBp)}%, small orders +${formatPercentFromBasisPoints(settings.smallOrderAllowanceBp)}% under ${settings.smallOrderBelowQuantity} units). A bid above the top of the range is “above range”; more than ${formatPercentFromBasisPoints(settings.significantlyAboveThresholdBp)}% above the top is “significantly above”. A line needs at least 2 comparable products (exact or close matches) to be rated; a price is never guessed. Calculated by fixed rules in code, not by the AI model. Market supplier evidence per line is in Annex A.`,
    }),
  ];
}

/**
 * @param {Results} results
 * @returns {string[]}
 */
function describeLimitations(results) {
  const notCheckedLines = results.lines.filter((line) => line.rating === "not_checked");
  return [
    ...notCheckedLines.map((line) => `Line ${line.line} (${line.description}) had fewer than 2 comparable products and was not rated.`),
    ...(results.totals.closeMatchCount > 0
      ? [`${pluralise(results.totals.closeMatchCount, "market supplier match was", "market supplier matches were")} “close” rather than exact; see Annex A.`]
      : []),
    "Market supplier prices in this demo are fictional demo data from sample market supplier sites, not live market prices.",
    "Prices are as supplied by the market suppliers' agents; TenderLens did not confirm them with the market suppliers.",
    "The short fingerprint code (TL-…) covers only the first 48 bits of the hash and isn't collision-proof. Use the full SHA-256 hash in Annex B for disputes.",
    "A price above the range is not proof of wrongdoing. It indicates that an explanation is needed.",
  ];
}

/**
 * Every recorded change and exclusion, each with its reason (DESIGN.md "Tamper-evident").
 * @param {TenderLensState} state
 * @param {Results} results
 */
function renderChangesAndExclusions(state, results) {
  /** @type {string[]} */
  const entries = [
    ...results.settingsChanges.map(
      (change) =>
        `${SETTING_LABELS[change.setting] ?? change.setting} changed from the policy default ${formatSettingValue(change.setting, change.policyValue)} to ${formatSettingValue(change.setting, change.settingValue)}. Reason: ${change.reason}`,
    ),
    ...state.suppliers.filter((supplier) => !supplier.included).map((supplier) => `Market supplier ${supplier.name} excluded. Reason: ${supplier.excludeReason ?? "no reason recorded"}`),
    ...results.supplierStatuses
      .filter((status) => UNUSED_SUPPLIER_DESCRIPTIONS[status.status] !== undefined)
      .map((status) => {
        const supplierName = supplierNameFor(state, status.supplierId);
        if (status.status === "no_reply" && status.statusReason) return `Market supplier ${supplierName}: not completed, not used. Reason: ${status.statusReason}`;
        return `Market supplier ${supplierName}: ${UNUSED_SUPPLIER_DESCRIPTIONS[status.status]}.${status.statusReason ? ` Detail: ${status.statusReason}` : ""}`;
      }),
    ...state.excludedMatches.map(
      (excludedMatch) => `Line ${excludedMatch.line}: ${supplierNameFor(state, excludedMatch.supplierId)}'s match ${excludedMatch.sku} excluded from the range. Reason: ${excludedMatch.reason}`,
    ),
    ...results.staleExcludedMatches.map(
      (staleMatch) =>
        `Line ${staleMatch.line}: the excluded match ${staleMatch.sku} from ${supplierNameFor(state, staleMatch.supplierId)} no longer applies, because that market supplier now returns ${staleMatch.returnedSku ?? "no product"}. That product stays in the range.`,
    ),
  ];
  if (entries.length === 0) {
    return createElement("p", { text: "None. All allowances at policy defaults, every market supplier consulted, no matches excluded." });
  }
  return createElement("ul", { className: "report-document__list report-document__list--changes" }, entries.map((text) => createElement("li", { text })));
}

/**
 * @param {TenderLensState} state
 * @param {Results} results
 */
function renderIntegrityTable(state, results) {
  const usedCount = results.supplierStatuses.filter((status) => status.status === "used").length;
  const excludedCount = state.suppliers.filter((supplier) => !supplier.included).length;
  const notUsedCount = results.supplierStatuses.length - usedCount - excludedCount;
  const settingsChangeCount = results.settingsChanges.length;
  const matchExclusionCount = state.excludedMatches.length;
  const verifyUrl = new URL("verify.html", document.baseURI).href;

  /**
   * @param {string} label
   * @param {Array<Node | string>} content
   * @param {'ok' | 'changed' | null} marker
   */
  const row = (label, content, marker) =>
    createElement("tr", {}, [
      createElement("th", { text: label, attributes: { scope: "row" } }),
      createElement("td", { className: marker === "changed" ? "is-changed" : "" }, content),
      createElement("td", { className: "integrity-table__marker", attributes: { "data-marker": marker ?? "none" } }, [
        marker === "ok" ? createElement("span", { text: "✓", attributes: { "aria-hidden": "true" } }) : null,
        marker === "ok" ? createElement("span", { className: "visually-hidden", text: "No changes" }) : null,
        marker === "changed" ? createElement("span", { text: "Changed" }) : null,
      ]),
    ]);

  const marketSupplierParts = [`${usedCount} of ${results.supplierStatuses.length} consulted`];
  marketSupplierParts.push(excludedCount === 0 ? "none excluded" : `${excludedCount} excluded`);
  if (notUsedCount > 0) marketSupplierParts.push(`${notUsedCount} not used`);
  if (matchExclusionCount > 0) marketSupplierParts.push(`${pluralise(matchExclusionCount, "match", "matches")} excluded`);
  const marketSuppliersChanged = excludedCount > 0 || notUsedCount > 0 || matchExclusionCount > 0;

  return createElement("table", { className: "integrity-table" }, [
    createElement("caption", { className: "visually-hidden", text: "Integrity of this check" }),
    createElement("tbody", {}, [
      row(
        "Settings",
        [settingsChangeCount === 0 ? "All allowances at policy defaults · no changes" : `${pluralise(settingsChangeCount, "change", "changes")} from policy, each with a reason (see above)`],
        settingsChangeCount === 0 ? "ok" : "changed",
      ),
      row("Market suppliers", [marketSupplierParts.join(" · ")], marketSuppliersChanged ? "changed" : "ok"),
      row(
        "Bid file",
        [
          createElement("span", { className: "num", text: `${state.schedule?.fileName ?? ""} · ${pluralise(state.schedule?.lines.length ?? 0, "line", "lines")}` }),
          createElement("span", { className: "integrity-table__help", text: "SHA-256 of the file in Annex B." }),
        ],
        null,
      ),
      row(
        "Fingerprint",
        [
          createElement("span", { className: "fingerprint num integrity-table__fingerprint", text: state.fingerprint?.shortCode ?? "Being computed…" }),
          createElement("span", { className: "integrity-table__help" }, [
            "Computed from the bid file, settings, exclusions and market supplier replies. The full SHA-256 is in Annex B. Anyone can verify it with the check record at ",
            createVerifyLink(verifyUrl, verifyUrl),
            ".",
          ]),
        ],
        null,
      ),
    ]),
  ]);
}

/**
 * One line's market supplier evidence for Annex A, including excluded matches.
 * @param {TenderLensState} state
 * @param {RatedLine} line
 */
function renderAnnexLine(state, line) {
  const presentation = RATING_PRESENTATION[line.rating];
  const rangeText =
    line.bottomCents !== null && line.topCents !== null ? `range ${formatRandFromCents(line.bottomCents)} – ${formatRandFromCents(line.topCents)}` : "no range";
  const ratingText = `${presentation.label}${line.percentAbove !== null ? ` (+${formatPercentAboveTopOfRange(line.percentAbove)})` : ""}`;
  const excludedMatchesForLine = state.excludedMatches.filter((excludedMatch) => excludedMatch.line === line.line);

  const comparableRows = line.comparables.map((comparable) =>
    createElement("tr", {}, [
      createElement("td", {}, [
        createElement("span", { text: supplierNameFor(state, comparable.supplierId) }),
        createElement("span", { className: "report-table__sub", text: hostOf(state.suppliers.find((supplier) => supplier.id === comparable.supplierId)?.origin ?? "") }),
      ]),
      createElement("td", {}, [createElement("span", { text: comparable.productName }), createElement("span", { className: "report-table__sub num", text: comparable.sku })]),
      createElement("td", { text: comparable.match === "exact" ? "Exact" : "Close" }),
      createElement("td", { className: "num is-number", text: formatRandFromCents(comparable.unitPriceExclVatCents) }),
      createElement("td", { className: "num is-number", text: formatRandFromCents(comparable.deliveryPerUnitCents) }),
      createElement("td", { className: "num is-number", text: formatRandFromCents(comparable.deliveredInclVatCents) }),
    ]),
  );
  const excludedRows = excludedMatchesForLine.map((excludedMatch) => {
    const supplier = state.suppliers.find((candidate) => candidate.id === excludedMatch.supplierId);
    const receiptItem = supplier ? state.receipts[supplier.origin]?.items.find((item) => item.line === line.line && item.sku === excludedMatch.sku) : undefined;
    const deliveredText = typeof receiptItem?.deliveredInclVatCents === "number" ? formatRandFromCents(receiptItem.deliveredInclVatCents) : "—";
    return createElement("tr", { className: "is-excluded" }, [
      createElement("td", { text: supplierNameFor(state, excludedMatch.supplierId) }),
      createElement("td", {}, [
        createElement("span", { text: receiptItem?.productName ?? excludedMatch.sku }),
        createElement("span", { className: "report-table__sub", text: `Excluded from the range. Reason: ${excludedMatch.reason}` }),
      ]),
      createElement("td", { text: "Excluded" }),
      createElement("td", { className: "num is-number", text: "—" }),
      createElement("td", { className: "num is-number", text: "—" }),
      createElement("td", { className: "num is-number report-table__struck", text: deliveredText }),
    ]);
  });

  return createElement("section", { className: "annex-line", attributes: { "aria-label": `Annex A, line ${line.line}` } }, [
    createElement("h4", { className: "annex-line__title", text: `Line ${line.line} · ${line.description}` }),
    createElement("p", { className: "annex-line__meta" }, [
      createElement("span", { className: "num", text: `Qty ${line.qty} ${line.unit} · bid ${formatRandFromCents(line.bidUnitCents)} · ${rangeText}` }),
      " · ",
      createElement("span", { className: "report-table__rating", text: ratingText, attributes: { "data-tone": presentation.tone } }),
    ]),
    comparableRows.length + excludedRows.length === 0
      ? createElement("p", { className: "report-document__note", text: "No market supplier returned a comparable product for this line." })
      : createElement("div", { className: "table-scroll", attributes: { role: "region", "aria-label": `Market supplier evidence for line ${line.line}`, tabindex: "0" } }, [
          createElement("table", { className: "report-table report-table--annex" }, [
            createElement("caption", { className: "visually-hidden", text: `Market supplier evidence for line ${line.line}` }),
            createElement("thead", {}, [
              createElement("tr", {}, [
                createElement("th", { text: "Market supplier", attributes: { scope: "col" } }),
                createElement("th", { text: "Matched product", attributes: { scope: "col" } }),
                createElement("th", { text: "Match", attributes: { scope: "col" } }),
                createElement("th", { className: "is-number", text: "Unit excl. VAT", attributes: { scope: "col" } }),
                createElement("th", { className: "is-number", text: "Delivery / unit", attributes: { scope: "col" } }),
                createElement("th", { className: "is-number", text: "Delivered incl. VAT", attributes: { scope: "col" } }),
              ]),
            ]),
            createElement("tbody", {}, [...comparableRows, ...excludedRows]),
          ]),
        ]),
  ]);
}

/** @param {TenderLensState} state */
function renderAnnexB(state) {
  /**
   * @param {string} label
   * @param {string} value
   */
  const entry = (label, value) =>
    createElement("div", { className: "annex-hashes__entry" }, [createElement("dt", { text: label }), createElement("dd", { className: "num annex-hashes__value", text: value })]);
  return createElement("dl", { className: "annex-hashes" }, [
    entry("Fingerprint (full SHA-256 of the check record)", state.fingerprint?.fullHash ?? "Being computed…"),
    entry("Short code (first 12 hex digits, not collision-proof)", state.fingerprint?.shortCode ?? "Being computed…"),
    entry("Bid file SHA-256", state.schedule?.fileSha256 ?? ""),
    entry("Check record created (UTC)", state.checkRecord?.createdAt ?? "Being prepared…"),
    entry("Check record format", state.checkRecord?.recordVersion ?? "Being prepared…"),
  ]);
}
