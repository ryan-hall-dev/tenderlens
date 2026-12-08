// @ts-check
/**
 * Report file export, shared by the irreversible `export_files` site action (after the
 * visitor approves the confirmation dialog) and the report screen's "Approve & download"
 * button (a direct user action, no model involved).
 *
 * Files are built from page state by code: the check record as JSON (for verify.html) and
 * the clarification request as plain text (letter.js). They are saved to this device only.
 *
 * Usage (report view): `exportReportFiles({ store, fileNames: ["clarification-request.txt", "check-record.json"] })`
 * → `{ ok: true, downloaded }` or `{ ok: false, reason }` (nothing is saved on a refusal).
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
  if (!Array.isArray(fileNames) || fileNames.length === 0) return "Choose at least one file.";
  const unknownFileName = fileNames.find((fileName) => !EXPORT_FILE_NAMES.includes(fileName));
  if (unknownFileName !== undefined) return `Unknown file ${JSON.stringify(unknownFileName)}; choose from ${EXPORT_FILE_NAMES.join(", ")}.`;
  if (new Set(fileNames).size !== fileNames.length) return "Each file can be chosen once.";
  const state = store.getState();
  if (state.results === null || state.resultsAreStale || state.checkRecord === null || state.fingerprint === null) {
    return "There is no finished, up-to-date check to export yet.";
  }
  if (fileNames.includes("clarification-request.txt") && state.reportDraft === null) {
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
 * Saves the chosen files to this device. Every file is built before any is saved, so a
 * refusal or a rendering error never leaves a partial export.
 * @param {{ store: Pick<TenderLensStore, "getState">, fileNames: string[], saveFile?: SaveFile }} request
 * @returns {{ ok: true, downloaded: string[] } | { ok: false, reason: string }}
 */
export function exportReportFiles({ store, fileNames, saveFile = downloadTextFile }) {
  const refusal = findExportRefusal({ store, fileNames });
  if (refusal !== null) return { ok: false, reason: refusal };
  const state = store.getState();
  const files = fileNames.map((fileName) => ({ fileName, ...buildExportFile(state, /** @type {ExportFileName} */ (fileName)) }));
  for (const file of files) saveFile(file.fileName, file.content, file.mimeType);
  return { ok: true, downloaded: [...fileNames] };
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
