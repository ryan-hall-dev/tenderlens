// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatRequest,
  parseRequest,
  RequestFormatError,
  REQUEST_FORMAT_HEADER,
  MAXIMUM_REQUEST_LINE_COUNT,
} from "../../shared/request-format.js";

const sampleRequest = {
  town: "Umzimvelo",
  lines: [
    { line: 1, quantity: 120, description: "Bucket, plastic, 10 L, with handle" },
    { line: 6, quantity: 400, description: "Refuse bags, black, 750×950 mm, roll of 20" },
    { line: 5, quantity: 60, description: "Hand sanitiser, 70% alcohol, 5 L" },
  ],
};

const sampleRequestText = [
  "TENDERLENS-QUOTE/1",
  "town: Umzimvelo",
  "1|120|Bucket, plastic, 10 L, with handle",
  "6|400|Refuse bags, black, 750×950 mm, roll of 20",
  "5|60|Hand sanitiser, 70% alcohol, 5 L",
].join("\n");

/**
 * @param {() => unknown} action
 * @param {RegExp} expectedMessagePattern
 */
function assertRequestFormatError(action, expectedMessagePattern) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof RequestFormatError, `expected RequestFormatError, got ${error}`);
    assert.match(error.message, expectedMessagePattern);
    return true;
  });
}

/** @param {number} lineCount */
function requestWithLineCount(lineCount) {
  return {
    town: "Umzimvelo",
    lines: Array.from({ length: lineCount }, (_, lineIndex) => ({
      line: lineIndex + 1,
      quantity: 1,
      description: `Item ${lineIndex + 1}`,
    })),
  };
}

test("formatRequest writes the exact canonical text: LF, no trailing newline, lines in given order", () => {
  assert.equal(formatRequest(sampleRequest), sampleRequestText);
  assert.equal(REQUEST_FORMAT_HEADER, "TENDERLENS-QUOTE/1");
});

test("formatRequest is deterministic and trims town and descriptions", () => {
  const untrimmedRequest = {
    town: "  Umzimvelo ",
    lines: sampleRequest.lines.map((requestLine) => ({ ...requestLine, description: ` ${requestLine.description}  ` })),
  };
  assert.equal(formatRequest(untrimmedRequest), sampleRequestText);
  assert.equal(formatRequest(sampleRequest), formatRequest(structuredClone(sampleRequest)));
});

test("formatRequest output carries only line, quantity, description and town", () => {
  const requestWithExtraFields = {
    ...sampleRequest,
    bidderName: "Goldline Projects",
    tenderNumber: "UMZ/SCM/2026/041",
    lines: sampleRequest.lines.map((requestLine) => ({ ...requestLine, unitPriceInclVatCents: 41200 })),
  };
  const requestText = formatRequest(requestWithExtraFields);
  assert.equal(requestText, sampleRequestText);
  assert.doesNotMatch(requestText, /Goldline|UMZ\/SCM|41200|412/);
});

test("parseRequest reverses formatRequest (round trip both ways)", () => {
  assert.deepEqual(parseRequest(sampleRequestText), sampleRequest);
  assert.equal(formatRequest(parseRequest(sampleRequestText)), sampleRequestText);
  const fullRequest = requestWithLineCount(MAXIMUM_REQUEST_LINE_COUNT);
  assert.deepEqual(parseRequest(formatRequest(fullRequest)), fullRequest);
});

test("formatRequest rejects a missing or blank town, and line breaks in the town", () => {
  assertRequestFormatError(() => formatRequest({ ...sampleRequest, town: "  " }), /town is missing/);
  assertRequestFormatError(
    () => formatRequest(/** @type {any} */ ({ lines: sampleRequest.lines })),
    /town must be text/,
  );
  assertRequestFormatError(() => formatRequest({ ...sampleRequest, town: "Umzim\nvelo" }), /line breaks/);
});

test("formatRequest rejects | and line breaks in a description instead of escaping them", () => {
  /** @param {string} description */
  const requestWithDescription = (description) => ({
    town: "Umzimvelo",
    lines: [{ line: 1, quantity: 1, description }],
  });
  assertRequestFormatError(() => formatRequest(requestWithDescription("Bucket | 10 L")), /must not contain "\|"/);
  assertRequestFormatError(() => formatRequest(requestWithDescription("Bucket\n10 L")), /line breaks/);
  assertRequestFormatError(() => formatRequest(requestWithDescription("Bucket\r10 L")), /line breaks/);
  assertRequestFormatError(() => formatRequest(requestWithDescription("   ")), /must not be empty/);
});

test("formatRequest rejects non-positive and non-integer quantities and line numbers", () => {
  for (const badQuantity of [0, -5, 1.5, Number.NaN, Infinity, "10", 2 ** 53]) {
    assertRequestFormatError(
      () =>
        formatRequest({
          town: "Umzimvelo",
          lines: [{ line: 1, quantity: /** @type {any} */ (badQuantity), description: "Bucket" }],
        }),
      /quantity must be a positive whole number/,
    );
  }
  for (const badLineNumber of [0, -1, 2.5, "1"]) {
    assertRequestFormatError(
      () =>
        formatRequest({
          town: "Umzimvelo",
          lines: [{ line: /** @type {any} */ (badLineNumber), quantity: 1, description: "Bucket" }],
        }),
      /line number must be a positive whole number/,
    );
  }
});

test("formatRequest rejects duplicate line numbers, no lines, and more than 200 lines", () => {
  assertRequestFormatError(
    () =>
      formatRequest({
        town: "Umzimvelo",
        lines: [
          { line: 3, quantity: 1, description: "Bucket" },
          { line: 3, quantity: 2, description: "Mop" },
        ],
      }),
    /line number 3 appears more than once/,
  );
  assertRequestFormatError(() => formatRequest({ town: "Umzimvelo", lines: [] }), /no tender lines/);
  assertRequestFormatError(
    () => formatRequest(requestWithLineCount(MAXIMUM_REQUEST_LINE_COUNT + 1)),
    /201 tender lines; the maximum is 200/,
  );
  assertRequestFormatError(() => formatRequest(/** @type {any} */ (null)), /must be an object/);
  assertRequestFormatError(
    () => formatRequest(/** @type {any} */ ({ town: "Umzimvelo", lines: "1|1|x" })),
    /lines must be a list/,
  );
});

test("parseRequest rejects a bad or missing header", () => {
  assertRequestFormatError(() => parseRequest(sampleRequestText.replace("QUOTE/1", "QUOTE/2")), /must start with/);
  assertRequestFormatError(() => parseRequest(""), /must start with/);
  assertRequestFormatError(() => parseRequest(` ${sampleRequestText}`), /must start with/);
  assertRequestFormatError(() => parseRequest(/** @type {any} */ (42)), /must be text/);
});

test("parseRequest rejects a missing, blank or padded town", () => {
  assertRequestFormatError(() => parseRequest("TENDERLENS-QUOTE/1"), /Row 2 must be the delivery town/);
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\nTown: Umzimvelo\n1|1|Bucket"),
    /Row 2 must be the delivery town/,
  );
  assertRequestFormatError(() => parseRequest("TENDERLENS-QUOTE/1\ntown: \n1|1|Bucket"), /town is missing/);
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo \n1|1|Bucket"),
    /must not start or end with spaces/,
  );
});

test("parseRequest rejects CRLF, a trailing newline, blank rows and malformed lines", () => {
  assertRequestFormatError(() => parseRequest(sampleRequestText.replaceAll("\n", "\r\n")), /LF line endings/);
  assertRequestFormatError(() => parseRequest(`${sampleRequestText}\n`), /must not end with a newline/);
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n\n1|1|Bucket"),
    /Row 3 must be "<line>\|<quantity>\|<description>"/,
  );
  assertRequestFormatError(() => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|1"), /exactly two "\|"/);
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|1|Bucket | 10 L"),
    /exactly two "\|"/,
  );
  assertRequestFormatError(() => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|1|"), /must not be empty/);
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|1| Bucket"),
    /must not start or end with spaces/,
  );
  assertRequestFormatError(() => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo"), /no tender lines/);
});

test("parseRequest rejects non-positive, non-integer or non-canonical numbers", () => {
  for (const badQuantityText of ["0", "-3", "1.5", "01", " 5", "1e3", "", "ten", "9007199254740993"]) {
    assertRequestFormatError(
      () => parseRequest(`TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|${badQuantityText}|Bucket`),
      /Row 3: quantity (must be a positive whole number|is too large)/,
    );
  }
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n0|1|Bucket"),
    /Row 3: line number must be a positive whole number/,
  );
});

test("parseRequest rejects duplicate line numbers and more than 200 lines", () => {
  assertRequestFormatError(
    () => parseRequest("TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|1|Bucket\n2|1|Mop\n1|5|Gloves"),
    /line number 1 appears more than once/,
  );
  const tooManyRows = Array.from({ length: MAXIMUM_REQUEST_LINE_COUNT + 1 }, (_, rowIndex) => `${rowIndex + 1}|1|Item`);
  assertRequestFormatError(
    () => parseRequest(["TENDERLENS-QUOTE/1", "town: Umzimvelo", ...tooManyRows].join("\n")),
    /201 tender lines; the maximum is 200/,
  );
});
