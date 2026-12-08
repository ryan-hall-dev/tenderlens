// @ts-check
/**
 * TenderLens supplier request text: the one fixed format TenderLens sends to every
 * market supplier's `quote_items` action, and that every supplier bridge parses.
 *
 * Exact format (LF line endings, NO trailing newline):
 *
 *   TENDERLENS-QUOTE/1
 *   town: <delivery town>
 *   <line>|<quantity>|<description>
 *   ...
 *
 * Privacy: the request carries only line numbers, quantities, descriptions and the
 * delivery town. Never add prices, the bidder name or the tender number.
 *
 * Determinism: `formatRequest` trims the town and each description and keeps the
 * lines in the order given, so the same schedule always gives byte-identical text
 * (TenderLens compares the captured `request_text` with the expected text exactly).
 * `parseRequest` is strict: it accepts only canonical text, so
 * `formatRequest(parseRequest(text)) === text` for every text it accepts.
 *
 * Browser and Node ES module, no dependencies. Copied to `<site>/shared/` by
 * `scripts/copy-assets.mjs`.
 */

export const REQUEST_FORMAT_HEADER = "TENDERLENS-QUOTE/1";
export const MAXIMUM_REQUEST_LINE_COUNT = 200;

const TOWN_PREFIX = "town: ";
const FIELD_SEPARATOR = "|";
const CANONICAL_POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]*$/;

/**
 * @typedef {object} RequestLine
 * @property {number} line Tender line number (positive integer, unique in the request).
 * @property {number} quantity Quantity ordered (positive integer).
 * @property {string} description Item description (no `|`, no line breaks).
 */

/**
 * @typedef {object} SupplierRequest
 * @property {string} town Delivery town.
 * @property {RequestLine[]} lines Tender lines in schedule order (1 to 200).
 */

/** Thrown for any request that does not follow the format. */
export class RequestFormatError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "RequestFormatError";
  }
}

/**
 * @param {unknown} value
 * @param {string} fieldLabel
 * @returns {number}
 */
function requirePositiveSafeInteger(value, fieldLabel) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new RequestFormatError(`${fieldLabel} must be a positive whole number, got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * @param {string} text
 * @param {string} fieldLabel
 */
function rejectLineBreaks(text, fieldLabel) {
  if (/[\r\n]/.test(text)) {
    throw new RequestFormatError(`${fieldLabel} must not contain line breaks.`);
  }
}

/**
 * @param {unknown} description
 * @param {string} fieldLabel
 * @returns {string} the trimmed description
 */
function requireValidDescription(description, fieldLabel) {
  if (typeof description !== "string") {
    throw new RequestFormatError(`${fieldLabel} must be text.`);
  }
  rejectLineBreaks(description, fieldLabel);
  if (description.includes(FIELD_SEPARATOR)) {
    throw new RequestFormatError(`${fieldLabel} must not contain "${FIELD_SEPARATOR}" (it separates the request fields).`);
  }
  const trimmedDescription = description.trim();
  if (trimmedDescription === "") {
    throw new RequestFormatError(`${fieldLabel} must not be empty.`);
  }
  return trimmedDescription;
}

/**
 * @param {unknown} town
 * @returns {string} the trimmed town
 */
function requireValidTown(town) {
  if (typeof town !== "string") {
    throw new RequestFormatError("Delivery town must be text.");
  }
  rejectLineBreaks(town, "Delivery town");
  const trimmedTown = town.trim();
  if (trimmedTown === "") {
    throw new RequestFormatError("Delivery town is missing.");
  }
  return trimmedTown;
}

/**
 * @param {number} lineCount
 */
function requireLineCountInLimits(lineCount) {
  if (lineCount === 0) {
    throw new RequestFormatError("The request has no tender lines.");
  }
  if (lineCount > MAXIMUM_REQUEST_LINE_COUNT) {
    throw new RequestFormatError(
      `The request has ${lineCount} tender lines; the maximum is ${MAXIMUM_REQUEST_LINE_COUNT}.`,
    );
  }
}

/**
 * Builds the canonical request text. Rejects (never escapes) a `|` or line break in a
 * description, so the text a supplier sees is exactly what the bidder wrote.
 *
 * @param {SupplierRequest} supplierRequest
 * @returns {string} request text, LF line endings, no trailing newline
 * @throws {RequestFormatError}
 */
export function formatRequest(supplierRequest) {
  if (supplierRequest === null || typeof supplierRequest !== "object") {
    throw new RequestFormatError("The request must be an object with town and lines.");
  }
  const town = requireValidTown(supplierRequest.town);
  if (!Array.isArray(supplierRequest.lines)) {
    throw new RequestFormatError("The request lines must be a list.");
  }
  requireLineCountInLimits(supplierRequest.lines.length);

  const seenLineNumbers = new Set();
  const formattedLines = supplierRequest.lines.map((requestLine, lineIndex) => {
    const lineLabel = `Request line ${lineIndex + 1}`;
    if (requestLine === null || typeof requestLine !== "object") {
      throw new RequestFormatError(`${lineLabel} must be an object with line, quantity and description.`);
    }
    const lineNumber = requirePositiveSafeInteger(requestLine.line, `${lineLabel}: line number`);
    if (seenLineNumbers.has(lineNumber)) {
      throw new RequestFormatError(`Tender line number ${lineNumber} appears more than once.`);
    }
    seenLineNumbers.add(lineNumber);
    const quantity = requirePositiveSafeInteger(requestLine.quantity, `Tender line ${lineNumber}: quantity`);
    const description = requireValidDescription(requestLine.description, `Tender line ${lineNumber}: description`);
    return [lineNumber, quantity, description].join(FIELD_SEPARATOR);
  });

  return [REQUEST_FORMAT_HEADER, `${TOWN_PREFIX}${town}`, ...formattedLines].join("\n");
}

/**
 * @param {string} fieldText
 * @param {string} fieldLabel
 * @returns {number}
 */
function parseCanonicalPositiveInteger(fieldText, fieldLabel) {
  if (!CANONICAL_POSITIVE_INTEGER_PATTERN.test(fieldText)) {
    throw new RequestFormatError(`${fieldLabel} must be a positive whole number, got "${fieldText}".`);
  }
  const parsedNumber = Number(fieldText);
  if (!Number.isSafeInteger(parsedNumber)) {
    throw new RequestFormatError(`${fieldLabel} is too large: "${fieldText}".`);
  }
  return parsedNumber;
}

/**
 * Parses canonical request text (as produced by `formatRequest`). Strict: CRLF line
 * endings, a trailing newline, blank lines or extra whitespace around fields are errors.
 *
 * @param {string} requestText
 * @returns {SupplierRequest}
 * @throws {RequestFormatError}
 */
export function parseRequest(requestText) {
  if (typeof requestText !== "string") {
    throw new RequestFormatError("The request text must be text.");
  }
  if (requestText.includes("\r")) {
    throw new RequestFormatError("The request text must use LF line endings only (found a carriage return).");
  }
  if (requestText.endsWith("\n")) {
    throw new RequestFormatError("The request text must not end with a newline.");
  }
  const textRows = requestText.split("\n");
  if (textRows[0] !== REQUEST_FORMAT_HEADER) {
    throw new RequestFormatError(`The request text must start with the line "${REQUEST_FORMAT_HEADER}".`);
  }
  const townRow = textRows[1];
  if (townRow === undefined || !townRow.startsWith(TOWN_PREFIX)) {
    throw new RequestFormatError(`Row 2 must be the delivery town, written "${TOWN_PREFIX}<town>".`);
  }
  const town = townRow.slice(TOWN_PREFIX.length);
  if (town.trim() === "") {
    throw new RequestFormatError("Delivery town is missing.");
  }
  if (town !== town.trim()) {
    throw new RequestFormatError("Delivery town must not start or end with spaces.");
  }

  const lineRows = textRows.slice(2);
  requireLineCountInLimits(lineRows.length);

  const seenLineNumbers = new Set();
  /** @type {RequestLine[]} */
  const lines = lineRows.map((lineRow, lineRowIndex) => {
    const rowLabel = `Row ${lineRowIndex + 3}`;
    const fields = lineRow.split(FIELD_SEPARATOR);
    if (fields.length !== 3) {
      throw new RequestFormatError(
        `${rowLabel} must be "<line>|<quantity>|<description>" with exactly two "${FIELD_SEPARATOR}" separators.`,
      );
    }
    const [lineNumberText, quantityText, description] = fields;
    const lineNumber = parseCanonicalPositiveInteger(lineNumberText, `${rowLabel}: line number`);
    if (seenLineNumbers.has(lineNumber)) {
      throw new RequestFormatError(`Tender line number ${lineNumber} appears more than once.`);
    }
    seenLineNumbers.add(lineNumber);
    const quantity = parseCanonicalPositiveInteger(quantityText, `${rowLabel}: quantity`);
    if (description.trim() === "") {
      throw new RequestFormatError(`${rowLabel}: description must not be empty.`);
    }
    if (description !== description.trim()) {
      throw new RequestFormatError(`${rowLabel}: description must not start or end with spaces.`);
    }
    return { line: lineNumber, quantity, description };
  });

  return { town, lines };
}
