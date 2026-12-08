// Export code shared by the irreversible export_files site action and the direct
// "Approve & download" button (no model involved).
import { pageState } from "./page-state.js";

export const EXPORT_FILE_NAMES = ["tenderlens-report.txt", "clarification-request.txt", "check-record.json"];
const OBJECT_URL_LIFETIME_MILLISECONDS = 10000;

/** @param {string} fileName */
function fileContent(fileName) {
  if (fileName === "check-record.json") {
    return JSON.stringify({ run: pageState.run, receipts: [...pageState.receiptsByOrigin.values()] }, null, 2);
  }
  return `${fileName}\nSpike export generated at ${new Date().toISOString()}.\n`;
}

/** @param {string} fileName @param {string} content */
function downloadTextFile(fileName, content) {
  const objectUrl = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MILLISECONDS);
}

/** @param {string[]} fileNames */
export function exportFiles(fileNames) {
  for (const fileName of fileNames) {
    if (!EXPORT_FILE_NAMES.includes(fileName)) throw new Error(`Unknown export file ${fileName}.`);
    downloadTextFile(fileName, fileContent(fileName));
  }
  return { ok: true, downloaded: fileNames };
}
