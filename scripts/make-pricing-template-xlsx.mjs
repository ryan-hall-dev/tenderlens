// @ts-check
// Writes the Excel pricing schedule template and the Bid B Excel test fixture, as minimal
// hand-written SpreadsheetML zipped with the vendored fflate (no spreadsheet library).
//
// Usage: node scripts/make-pricing-template-xlsx.mjs
//
// Outputs (committed; re-run after changing the rows below or data/bids/bid_B_goldline.csv):
//   data/template/pricing_schedule_template.xlsx  the template the page offers for download:
//     the tender detail rows of data/template/pricing_schedule_template.csv, a blank row, the
//     table header and 2 example lines with prices blank. Inline strings; the price column is
//     formatted as Text, so a price is kept exactly as typed.
//   tests/unit/fixtures/xlsx/bid_B_goldline.xlsx  Bid B as Excel stores it: shared strings and
//     numeric cells (412, 89.5), for the CSV/Excel parity test.
// The zip timestamps are fixed, so re-running gives byte-identical files.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "../sites/tenderlens/js/vendor/fflate.js";
import { parsePricingSchedule } from "../sites/tenderlens/js/csv.js";
import { REPOSITORY_ROOT, isRunDirectly } from "./build-env.mjs";

const TEMPLATE_OUTPUT_PATH = path.join(REPOSITORY_ROOT, "data", "template", "pricing_schedule_template.xlsx");
const BID_B_CSV_PATH = path.join(REPOSITORY_ROOT, "data", "bids", "bid_B_goldline.csv");
const BID_B_FIXTURE_OUTPUT_PATH = path.join(REPOSITORY_ROOT, "tests", "unit", "fixtures", "xlsx", "bid_B_goldline.xlsx");

/** Zip entries need a date from 1980 on; a fixed one keeps the output reproducible. */
const FIXED_ZIP_ENTRY_TIME = new Date("2026-01-01T00:00:00Z");
const SPREADSHEET_NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONSHIPS_NAMESPACE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELATIONSHIPS_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/relationships";
const SCHEDULE_HEADER_ROW = ["line", "description", "quantity", "unit", "unit_price_incl_vat"];
const PRICE_COLUMN_INDEX = 4;
const SCHEDULE_COLUMN_WIDTHS = [22, 60, 12, 10, 22];
/** cellXfs indexes in styles.xml below. */
const TEXT_STYLE_INDEX = 1;
const BOLD_STYLE_INDEX = 2;

/** Same tender details as data/template/pricing_schedule_template.csv; bidder name and prices are the bidder's to fill in. */
export const TEMPLATE_ROWS = [
  ["tender_number", "UMZ/SCM/2026/041"],
  ["municipality", "Umzimvelo Local Municipality"],
  ["tender_description", "Cleaning, hygiene & protective supplies for clinics and depots"],
  ["delivery_town", "Umzimvelo"],
  ["bidder_name", ""],
  [],
  SCHEDULE_HEADER_ROW,
  [1, "Bucket, plastic, 10 L, with handle", 120, "each", ""],
  [2, "Mop, cotton, 400 g, with handle", 80, "each", ""],
];

/**
 * @typedef {string | number} WorkbookCellValue A string cell, or a numeric cell; "" is no cell.
 */

/**
 * @typedef {object} WorkbookOptions
 * @property {string} sheetName
 * @property {WorkbookCellValue[][]} rows rows[0] is row 1, row[0] is column A.
 * @property {"inline" | "shared"} stringStorage Inline strings (t="inlineStr") or a shared strings part (t="s").
 * @property {number[]} textColumnIndexes Columns formatted as Text.
 * @property {number[]} boldRowIndexes
 * @property {number[]} columnWidths In Excel character units, from column A.
 */

/** @param {string} text */
function escapeXml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** @param {string} text */
function textElement(text) {
  const preserveSpace = text !== text.trim() ? ' xml:space="preserve"' : "";
  return `<t${preserveSpace}>${escapeXml(text)}</t>`;
}

/** @param {number} columnIndex 0 = A */
function columnLetters(columnIndex) {
  let letters = "";
  for (let remaining = columnIndex + 1; remaining > 0; remaining = Math.floor((remaining - 1) / 26)) {
    letters = String.fromCharCode(65 + ((remaining - 1) % 26)) + letters;
  }
  return letters;
}

/**
 * The XML parts of a one-sheet workbook, by part name. Exported so tests can alter a part
 * (e.g. the sheet XML) before zipping.
 * @param {WorkbookOptions} options
 * @returns {Record<string, string>}
 */
export function buildWorkbookParts({ sheetName, rows, stringStorage, textColumnIndexes, boldRowIndexes, columnWidths }) {
  /** @type {string[]} */
  const sharedStrings = [];
  /** @type {Map<string, number>} */
  const sharedStringIndexes = new Map();
  const sharedStringIndex = (/** @type {string} */ text) => {
    if (!sharedStringIndexes.has(text)) {
      sharedStringIndexes.set(text, sharedStrings.length);
      sharedStrings.push(text);
    }
    return sharedStringIndexes.get(text);
  };

  const rowElements = rows.map((cells, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const cellElements = cells.flatMap((value, columnIndex) => {
      if (value === "") return [];
      const reference = `${columnLetters(columnIndex)}${rowNumber}`;
      const styleIndex = boldRowIndexes.includes(rowIndex) ? BOLD_STYLE_INDEX : textColumnIndexes.includes(columnIndex) ? TEXT_STYLE_INDEX : 0;
      const styleAttribute = styleIndex === 0 ? "" : ` s="${styleIndex}"`;
      if (typeof value === "number") return [`<c r="${reference}"${styleAttribute}><v>${value}</v></c>`];
      if (stringStorage === "shared") return [`<c r="${reference}"${styleAttribute} t="s"><v>${sharedStringIndex(value)}</v></c>`];
      return [`<c r="${reference}"${styleAttribute} t="inlineStr"><is>${textElement(value)}</is></c>`];
    });
    return `<row r="${rowNumber}">${cellElements.join("")}</row>`;
  });

  const columnElements = columnWidths.map((width, columnIndex) => {
    const styleAttribute = textColumnIndexes.includes(columnIndex) ? ` style="${TEXT_STYLE_INDEX}"` : "";
    return `<col min="${columnIndex + 1}" max="${columnIndex + 1}" width="${width}"${styleAttribute} customWidth="1"/>`;
  });

  const usesSharedStrings = sharedStrings.length > 0;
  /** @type {Record<string, string>} */
  const parts = {
    "[Content_Types].xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      (usesSharedStrings ? `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` : "") +
      `</Types>`,
    "_rels/.rels":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NAMESPACE}">` +
      `<Relationship Id="rId1" Type="${RELATIONSHIPS_NAMESPACE}/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
    "xl/workbook.xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${SPREADSHEET_NAMESPACE}" xmlns:r="${RELATIONSHIPS_NAMESPACE}">` +
      `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
      `</workbook>`,
    "xl/_rels/workbook.xml.rels":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NAMESPACE}">` +
      `<Relationship Id="rId1" Type="${RELATIONSHIPS_NAMESPACE}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${RELATIONSHIPS_NAMESPACE}/styles" Target="styles.xml"/>` +
      (usesSharedStrings ? `<Relationship Id="rId3" Type="${RELATIONSHIPS_NAMESPACE}/sharedStrings" Target="sharedStrings.xml"/>` : "") +
      `</Relationships>`,
    // The smallest stylesheet Excel accepts (2 fills are required), plus Text (numFmt 49) and bold.
    "xl/styles.xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="${SPREADSHEET_NAMESPACE}">` +
      `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
      `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="3">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
      `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
      `</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`,
    "xl/worksheets/sheet1.xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${SPREADSHEET_NAMESPACE}" xmlns:r="${RELATIONSHIPS_NAMESPACE}">` +
      `<cols>${columnElements.join("")}</cols>` +
      `<sheetData>${rowElements.join("")}</sheetData>` +
      `</worksheet>`,
  };
  if (usesSharedStrings) {
    parts["xl/sharedStrings.xml"] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="${SPREADSHEET_NAMESPACE}" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
      sharedStrings.map((text) => `<si>${textElement(text)}</si>`).join("") +
      `</sst>`;
  }
  return parts;
}

/**
 * Zips workbook parts (deflated, fixed timestamps).
 * @param {Record<string, string | Uint8Array>} partsByName
 * @returns {Uint8Array}
 */
export function zipWorkbookParts(partsByName) {
  const textEncoder = new TextEncoder();
  /** @type {Record<string, Uint8Array>} */
  const zipInput = {};
  for (const [partName, content] of Object.entries(partsByName)) {
    zipInput[partName] = typeof content === "string" ? textEncoder.encode(content) : content;
  }
  return zipSync(zipInput, { level: 9, mtime: FIXED_ZIP_ENTRY_TIME });
}

/**
 * @param {WorkbookOptions} options
 * @returns {Uint8Array}
 */
export function buildWorkbookBytes(options) {
  return zipWorkbookParts(buildWorkbookParts(options));
}

/** @returns {Uint8Array} */
export function buildTemplateWorkbookBytes() {
  return buildWorkbookBytes({
    sheetName: "Pricing schedule",
    rows: TEMPLATE_ROWS,
    stringStorage: "inline",
    textColumnIndexes: [PRICE_COLUMN_INDEX],
    boldRowIndexes: [TEMPLATE_ROWS.indexOf(SCHEDULE_HEADER_ROW)],
    columnWidths: SCHEDULE_COLUMN_WIDTHS,
  });
}

/**
 * Bid B as Excel would save it: prices and quantities as numbers, text as shared strings.
 * @returns {Promise<Uint8Array>}
 */
export async function buildBidBWorkbookBytes() {
  const result = parsePricingSchedule(new Uint8Array(await readFile(BID_B_CSV_PATH)), { fileName: path.basename(BID_B_CSV_PATH) });
  if (!result.ok) throw new Error(`${BID_B_CSV_PATH} does not parse: ${result.errors.map((error) => error.message).join(" ")}`);
  const { tender, lines } = result;
  /** @type {WorkbookCellValue[][]} */
  const rows = [
    ["tender_number", tender.tenderNumber],
    ["municipality", tender.municipality ?? ""],
    ["tender_description", tender.tenderDescription ?? ""],
    ["delivery_town", tender.deliveryTown],
    ["bidder_name", tender.bidderName],
    [],
    SCHEDULE_HEADER_ROW,
    ...lines.map((line) => [line.line, line.description, line.quantity, line.unit, line.unitPriceInclVatCents / 100]),
  ];
  return buildWorkbookBytes({
    sheetName: "Sheet1",
    rows,
    stringStorage: "shared",
    textColumnIndexes: [],
    boldRowIndexes: [],
    columnWidths: SCHEDULE_COLUMN_WIDTHS,
  });
}

if (isRunDirectly(import.meta.url)) {
  await writeFile(TEMPLATE_OUTPUT_PATH, buildTemplateWorkbookBytes());
  console.log(`[make-pricing-template-xlsx] wrote ${path.relative(REPOSITORY_ROOT, TEMPLATE_OUTPUT_PATH)}`);
  await writeFile(BID_B_FIXTURE_OUTPUT_PATH, await buildBidBWorkbookBytes());
  console.log(`[make-pricing-template-xlsx] wrote ${path.relative(REPOSITORY_ROOT, BID_B_FIXTURE_OUTPUT_PATH)}`);
}
