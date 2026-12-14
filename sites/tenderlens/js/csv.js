// @ts-check
/**
 * Pricing schedule parser and validator, for CSV files and Excel workbooks (.xlsx).
 *
 * Reads the TenderLens pricing schedule template (data/README.md, "Pricing schedule CSV
 * format"): `key,value` tender detail rows, an optional blank separator row, the header
 * `line,description,quantity,unit,unit_price_incl_vat`, then one row per tender line.
 * CSV text and the first sheet of an .xlsx workbook (read by xlsx.js) both become rows of
 * text cells, and the same validation runs on those rows.
 *
 * The tender detail rows are optional. tender_number, delivery_town and bidder_name that are
 * absent or blank come back as "" and are listed in `missingTenderFields`, for the page to
 * ask for; they are not errors.
 *
 * Input quirks handled:
 * - bytes or text; UTF-8 with or without BOM. Bytes that are not valid UTF-8 are read as
 *   Windows-1252 (Excel's plain "CSV (Comma delimited)" on Windows).
 * - CRLF, LF and CR line endings; RFC 4180 quoting (commas, doubled quotes and line breaks
 *   inside quoted fields); rows padded with empty columns; blank rows anywhere.
 * - Semicolon-delimited files (Excel in locales whose list separator is `;`) are detected
 *   from the first non-blank row and supported. In those files a decimal comma is accepted
 *   (`1234,50`), because it can't be confused with the delimiter.
 * - Header and detail keys are matched case-insensitively, with spaces or hyphens read as
 *   underscores (`Delivery town` = `delivery_town`). Extra columns are ignored.
 * - Excel workbooks (.xlsx, recognised by their zip signature) are read from the first sheet,
 *   cached values only (see xlsx.js). Old .xls files, password-protected workbooks (both OLE
 *   compound documents) and .xlsb files are rejected with a "save as .xlsx or CSV" message.
 *   In a workbook a decimal comma is accepted, as cells can't be confused with a delimiter.
 *
 * Rand amounts (unit_price_incl_vat) accept `1234.50`, `1234.5`, `1234`, `R1234.50`,
 * `R 1 234.50` (space, no-break space or narrow no-break space thousands separators) and
 * `1,234.50` (comma thousands separators in groups of three). In comma-delimited files a
 * comma followed by 1 or 2 digits (`1234,50`) is rejected: a CSV saved that way usually
 * means the cell was text, and guessing could turn R1 234.50 into R123 450.00. At most
 * 2 decimal places. Converted to integer cents with string arithmetic (no floating point).
 *
 * Quantities are whole numbers from 1 to 100 000 (`1 200`, `1,200` and `120.00` accepted).
 * Unit prices are at most R999 999.99. These caps keep every line total and the bid total
 * exact as JavaScript numbers (200 \u00D7 100 000 \u00D7 99 999 999 cents < 2^53).
 *
 * Errors carry the file row number (1-based record number, the row number Excel shows; a
 * quoted field with a line break still counts as one row) and a plain-English message. No
 * message ever repeats a cell value: a misplaced row or a reordered header could put the
 * tender number or bidder name in any cell, and they must not reach the AI model.
 *
 * Browser and Node ES module; its only import is xlsx.js.
 */
import { readFirstSheetAsRows } from "./xlsx.js";

export const MAXIMUM_SCHEDULE_LINE_COUNT = 200;
export const MAXIMUM_QUANTITY = 100_000;
export const MAXIMUM_UNIT_PRICE_CENTS = 99_999_999;
/** Keeps a 200-line check's results within the runtime's 64 KB action-data limit for the AI model. */
export const MAXIMUM_DESCRIPTION_LENGTH = 200;

const SCHEDULE_COLUMN_NAMES = /** @type {const} */ (["line", "description", "quantity", "unit", "unit_price_incl_vat"]);
const REQUIRED_TENDER_FIELD_NAMES = /** @type {const} */ (["tender_number", "delivery_town", "bidder_name"]);
const OPTIONAL_TENDER_FIELD_NAMES = /** @type {const} */ (["municipality", "tender_description"]);
/** @type {Record<string, "tenderNumber" | "municipality" | "tenderDescription" | "deliveryTown" | "bidderName">} */
const TENDER_PROPERTY_BY_FIELD_NAME = {
  tender_number: "tenderNumber",
  municipality: "municipality",
  tender_description: "tenderDescription",
  delivery_town: "deliveryTown",
  bidder_name: "bidderName",
};
/** The supplier request format uses `|` as its field separator, so descriptions can't contain it. */
const REQUEST_FIELD_SEPARATOR = "|";
const NUMBER_FORMAT_HINT = "Write it like 1234.50.";

/**
 * @typedef {(typeof REQUIRED_TENDER_FIELD_NAMES)[number]} RequiredTenderFieldName
 */

/**
 * @typedef {object} ScheduleTender
 * @property {string} tenderNumber "" when the file doesn't give it (see missingTenderFields).
 * @property {string} [municipality]
 * @property {string} [tenderDescription]
 * @property {string} deliveryTown "" when the file doesn't give it.
 * @property {string} bidderName "" when the file doesn't give it.
 */

/**
 * @typedef {object} ScheduleLine
 * @property {number} line Tender line number (positive integer, unique).
 * @property {string} description Item description, whitespace collapsed to single spaces.
 * @property {number} quantity Whole number, 1 to MAXIMUM_QUANTITY.
 * @property {string} unit Unit of measure as written (e.g. `each`, `box`).
 * @property {number} unitPriceInclVatCents Bid price per unit, VAT included, delivered, in cents.
 */

/**
 * `not_a_csv` is no longer produced here; the upload UI still uses it for files over 2 MB.
 * @typedef {"not_a_csv" | "unsupported_workbook_format" | "empty_file" | "unclosed_quote"
 *   | "unknown_tender_field" | "duplicate_tender_field" | "extra_tender_value"
 *   | "missing_header_row" | "missing_column" | "duplicate_column" | "no_lines"
 *   | "too_many_lines" | "prices_blank" | "missing_value" | "bad_line_number"
 *   | "duplicate_line_number" | "bad_quantity" | "bad_price" | "bad_description"
 *   | import("./xlsx.js").WorkbookErrorCode} ScheduleErrorCode
 */

/**
 * @typedef {object} ScheduleError
 * @property {ScheduleErrorCode} code Stable machine-readable reason.
 * @property {number | null} rowNumber 1-based file row, or null when the problem is the whole file.
 * @property {string} message User-facing sentence, starting with "Row N: " when rowNumber is set.
 */

/**
 * @typedef {{ ok: true, tender: ScheduleTender, lines: ScheduleLine[], missingTenderFields: RequiredTenderFieldName[] }
 *   | { ok: false, errors: ScheduleError[] }} ParsePricingScheduleResult
 * `missingTenderFields` lists, in template order, the required tender details the file left
 * out or blank; their `tender` properties are "".
 */

/**
 * One row of the file, from CSV or from a worksheet.
 * @typedef {object} ScheduleRecord
 * @property {number} rowNumber 1-based row number in the file (the row number Excel shows).
 * @property {string[]} cells
 */

const EMPTY_FILE_MESSAGE = "The file is empty. Upload the bidder's filled-in pricing schedule.";
const UNSUPPORTED_WORKBOOK_FORMAT_MESSAGE =
  'This is an old Excel .xls file, a password-protected workbook or an .xlsb file, which TenderLens can\'t read. In Excel choose File > Save As > "Excel Workbook (.xlsx)" or "CSV UTF-8 (Comma delimited)", then upload that file.';
const NOT_A_WORKBOOK_MESSAGE =
  'This file is named as an Excel workbook but isn\'t one; it may be damaged. Open it in Excel and save it again as "Excel Workbook (.xlsx)" or "CSV UTF-8 (Comma delimited)", then upload that file.';

/**
 * Parses and validates a bidder's pricing schedule (CSV text or bytes, or .xlsx bytes).
 *
 * @param {string | Uint8Array | ArrayBuffer} textOrBytes File contents.
 * @param {{ fileName: string }} options `fileName` is used only to recognise Excel files.
 * @returns {ParsePricingScheduleResult}
 */
export function parsePricingSchedule(textOrBytes, { fileName }) {
  const fileFormat = detectFileFormat(textOrBytes, fileName);
  if (fileFormat === "unsupported_workbook") {
    return failure([fileError("unsupported_workbook_format", UNSUPPORTED_WORKBOOK_FORMAT_MESSAGE)]);
  }
  if (fileFormat === "xlsx") {
    if (typeof textOrBytes === "string") return failure([fileError("unreadable_workbook", NOT_A_WORKBOOK_MESSAGE)]);
    return parseWorkbookRows(textOrBytes instanceof Uint8Array ? textOrBytes : new Uint8Array(textOrBytes));
  }
  return parseCsvRows(textOrBytes);
}

/**
 * @param {string | Uint8Array | ArrayBuffer} textOrBytes
 * @returns {ParsePricingScheduleResult}
 */
function parseCsvRows(textOrBytes) {
  const text = decodeToText(textOrBytes).replace(/^\uFEFF/, "");
  if (text.trim() === "") return failure([fileError("empty_file", EMPTY_FILE_MESSAGE)]);
  const delimiter = detectDelimiter(text);
  const { records, unclosedQuoteRowNumber } = splitCsvRecords(text, delimiter);
  if (unclosedQuoteRowNumber !== null) {
    return failure([
      rowError(
        "unclosed_quote",
        unclosedQuoteRowNumber,
        "a quoted value starts here but its closing quote mark is missing. Check the file was saved from Excel as CSV.",
      ),
    ]);
  }
  // In a semicolon file a decimal comma can't be confused with the delimiter.
  return validateSchedule(records, { decimalCommaAllowed: delimiter === ";" });
}

/**
 * @param {Uint8Array} bytes
 * @returns {ParsePricingScheduleResult}
 */
function parseWorkbookRows(bytes) {
  const workbookResult = readFirstSheetAsRows(bytes);
  if (!workbookResult.ok) return failure(workbookResult.errors);
  /** @type {ScheduleRecord[]} */
  const records = workbookResult.rows.map((cells, rowIndex) => ({ rowNumber: rowIndex + 1, cells }));
  if (records.every(isBlankRecord)) return failure([fileError("empty_file", EMPTY_FILE_MESSAGE)]);
  return validateSchedule(records, { decimalCommaAllowed: true });
}

/**
 * @param {ScheduleRecord[]} records Every row of the file, blank ones included.
 * @param {{ decimalCommaAllowed: boolean }} numberOptions Whether `1234,50` is a rand amount.
 * @returns {ParsePricingScheduleResult}
 */
function validateSchedule(records, numberOptions) {
  const nonBlankRecords = records.filter((record) => !isBlankRecord(record));
  // Columns may be in any order, so the header is the first row naming both line and description.
  const headerIndex = nonBlankRecords.findIndex((record) => {
    const normalisedCells = record.cells.map(normaliseKey);
    return normalisedCells.includes("line") && normalisedCells.includes("description");
  });
  if (headerIndex === -1) {
    return failure([
      fileError(
        "missing_header_row",
        `Couldn't find the header row "${SCHEDULE_COLUMN_NAMES.join(",")}". Use the TenderLens pricing schedule template.`,
      ),
    ]);
  }
  const headerRecord = nonBlankRecords[headerIndex];
  const tenderResult = readTenderFields(nonBlankRecords.slice(0, headerIndex));
  const linesResult = readScheduleLines(headerRecord, nonBlankRecords.slice(headerIndex + 1), numberOptions);
  const errors = [...tenderResult.errors, ...linesResult.errors];
  if (errors.length > 0) return failure(errors);
  return { ok: true, tender: tenderResult.tender, lines: linesResult.lines, missingTenderFields: tenderResult.missingTenderFields };
}

/**
 * @param {ScheduleRecord[]} tenderRecords Non-blank rows above the header.
 * @returns {{ tender: ScheduleTender, missingTenderFields: RequiredTenderFieldName[], errors: ScheduleError[] }}
 */
function readTenderFields(tenderRecords) {
  /** @type {ScheduleError[]} */
  const errors = [];
  /** @type {Map<string, string>} field name → value */
  const valuesByFieldName = new Map();
  /** @type {Set<string>} */
  const knownFieldNames = new Set([...REQUIRED_TENDER_FIELD_NAMES, ...OPTIONAL_TENDER_FIELD_NAMES]);

  for (const { rowNumber, cells } of tenderRecords) {
    const fieldName = normaliseKey(cells[0]);
    if (!knownFieldNames.has(fieldName)) {
      errors.push(
        rowError(
          "unknown_tender_field",
          rowNumber,
          // The cell isn't echoed: a misplaced row could hold the bidder name.
          `the first column isn't a tender detail TenderLens knows. The details above the header row are ${[...REQUIRED_TENDER_FIELD_NAMES, ...OPTIONAL_TENDER_FIELD_NAMES].join(", ")}.`,
        ),
      );
      continue;
    }
    if (valuesByFieldName.has(fieldName)) {
      errors.push(rowError("duplicate_tender_field", rowNumber, `${fieldName} appears twice. Keep one row for it.`));
      continue;
    }
    if (cells.slice(2).some((cell) => cell.trim() !== "")) {
      errors.push(
        rowError(
          "extra_tender_value",
          rowNumber,
          `${fieldName} has more than one value. Put the whole value in the second column (in quotes if it contains a comma).`,
        ),
      );
      continue;
    }
    valuesByFieldName.set(fieldName, collapseWhitespace(cells[1] ?? ""));
  }

  const missingTenderFields = REQUIRED_TENDER_FIELD_NAMES.filter((fieldName) => (valuesByFieldName.get(fieldName) ?? "") === "");

  /** @type {Record<string, string>} */
  const tender = {};
  for (const fieldName of missingTenderFields) tender[TENDER_PROPERTY_BY_FIELD_NAME[fieldName]] = "";
  for (const [fieldName, value] of valuesByFieldName) {
    if (value !== "") tender[TENDER_PROPERTY_BY_FIELD_NAME[fieldName]] = value;
  }
  return { tender: /** @type {ScheduleTender} */ (/** @type {unknown} */ (tender)), missingTenderFields, errors };
}

/**
 * @param {ScheduleRecord} headerRecord
 * @param {ScheduleRecord[]} lineRecords Non-blank rows below the header.
 * @param {{ decimalCommaAllowed: boolean }} numberOptions
 * @returns {{ lines: ScheduleLine[], errors: ScheduleError[] }}
 */
function readScheduleLines(headerRecord, lineRecords, numberOptions) {
  const columnResult = findColumnIndexes(headerRecord);
  if (columnResult.errors.length > 0) return { lines: [], errors: columnResult.errors };
  const columnIndexes = columnResult.columnIndexes;

  if (lineRecords.length === 0) {
    return {
      lines: [],
      errors: [
        fileError("no_lines", `There are no item lines under the header row (row ${headerRecord.rowNumber}).`),
      ],
    };
  }
  if (lineRecords.length > MAXIMUM_SCHEDULE_LINE_COUNT) {
    return {
      lines: [],
      errors: [
        fileError(
          "too_many_lines",
          `The schedule has ${lineRecords.length} item lines. TenderLens checks up to ${MAXIMUM_SCHEDULE_LINE_COUNT} lines; split it into smaller files.`,
        ),
      ],
    };
  }
  /** @param {ScheduleRecord} record @param {keyof typeof columnIndexes} columnName */
  const cellValue = (record, columnName) => (record.cells[columnIndexes[columnName]] ?? "").trim();

  const everyPriceIsBlank = lineRecords.every((record) => cellValue(record, "unit_price_incl_vat") === "");
  /** @type {ScheduleError[]} */
  const errors = [];
  if (everyPriceIsBlank) {
    errors.push(
      fileError(
        "prices_blank",
        "Every unit price is blank, so this looks like the empty template. Upload the bidder's pricing schedule with their prices filled in.",
      ),
    );
  }

  /** @type {ScheduleLine[]} */
  const lines = [];
  /** @type {Map<number, number>} line number → row number it first appeared on */
  const rowNumberByLineNumber = new Map();
  for (const record of lineRecords) {
    /** @type {ScheduleError[]} */
    const rowErrors = [];
    const { rowNumber } = record;

    const lineText = cellValue(record, "line");
    const lineNumber = parseLineNumber(lineText);
    if (lineText === "") {
      rowErrors.push(rowError("missing_value", rowNumber, "the line number is blank."));
    } else if (lineNumber === null) {
      rowErrors.push(
        rowError("bad_line_number", rowNumber, "the line number isn't a whole number of 1 or more."),
      );
    } else if (rowNumberByLineNumber.has(lineNumber)) {
      rowErrors.push(
        rowError(
          "duplicate_line_number",
          rowNumber,
          `line ${lineNumber} appears twice (first on row ${rowNumberByLineNumber.get(lineNumber)}). Each line number must be unique.`,
        ),
      );
    } else {
      rowNumberByLineNumber.set(lineNumber, rowNumber);
    }
    const lineLabel = lineNumber === null ? "this line" : `line ${lineNumber}`;

    const description = collapseWhitespace(cellValue(record, "description"));
    if (description === "") {
      rowErrors.push(rowError("missing_value", rowNumber, `the description for ${lineLabel} is blank.`));
    } else if (description.length > MAXIMUM_DESCRIPTION_LENGTH) {
      rowErrors.push(
        rowError(
          "bad_description",
          rowNumber,
          `the description for ${lineLabel} is ${description.length} characters long. Shorten it to ${MAXIMUM_DESCRIPTION_LENGTH} characters or fewer.`,
        ),
      );
    } else if (description.includes(REQUEST_FIELD_SEPARATOR)) {
      rowErrors.push(
        rowError(
          "bad_description",
          rowNumber,
          `the description for ${lineLabel} contains "${REQUEST_FIELD_SEPARATOR}". Replace it with "/" or a comma.`,
        ),
      );
    }

    const unit = collapseWhitespace(cellValue(record, "unit"));
    if (unit === "") rowErrors.push(rowError("missing_value", rowNumber, `the unit for ${lineLabel} is blank.`));

    const quantityText = cellValue(record, "quantity");
    const quantityResult = parseQuantity(quantityText);
    if (quantityText === "") {
      rowErrors.push(rowError("missing_value", rowNumber, `the quantity for ${lineLabel} is blank.`));
    } else if ("problem" in quantityResult) {
      rowErrors.push(
        rowError("bad_quantity", rowNumber, `the quantity for ${lineLabel} ${quantityResult.problem}`),
      );
    }

    const priceText = cellValue(record, "unit_price_incl_vat");
    const priceResult = parseRandToCents(priceText, numberOptions);
    if (priceText === "") {
      // One file-level message covers the empty template; don't repeat it for every row.
      if (!everyPriceIsBlank) {
        rowErrors.push(rowError("missing_value", rowNumber, `the unit price for ${lineLabel} is blank.`));
      }
    } else if ("problem" in priceResult) {
      rowErrors.push(
        rowError("bad_price", rowNumber, `the unit price for ${lineLabel} ${priceResult.problem}`),
      );
    }

    if (rowErrors.length > 0 || lineNumber === null || "problem" in quantityResult || "problem" in priceResult) {
      errors.push(...rowErrors);
      continue;
    }
    lines.push({
      line: lineNumber,
      description,
      quantity: quantityResult.value,
      unit,
      unitPriceInclVatCents: priceResult.value,
    });
  }
  return { lines, errors };
}

/**
 * @param {ScheduleRecord} headerRecord
 * @returns {{ columnIndexes: Record<(typeof SCHEDULE_COLUMN_NAMES)[number], number>, errors: ScheduleError[] }}
 */
function findColumnIndexes(headerRecord) {
  const normalisedHeaderCells = headerRecord.cells.map(normaliseKey);
  /** @type {ScheduleError[]} */
  const errors = [];
  /** @type {Record<string, number>} */
  const columnIndexes = {};
  const missingColumnNames = [];
  for (const columnName of SCHEDULE_COLUMN_NAMES) {
    const firstIndex = normalisedHeaderCells.indexOf(columnName);
    if (firstIndex === -1) {
      missingColumnNames.push(columnName);
    } else if (normalisedHeaderCells.lastIndexOf(columnName) !== firstIndex) {
      errors.push(
        rowError("duplicate_column", headerRecord.rowNumber, `the header row has the column ${columnName} twice.`),
      );
    } else {
      columnIndexes[columnName] = firstIndex;
    }
  }
  if (missingColumnNames.length > 0) {
    errors.push(
      rowError(
        "missing_column",
        headerRecord.rowNumber,
        `the header row is missing the column${missingColumnNames.length > 1 ? "s" : ""} ${missingColumnNames.join(", ")}. The columns are ${SCHEDULE_COLUMN_NAMES.join(", ")}.`,
      ),
    );
  }
  return {
    columnIndexes: /** @type {Record<(typeof SCHEDULE_COLUMN_NAMES)[number], number>} */ (columnIndexes),
    errors,
  };
}

/**
 * @param {string} text Trimmed cell text.
 * @returns {number | null}
 */
function parseLineNumber(text) {
  if (!/^\d+$/.test(text)) return null;
  const lineNumber = Number(text);
  return lineNumber >= 1 && Number.isSafeInteger(lineNumber) ? lineNumber : null;
}

/**
 * @param {string} text Trimmed cell text.
 * @returns {{ value: number } | { problem: string }}
 */
function parseQuantity(text) {
  if (text.startsWith("-")) return { problem: "must be at least 1." };
  const partsResult = splitNumberParts(text, { decimalCommaAllowed: false });
  if ("problem" in partsResult) return { problem: "isn't a whole number. Write it like 120." };
  const { integerDigits, fractionDigits } = partsResult;
  if (/[1-9]/.test(fractionDigits)) return { problem: "isn't a whole number. Write it like 120." };
  const quantity = Number(integerDigits);
  if (quantity < 1) return { problem: "must be at least 1." };
  if (quantity > MAXIMUM_QUANTITY) {
    return { problem: `is more than 100 000, the most TenderLens checks.` };
  }
  return { value: quantity };
}

/**
 * Rand text to integer cents, using only string and integer arithmetic.
 *
 * @param {string} text Trimmed cell text.
 * @param {{ decimalCommaAllowed: boolean }} numberOptions
 * @returns {{ value: number } | { problem: string }}
 */
function parseRandToCents(text, { decimalCommaAllowed }) {
  const withoutCurrency = text.replace(/^R\s*/i, "");
  if (/^-|^\(.*\)$/.test(withoutCurrency) || /^-\s*R/i.test(text)) return { problem: "can't be negative." };
  const partsResult = splitNumberParts(withoutCurrency, { decimalCommaAllowed });
  if ("problem" in partsResult) return { problem: partsResult.problem };
  const { integerDigits, fractionDigits } = partsResult;
  if (fractionDigits.length > 2) return { problem: "has more than 2 decimal places. Rand amounts have cents only." };
  const cents = Number(integerDigits) * 100 + Number(fractionDigits.padEnd(2, "0"));
  if (cents === 0) return { problem: "is zero. Enter the bidder's price per unit." };
  if (cents > MAXIMUM_UNIT_PRICE_CENTS) return { problem: "is more than R999 999.99, the most TenderLens checks." };
  return { value: cents };
}

/**
 * Splits a non-negative decimal into its digit strings, removing thousands separators.
 *
 * @param {string} text
 * @param {{ decimalCommaAllowed: boolean }} options
 * @returns {{ integerDigits: string, fractionDigits: string } | { problem: string }}
 */
function splitNumberParts(text, { decimalCommaAllowed }) {
  const spacedText = text.replace(/[\u00A0\u202F]/g, " ").trim();
  const notANumber = { problem: `isn't a number. ${NUMBER_FORMAT_HINT}` };
  let integerPart = spacedText;
  let fractionPart = "";

  const decimalPointMatch = /^([^.]*)\.(\d+)$/.exec(spacedText);
  const decimalCommaMatch = /^([\d ]*\d),(\d{1,2})$/.exec(spacedText);
  if (decimalPointMatch) {
    [, integerPart, fractionPart] = decimalPointMatch;
  } else if (decimalCommaMatch) {
    if (!decimalCommaAllowed) {
      return { problem: `uses a comma as the decimal point. Use a full stop instead: ${NUMBER_FORMAT_HINT}` };
    }
    [, integerPart, fractionPart] = decimalCommaMatch;
  }

  // Thousands separators only between groups of exactly three digits: "1 234", "1,234".
  const groupedMatch = /^\d{1,3}(?:([ ,])\d{3})(?:\1\d{3})*$/.test(integerPart);
  if (groupedMatch) integerPart = integerPart.replace(/[ ,]/g, "");
  if (!/^\d+$/.test(integerPart)) return notANumber;
  // Keep within safe-integer range before Number(); anything longer is over every cap anyway.
  const integerDigits = integerPart.replace(/^0+(?=\d)/, "");
  if (integerDigits.length > 12) return { problem: "is too large." };
  return { integerDigits, fractionDigits: fractionPart };
}

/**
 * Splits CSV text into records per RFC 4180, accepting CRLF, LF or CR row endings.
 * Lenient where Excel is: a quote inside an unquoted field is kept as a literal character.
 *
 * @param {string} text
 * @param {string} delimiter
 * @returns {{ records: ScheduleRecord[], unclosedQuoteRowNumber: number | null }}
 */
function splitCsvRecords(text, delimiter) {
  /** @type {ScheduleRecord[]} */
  const records = [];
  /** @type {string[]} */
  let cells = [];
  let cellText = "";
  let insideQuotes = false;
  let quotedFieldStartRowNumber = 0;

  const finishRecord = () => {
    cells.push(cellText);
    records.push({ rowNumber: records.length + 1, cells });
    cells = [];
    cellText = "";
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (insideQuotes) {
      if (character === '"' && text[index + 1] === '"') {
        cellText += '"';
        index += 1;
      } else if (character === '"') {
        insideQuotes = false;
      } else {
        cellText += character;
      }
    } else if (character === '"' && cellText === "") {
      insideQuotes = true;
      quotedFieldStartRowNumber = records.length + 1;
    } else if (character === delimiter) {
      cells.push(cellText);
      cellText = "";
    } else if (character === "\r" || character === "\n") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      finishRecord();
    } else {
      cellText += character;
    }
  }
  if (insideQuotes) return { records, unclosedQuoteRowNumber: quotedFieldStartRowNumber };
  // Text not ending in a line break still has a last record to finish.
  if (cellText !== "" || cells.length > 0) finishRecord();
  return { records, unclosedQuoteRowNumber: null };
}

/**
 * Picks `;` when the first non-blank row has more semicolons than commas outside quotes.
 *
 * @param {string} text
 * @returns {"," | ";"}
 */
function detectDelimiter(text) {
  const firstRow = text.split(/\r\n|\r|\n/).find((row) => row.trim() !== "") ?? "";
  const outsideQuotes = firstRow.replace(/"(?:[^"]|"")*"/g, "");
  const semicolonCount = outsideQuotes.split(";").length - 1;
  const commaCount = outsideQuotes.split(",").length - 1;
  return semicolonCount > commaCount ? ";" : ",";
}

/**
 * @param {string | Uint8Array | ArrayBuffer} textOrBytes
 * @returns {string}
 */
function decodeToText(textOrBytes) {
  if (typeof textOrBytes === "string") return textOrBytes;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(textOrBytes);
  } catch {
    // Not valid UTF-8: Excel's plain "CSV (Comma delimited)" writes Windows-1252.
    return new TextDecoder("windows-1252").decode(textOrBytes);
  }
}

/**
 * The file's format from its first bytes, falling back to the name for text input.
 * @param {string | Uint8Array | ArrayBuffer} textOrBytes
 * @param {string} fileName
 * @returns {"csv" | "xlsx" | "unsupported_workbook"}
 */
function detectFileFormat(textOrBytes, fileName) {
  if (/\.(xls|xlsb)$/i.test(fileName)) return "unsupported_workbook";
  if (typeof textOrBytes !== "string") {
    const bytes = textOrBytes instanceof Uint8Array ? textOrBytes : new Uint8Array(textOrBytes);
    const startsWith = (/** @type {number[]} */ signature) => signature.every((byte, index) => bytes[index] === byte);
    // .xlsx is a zip archive; .xls and password-protected workbooks are OLE compound documents.
    if (startsWith([0x50, 0x4b, 0x03, 0x04])) return "xlsx";
    if (startsWith([0xd0, 0xcf, 0x11, 0xe0])) return "unsupported_workbook";
  }
  return /\.xls[xm]$/i.test(fileName) ? "xlsx" : "csv";
}

/** @param {ScheduleRecord} record */
function isBlankRecord(record) {
  return record.cells.every((cell) => cell.trim() === "");
}

/** @param {string | undefined} key */
function normaliseKey(key) {
  return (key ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** @param {string} text */
function collapseWhitespace(text) {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * @param {ScheduleErrorCode} code
 * @param {number} rowNumber
 * @param {string} problem Sentence fragment starting in lower case.
 * @returns {ScheduleError}
 */
function rowError(code, rowNumber, problem) {
  return { code, rowNumber, message: `Row ${rowNumber}: ${problem}` };
}

/**
 * @param {ScheduleErrorCode} code
 * @param {string} message
 * @returns {ScheduleError}
 */
function fileError(code, message) {
  return { code, rowNumber: null, message };
}

/**
 * @param {ScheduleError[]} errors
 * @returns {ParsePricingScheduleResult}
 */
function failure(errors) {
  return { ok: false, errors };
}
