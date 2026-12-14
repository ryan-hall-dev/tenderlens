// @ts-check
/**
 * The first page, "Check a bid" (docs/design/screens/v2-01-check-a-bid.html): a dark hero
 * with the gold drop zone for the bidder's price list (CSV or .xlsx), the template links and
 * "Try a sample bid", then "The route your bid takes" in four steps. A file or sample that
 * loads goes straight to "Ready to check"; one that doesn't shows its errors under the zone.
 */

import { createScheduleErrorBox, EXCEL_TEMPLATE_FILE_PATH, loadSampleBid, loadUploadedFile, SCHEDULE_FILE_ACCEPT, TEMPLATE_FILE_PATH } from "./check.js";
import { createElement, createIcon } from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").ViewUpdater} ViewUpdater */

const SAMPLE_BID_ID = "bid-b";
const FILE_INPUT_ID = "first-visit-schedule-file";
const STATUS_ID = "first-visit-schedule-status";
const ERRORS_ID = "first-visit-schedule-errors";

/** DESIGN.md copy rules: the four step lines, word for word. */
const ROUTE_STEPS = Object.freeze([
  { title: "The bidder's price list.", text: "Upload it. The tender details are read from the file." },
  { title: "Market suppliers quote.", text: "Each supplier's agent prices the same items." },
  { title: "Fixed rules set a fair range.", text: "Sensible defaults you can adjust." },
  { title: "Report and draft letter.", text: "Nothing is sent without your approval." },
]);

/**
 * @param {HTMLElement} container `#view-first-visit`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountFirstVisitView(container, context) {
  let isLoading = false;

  const fileInput = /** @type {HTMLInputElement} */ (
    createElement("input", {
      className: "visually-hidden",
      attributes: { id: FILE_INPUT_ID, type: "file", accept: SCHEDULE_FILE_ACCEPT, "aria-describedby": `${STATUS_ID} ${ERRORS_ID}` },
      listeners: {
        change: () => {
          const file = fileInput.files?.[0];
          // Cleared so choosing the same file again (after fixing it) fires `change` again.
          fileInput.value = "";
          if (file) loadThenShowReady(() => loadUploadedFile(context, file), `Reading ${file.name}…`);
        },
      },
    })
  );
  const dropZone = createElement("div", { className: "drop-zone" }, [
    createElement("label", { className: "drop-zone__label", attributes: { for: FILE_INPUT_ID } }, [
      createIcon("dropArrow", 56),
      createElement("span", { className: "drop-zone__title", text: "Drop the bidder's price list here" }),
      createElement("span", { className: "drop-zone__hint", text: "CSV or Excel (.xlsx)" }),
      createElement("span", { className: "drop-zone__button", text: "Choose file" }),
      fileInput,
    ]),
  ]);
  wireFileDrop(dropZone, (file) => loadThenShowReady(() => loadUploadedFile(context, file), `Reading ${file.name}…`));
  ignoreFileDropsOutsideZone(container);

  const statusLine = createElement("p", { className: "first-visit-hero__status", attributes: { id: STATUS_ID, role: "status" } });
  const errorBox = createScheduleErrorBox(ERRORS_ID);

  const sampleButton = /** @type {HTMLButtonElement} */ (
    createElement("button", {
      className: "first-visit-hero__sample-button",
      text: "Try a sample bid →",
      attributes: { type: "button", id: "first-visit-sample-button" },
      listeners: { click: () => loadThenShowReady(() => loadSampleBid(context, SAMPLE_BID_ID), "Loading the sample bid…") },
    })
  );

  container.replaceChildren(
    createElement("section", { className: "first-visit-hero", attributes: { "aria-labelledby": "first-visit-heading" } }, [
      createElement("div", { className: "first-visit-hero__inner" }, [
        createElement("div", { className: "first-visit-hero__intro" }, [
          createElement("p", { className: "first-visit-hero__eyebrow", text: "For bid evaluation committees" }),
          createElement("h1", { className: "first-visit-hero__title", attributes: { id: "first-visit-heading" } }, [
            "Check the prices.",
            createElement("br"),
            "Then decide.",
          ]),
          createElement("p", {
            className: "first-visit-hero__subline",
            text: "Every line in the bid is compared with what market suppliers charge today. You get a clear verdict and evidence that stands up in the file.",
          }),
        ]),
        createElement("div", { className: "first-visit-hero__actions" }, [
          dropZone,
          statusLine,
          errorBox.element,
          createElement("p", { className: "first-visit-hero__templates" }, [
            createElement("a", { text: "Download the Excel template", attributes: { href: EXCEL_TEMPLATE_FILE_PATH, download: "pricing_schedule_template.xlsx" } }),
            createElement("a", { text: "CSV template", attributes: { href: TEMPLATE_FILE_PATH, download: "pricing_schedule_template.csv" } }),
          ]),
          createElement("p", { className: "first-visit-hero__sample" }, ["No bid yet? ", sampleButton]),
        ]),
      ]),
    ]),
    createRouteSection(),
  );

  /**
   * Runs one load at a time; on success shows "Ready to check". Errors land in
   * `ui.scheduleFileErrors` (check.js), or here if reading the file itself throws.
   * @param {() => Promise<boolean>} load
   * @param {string} busyText
   */
  async function loadThenShowReady(load, busyText) {
    if (isLoading) return;
    setBusy(true, busyText);
    try {
      if (await load()) context.showView("ready");
    } catch (error) {
      console.error("TenderLens: the pricing schedule could not be read.", error);
      context.ui.update({
        scheduleFileErrors: [{ code: "empty_file", rowNumber: null, message: "The file couldn't be read. Choose it again, or save it again from the original program." }],
      });
    } finally {
      setBusy(false, "");
    }
  }

  /**
   * @param {boolean} busy
   * @param {string} busyText
   */
  function setBusy(busy, busyText) {
    isLoading = busy;
    statusLine.textContent = busyText;
    dropZone.classList.toggle("is-busy", busy);
    sampleButton.disabled = busy;
  }

  return (_state, uiState) => errorBox.update(uiState);
}

/**
 * Drag and drop onto the zone; the first dropped file is loaded.
 * @param {HTMLElement} dropZone
 * @param {(file: File) => void} onFileDropped
 */
function wireFileDrop(dropZone, onFileDropped) {
  const showDragging = (/** @type {boolean} */ dragging) => dropZone.classList.toggle("is-dragging", dragging);
  for (const eventName of ["dragenter", "dragover"]) {
    dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      showDragging(true);
    });
  }
  dropZone.addEventListener("dragleave", (event) => {
    if (!dropZone.contains(/** @type {Node | null} */ (event.relatedTarget))) showDragging(false);
  });
  dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    showDragging(false);
    const file = event.dataTransfer?.files[0];
    if (file) onFileDropped(file);
  });
}

/**
 * A file dropped just outside the drop zone would make the browser open it and leave the
 * page. While this view is on screen, drops anywhere else on the page are ignored (the drop
 * zone's own handlers still run first and load the file).
 * @param {HTMLElement} container `#view-first-visit`
 */
function ignoreFileDropsOutsideZone(container) {
  for (const eventName of ["dragover", "drop"]) {
    document.addEventListener(eventName, (event) => {
      if (!container.hidden) event.preventDefault();
    });
  }
}

/** "The route your bid takes": the four steps, the last with the gold accent. */
function createRouteSection() {
  return createElement("section", { className: "route", attributes: { "aria-labelledby": "first-visit-route-heading" } }, [
    createElement("div", { className: "route__inner" }, [
      createElement("h2", { className: "route__heading", text: "The route your bid takes", attributes: { id: "first-visit-route-heading" } }),
      createElement(
        "ol",
        { className: "route__steps" },
        ROUTE_STEPS.map((step, stepIndex) =>
          createElement("li", { className: stepIndex === ROUTE_STEPS.length - 1 ? "route__step route__step--last" : "route__step" }, [
            createElement("span", { className: "route__number", text: String(stepIndex + 1), attributes: { "aria-hidden": "true" } }),
            createElement("p", { className: "route__title", text: step.title }),
            createElement("p", { className: "route__text", text: step.text }),
          ]),
        ),
      ),
    ]),
  ]);
}
