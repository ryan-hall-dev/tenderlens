// @ts-check
/**
 * Report file export, shared by the irreversible `export_files` site action (after the
 * visitor approves the confirmation dialog) and the report screen's per-file download
 * buttons (a direct user action, no model involved).
 *
 * One file per call: browsers (Chrome's "multiple downloads" block) may silently drop a
 * second download started by the same click, so every approval or click saves at most one.
 *
 * Files are built from page state by code: the check record as JSON (for verify.html) and
 * the clarification request as plain text (letter.js). They are saved to this device only.
 * The check record is saved as `check-record-<YYYY-MM-DD>-<short code>.json` so records of
 * different checks are easy to tell apart; the file name argument stays "check-record.json".
 *
 * Usage: `exportReportFiles({ store, fileNames: ["check-record.json"] })`
 * → `{ ok: true, downloadStarted: "check-record-2026-12-07-TL-….json" }` or `{ ok: false, reason }`
 * (nothing is saved on a refusal). The page can't know whether the browser kept the file,
 * so callers say the download started, not that it was saved.
 */

import { formatClarificationLetterText, renderClarificationLetter } from "./letter.js";

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../fair-range.js").FairRangeResult} FairRangeResult */

/** @typedef {'clarification-request.txt' | 'check-record.json'} ExportFileName */

/** @type {readonly ExportFileName[]} */
export const EXPORT_FILE_NAMES = Object.freeze(["clarification-request.txt", "check-record.json"]);

const OBJECT_URL_LIFETIME_MILLISECONDS = 10_000;

/**
 * Saves one file. The default downloads it through a temporary link.
 * @typedef {(fileName: string, content: string, mimeType: string) => void} SaveFile
 */

/**
 * Why these files can't be exported now, or null when they can.
 * @param {{ store: Pick<TenderLensStore, "getState">, fileNames: unknown }} request
 * @returns {string | null} user-safe reason
 */
export function findExportRefusal({ store, fileNames }) {
  if (!Array.isArray(fileNames) || fileNames.length === 0) return "Choose one file.";
  if (fileNames.length > 1) return "Choose one file per download: export each file with its own call, so the browser doesn't block the second download.";
  const [fileName] = fileNames;
  if (!EXPORT_FILE_NAMES.includes(fileName)) return `Unknown file ${JSON.stringify(fileName)}; choose from ${EXPORT_FILE_NAMES.join(", ")}.`;
  const state = store.getState();
  if (state.results === null || state.resultsAreStale || state.checkRecord === null || state.fingerprint === null) {
    return "There is no finished, up-to-date check to export yet.";
  }
  if (fileName === "clarification-request.txt" && state.reportDraft === null) {
    return "There is no clarification request draft yet. Draft it first.";
  }
  return null;
}

/**
 * The content of one export file.
 * @param {TenderLensState} state a state that passed findExportRefusal
 * @param {ExportFileName} fileName
 * @returns {{ content: string, mimeType: string }}
 */
export function buildExportFile(state, fileName) {
  if (fileName === "check-record.json") {
    return { content: `${JSON.stringify(state.checkRecord, null, 2)}\n`, mimeType: "application/json" };
  }
  const letter = renderClarificationLetter({
    tender: /** @type {NonNullable<TenderLensState["tender"]>} */ (state.tender),
    results: /** @type {FairRangeResult} */ (state.results),
    reportDraft: /** @type {NonNullable<TenderLensState["reportDraft"]>} */ (state.reportDraft),
  });
  return { content: formatClarificationLetterText(letter), mimeType: "text/plain;charset=utf-8" };
}

/**
 * The name a file is saved under. The check record carries its check's date (UTC, from
 * `createdAt`) and fingerprint short code; the clarification request keeps its name.
 * @param {TenderLensState} state a state that passed findExportRefusal
 * @param {ExportFileName} fileName
 * @returns {string}
 */
export function savedFileNameFor(state, fileName) {
  if (fileName !== "check-record.json") return fileName;
  const checkRecord = /** @type {NonNullable<TenderLensState["checkRecord"]>} */ (state.checkRecord);
  const fingerprint = /** @type {NonNullable<TenderLensState["fingerprint"]>} */ (state.fingerprint);
  return `check-record-${checkRecord.createdAt.slice(0, "YYYY-MM-DD".length)}-${fingerprint.shortCode}.json`;
}

/**
 * Starts the download of exactly one file on this device.
 * @param {{ store: Pick<TenderLensStore, "getState">, fileNames: string[], saveFile?: SaveFile }} request
 * @returns {{ ok: true, downloadStarted: string } | { ok: false, reason: string }}
 */
export function exportReportFiles({ store, fileNames, saveFile = downloadTextFile }) {
  const refusal = findExportRefusal({ store, fileNames });
  if (refusal !== null) return { ok: false, reason: refusal };
  const state = store.getState();
  const fileName = /** @type {ExportFileName} */ (fileNames[0]);
  const { content, mimeType } = buildExportFile(state, fileName);
  const savedFileName = savedFileNameFor(state, fileName);
  saveFile(savedFileName, content, mimeType);
  return { ok: true, downloadStarted: savedFileName };
}

/** @type {SaveFile} */
export function downloadTextFile(fileName, content, mimeType) {
  const objectUrl = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MILLISECONDS);
}
