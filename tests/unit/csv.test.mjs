// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MAXIMUM_DESCRIPTION_LENGTH, parsePricingSchedule } from "../../sites/tenderlens/js/csv.js";

const REPOSITORY_ROOT = new URL("../../", import.meta.url);
const HEADER_ROW = "line,description,quantity,unit,unit_price_incl_vat";
const TENDER_ROWS = [
  "tender_number,ABC/SCM/2026/012,,,",
  "delivery_town,Exampleton,,,",
  "bidder_name,Example Bidder,,,",
  ",,,,",
];

/** @param {string} relativePath */
async function readRepositoryBytes(relativePath) {
  return new Uint8Array(await readFile(new URL(relativePath, REPOSITORY_ROOT)));
}

/** @param {string} relativePath */
async function readRepositoryJson(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, REPOSITORY_ROOT), "utf8"));
}

/**
 * Builds a small schedule (tender rows 1-4, header row 5, item rows from row 6).
 * @param {string[]} itemRows
 * @param {{ tenderRows?: string[], lineEnding?: string }} [options]
 */
function buildSchedule(itemRows, { tenderRows = TENDER_ROWS, lineEnding = "\r\n" } = {}) {
  return [...tenderRows, HEADER_ROW, ...itemRows].join(lineEnding) + lineEnding;
}

/** @param {string | Uint8Array | ArrayBuffer} textOrBytes */
function parseSuccessfully(textOrBytes) {
  const result = parsePricingSchedule(textOrBytes, { fileName: "schedule.csv" });
  if (!result.ok) assert.fail(`expected success, got ${JSON.stringify(result.errors, null, 2)}`);
  return result;
}

/** @param {string | Uint8Array} textOrBytes @param {string} [fileName] */
function parseErrors(textOrBytes, fileName = "schedule.csv") {
  const result = parsePricingSchedule(textOrBytes, { fileName });
  if (result.ok) assert.fail("expected errors, got success");
  return result.errors;
}

/** @param {string} priceText */
function parseSinglePrice(priceText) {
  return parseSuccessfully(buildSchedule([`1,Bucket,10,each,${priceText}`])).lines[0].unitPriceInclVatCents;
}

/** @param {string} priceText */
function singlePriceErrors(priceText) {
  return parseErrors(buildSchedule([`1,Bucket,10,each,${priceText}`]));
}

for (const [bidFileName, expectedFileName] of [
  ["bid_A_thandeka.csv", "bid-a.json"],
  ["bid_B_goldline.csv", "bid-b.json"],
]) {
  test(`${bidFileName} parses to the golden tender, lines and bid total`, async () => {
    const expected = await readRepositoryJson(`data/expected/${expectedFileName}`);
    const result = parseSuccessfully(await readRepositoryBytes(`data/bids/${bidFileName}`));

    assert.deepEqual(result.tender, expected.tender);
    assert.deepEqual(result.missingTenderFields, []);
    assert.deepEqual(
      result.lines,
      expected.lines.map((/** @type {any} */ expectedLine) => ({
        line: expectedLine.line,
        description: expectedLine.description,
        quantity: expectedLine.qty,
        unit: expectedLine.unit,
        unitPriceInclVatCents: expectedLine.bidUnitCents,
      })),
    );
    const bidTotalCents = result.lines.reduce((sum, line) => sum + line.quantity * line.unitPriceInclVatCents, 0);
    assert.equal(bidTotalCents, expected.totals.bidTotalCents);
  });
}

test("the blank template gives only the specific 'prices blank' error: not one per line, and a blank bidder name is no error", async () => {
  const errors = parseErrors(await readRepositoryBytes("data/template/pricing_schedule_template.csv"));
  assert.deepEqual(errors.map((error) => [error.code, error.rowNumber]), [["prices_blank", null]]);
  assert.match(errors[0].message, /looks like the empty template/);
});

test("text input, LF-only and CR-only line endings give the same result as CRLF bytes", () => {
  const itemRows = ["1,Bucket,10,each,41.20", "2,Mop,5,each,89.50"];
  const fromCrlfBytes = parseSuccessfully(new TextEncoder().encode("\uFEFF" + buildSchedule(itemRows)));
  for (const lineEnding of ["\n", "\r"]) {
    assert.deepEqual(parseSuccessfully(buildSchedule(itemRows, { lineEnding })), fromCrlfBytes);
  }
  assert.deepEqual(parseSuccessfully("\uFEFF" + buildSchedule(itemRows)), fromCrlfBytes);
  assert.deepEqual(fromCrlfBytes.lines[1], {
    line: 2,
    description: "Mop",
    quantity: 5,
    unit: "each",
    unitPriceInclVatCents: 8950,
  });
});

test("accepts an ArrayBuffer and text without a trailing line break or with trailing blank rows", () => {
  const schedule = [...TENDER_ROWS, HEADER_ROW, "1,Bucket,10,each,41.20"].join("\r\n");
  assert.equal(parseSuccessfully(schedule).lines.length, 1);
  assert.equal(parseSuccessfully(schedule + "\r\n\r\n,,,,\r\n\r\n").lines.length, 1);
  assert.equal(parseSuccessfully(new TextEncoder().encode(schedule).buffer).lines.length, 1);
});

test("RFC 4180 quoting: commas, doubled quotes and line breaks inside quoted fields", () => {
  const result = parseSuccessfully(
    buildSchedule([
      '1,"Pipe, PVC, 12"" long",10,each,41.20',
      '2,"Gloves,\r\nnitrile,\nsize M",20,box,"1,234.50"',
      "3,Mop,5,each,10.00",
    ]),
  );
  assert.equal(result.lines[0].description, 'Pipe, PVC, 12" long');
  assert.equal(result.lines[1].description, "Gloves, nitrile, size M");
  assert.equal(result.lines[1].unitPriceInclVatCents, 123450);

  // A quoted line break still counts as one row: line 3 is on row 8.
  const errors = parseErrors(
    buildSchedule(['1,"Gloves,\r\nnitrile",20,box,10.00', "2,Mop,5,each,abc"]),
  );
  assert.equal(errors[0].rowNumber, 7);
});

test("tender details: optional fields, flexible key spelling, quoted values with commas", () => {
  const result = parseSuccessfully(
    buildSchedule(["1,Bucket,10,each,41.20"], {
      tenderRows: [
        "Tender Number,ABC/1",
        'Tender description,"Cleaning, hygiene"',
        "delivery-town,  Exampleton  ",
        "BIDDER_NAME,Example Bidder,,,",
      ],
    }),
  );
  assert.deepEqual(result.tender, {
    tenderNumber: "ABC/1",
    tenderDescription: "Cleaning, hygiene",
    deliveryTown: "Exampleton",
    bidderName: "Example Bidder",
  });
});

test("tender details are optional: absent or blank required ones are listed in missingTenderFields and come back as \"\"", () => {
  const tableOnly = parseSuccessfully([HEADER_ROW, "1,Bucket,10,each,41.20"].join("\r\n"));
  assert.deepEqual(tableOnly.missingTenderFields, ["tender_number", "delivery_town", "bidder_name"]);
  assert.deepEqual(tableOnly.tender, { tenderNumber: "", deliveryTown: "", bidderName: "" });
  assert.equal(tableOnly.lines.length, 1);

  const partial = parseSuccessfully(
    buildSchedule(["1,Bucket,10,each,41.20"], {
      tenderRows: ["municipality,Umzimvelo Local Municipality", "delivery_town,Exampleton", "bidder_name,  ,,,", "tender_number,,,,"],
    }),
  );
  assert.deepEqual(partial.missingTenderFields, ["tender_number", "bidder_name"]);
  assert.deepEqual(partial.tender, {
    tenderNumber: "",
    municipality: "Umzimvelo Local Municipality",
    deliveryTown: "Exampleton",
    bidderName: "",
  });

  assert.deepEqual(parseSuccessfully(buildSchedule(["1,Bucket,10,each,41.20"])).missingTenderFields, []);
});

test("columns may be reordered and extra columns are ignored", () => {
  const schedule = [
    ...TENDER_ROWS,
    "Unit Price Incl VAT,Line,Description,Unit,Quantity,Line total",
    "41.20,1,Bucket,each,10,412.00",
  ].join("\r\n");
  assert.deepEqual(parseSuccessfully(schedule).lines, [
    { line: 1, description: "Bucket", quantity: 10, unit: "each", unitPriceInclVatCents: 4120 },
  ]);
});

test("rand amounts in Excel's accepted spellings convert to exact cents", () => {
  const expectedCentsByText = {
    "1234.50": 123450,
    "1234.5": 123450,
    "1234": 123400,
    "0.01": 1,
    "0.29": 29,
    "1.10": 110,
    "R1234.50": 123450,
    "r 41.20": 4120,
    "1 234.50": 123450,
    "R 1\u00A0234.50": 123450,
    "1\u202F234.50": 123450,
    '"1,234.50"': 123450,
    '"1,234"': 123400,
    "999999.99": 99999999,
  };
  for (const [priceText, expectedCents] of Object.entries(expectedCentsByText)) {
    assert.equal(parseSinglePrice(priceText), expectedCents, priceText);
  }
});

test("rejects bad rand amounts with a clear, row-numbered message", () => {
  const expectedMessageByText = {
    '"1234,50"': /comma as the decimal point/,
    '"1,5"': /comma as the decimal point/,
    abc: /isn't a number/,
    "12.345": /more than 2 decimal places/,
    "-5.00": /can't be negative/,
    "R-5.00": /can't be negative/,
    "(5.00)": /can't be negative/,
    "0.00": /is zero/,
    "1000000.00": /more than R999 999.99/,
    '"R 1,234,567.89"': /more than R999 999.99/,
    "12 34.50": /isn't a number/,
    ".50": /isn't a number/,
    "1.2.3": /isn't a number/,
  };
  for (const [priceText, expectedMessage] of Object.entries(expectedMessageByText)) {
    const errors = singlePriceErrors(priceText);
    assert.equal(errors.length, 1, priceText);
    assert.equal(errors[0].code, "bad_price", priceText);
    assert.equal(errors[0].rowNumber, 6, priceText);
    assert.match(errors[0].message, /^Row 6: the unit price for line 1 /, priceText);
    assert.match(errors[0].message, expectedMessage, priceText);
  }
});

test("quantities: whole numbers with optional separators; zero, negative and fractions rejected", () => {
  /** @param {string} quantityText */
  const scheduleWithQuantity = (quantityText) => buildSchedule([`1,Bucket,${quantityText},each,10.00`]);
  for (const [quantityText, expectedQuantity] of [
    ["120", 120],
    ['"1,200"', 1200],
    ["1 200", 1200],
    ["120.00", 120],
    ["100000", 100000],
  ]) {
    assert.equal(parseSuccessfully(scheduleWithQuantity(String(quantityText))).lines[0].quantity, expectedQuantity);
  }
  for (const [quantityText, expectedMessage] of [
    ["0", /must be at least 1/],
    ["-5", /must be at least 1/],
    ["12.5", /isn't a whole number/],
    ["ten", /isn't a whole number/],
    ["100001", /more than 100 000/],
  ]) {
    const errors = parseErrors(scheduleWithQuantity(String(quantityText)));
    assert.equal(errors.length, 1, String(quantityText));
    assert.equal(errors[0].code, "bad_quantity");
    assert.match(errors[0].message, /^Row 6: the quantity for line 1 /);
    assert.match(errors[0].message, /** @type {RegExp} */ (expectedMessage));
  }
});

test("blank values, bad and duplicate line numbers are reported per row, all at once", () => {
  const errors = parseErrors(
    buildSchedule([
      "1,Bucket,10,each,41.20",
      ",Mop,5,each,10.00",
      "x,Mop,5,each,10.00",
      "1,Broom,5,each,10.00",
      "4,,,,",
      "5,Gloves,5,box,",
      "6,Pipe | fitting,5,each,10.00",
    ]),
  );
  assert.deepEqual(
    errors.map((error) => [error.code, error.rowNumber]),
    [
      ["missing_value", 7],
      ["bad_line_number", 8],
      ["duplicate_line_number", 9],
      ["missing_value", 10],
      ["missing_value", 10],
      ["missing_value", 10],
      ["missing_value", 10],
      ["missing_value", 11],
      ["bad_description", 12],
    ],
  );
  assert.equal(errors[2].message, "Row 9: line 1 appears twice (first on row 6). Each line number must be unique.");
  assert.equal(errors[7].message, "Row 11: the unit price for line 5 is blank.");
});

test("descriptions: up to 200 characters accepted, a longer one gets a plain row error without the text", () => {
  assert.equal(MAXIMUM_DESCRIPTION_LENGTH, 200);
  const longestAccepted = "B".repeat(MAXIMUM_DESCRIPTION_LENGTH);
  assert.equal(parseSuccessfully(buildSchedule([`1,${longestAccepted},10,each,41.20`])).lines[0].description, longestAccepted);
  // Whitespace is collapsed before counting.
  assert.equal(parseSuccessfully(buildSchedule([`1,"${"B".repeat(198)}    C",10,each,41.20`])).lines[0].description.length, 200);
  const errors = parseErrors(buildSchedule([`1,${"B".repeat(MAXIMUM_DESCRIPTION_LENGTH + 1)},10,each,41.20`]));
  assert.deepEqual(errors, [{ code: "bad_description", rowNumber: 6, message: "Row 6: the description for line 1 is 201 characters long. Shorten it to 200 characters or fewer." }]);
});

test("file-level problems: empty file, not really a workbook, old Excel, missing header, no lines, too many lines", () => {
  for (const emptyInput of ["", "\uFEFF", "\r\n\r\n", new Uint8Array()]) {
    assert.deepEqual(
      parseErrors(emptyInput).map((error) => error.code),
      ["empty_file"],
    );
  }
  // Named .xlsx but not a zip, or a zip signature with nothing after it (xlsx.test.mjs covers real workbooks).
  assert.deepEqual(parseErrors("a,b", "bid.xlsx").map((error) => error.code), ["unreadable_workbook"]);
  assert.deepEqual(parseErrors(new TextEncoder().encode("a,b"), "bid.XLSX").map((error) => error.code), ["unreadable_workbook"]);
  assert.deepEqual(parseErrors(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), "bid.csv").map((error) => error.code), ["unreadable_workbook"]);
  assert.deepEqual(parseErrors("a,b", "bid.xls").map((error) => error.code), ["unsupported_workbook_format"]);
  assert.deepEqual(parseErrors(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "bid.csv").map((error) => error.code), ["unsupported_workbook_format"]);

  const missingHeaderErrors = parseErrors(TENDER_ROWS.join("\r\n") + "\r\n1,Bucket,10,each,41.20\r\n");
  assert.deepEqual(missingHeaderErrors.map((error) => error.code), ["missing_header_row"]);

  const noLineErrors = parseErrors(buildSchedule([",,,,", ""]));
  assert.deepEqual(noLineErrors, [
    { code: "no_lines", rowNumber: null, message: "There are no item lines under the header row (row 5)." },
  ]);

  const tooManyRows = Array.from({ length: 201 }, (_, index) => `${index + 1},Bucket,10,each,41.20`);
  assert.deepEqual(parseErrors(buildSchedule(tooManyRows)).map((error) => error.code), ["too_many_lines"]);
  assert.equal(parseSuccessfully(buildSchedule(tooManyRows.slice(0, 200))).lines.length, 200);
});

test("header problems: missing and duplicate columns", () => {
  const missingColumnErrors = parseErrors(
    [...TENDER_ROWS, "line,description,quantity,unit", "1,Bucket,10,each"].join("\r\n"),
  );
  assert.deepEqual(missingColumnErrors, [
    {
      code: "missing_column",
      rowNumber: 5,
      message:
        "Row 5: the header row is missing the column unit_price_incl_vat. The columns are line, description, quantity, unit, unit_price_incl_vat.",
    },
  ]);
  const duplicateColumnErrors = parseErrors(
    [...TENDER_ROWS, HEADER_ROW + ",unit", "1,Bucket,10,each,41.20,each"].join("\r\n"),
  );
  assert.deepEqual(duplicateColumnErrors.map((error) => error.code), ["duplicate_column"]);
});

test("tender detail problems: unknown, duplicate and split values are errors; missing and blank ones are not", () => {
  const errors = parseErrors(
    buildSchedule(["1,Bucket,10,each,41.20"], {
      tenderRows: [
        "tender_number,,,,",
        "Goldline Projects,,,,",
        "municipality,One,,,",
        "municipality,Two,,,",
        "tender_description,Cleaning, hygiene,,",
        "delivery_town,Exampleton",
      ],
    }),
  );
  assert.deepEqual(
    errors.map((error) => [error.code, error.rowNumber]),
    [
      ["unknown_tender_field", 2],
      ["duplicate_tender_field", 4],
      ["extra_tender_value", 5],
    ],
  );
  // Privacy: messages never repeat what was in an unknown row (it could be the bidder name).
  assert.ok(errors.every((error) => !error.message.includes("Goldline")));
});

test("privacy: no error message repeats a cell value, even when tender rows land under the header", () => {
  const tenderValues = ["ABC/SCM/2026/012", "Exampleton", "Example Bidder"];
  const tenderRowsBelowHeader = TENDER_ROWS.slice(0, 3);
  const headerOrders = [
    HEADER_ROW,
    // Reordered columns: the tender value cell becomes the line, quantity or price cell.
    "description,line,quantity,unit,unit_price_incl_vat",
    "unit,quantity,line,description,unit_price_incl_vat",
    "unit,unit_price_incl_vat,line,quantity,description",
  ];
  for (const headerRow of headerOrders) {
    const text = [headerRow, ...tenderRowsBelowHeader, "1,Bucket,10,each,41.20"].join("\r\n");
    const errors = parseErrors(text);
    assert.ok(errors.length > 0, headerRow);
    for (const error of errors) {
      for (const tenderValue of tenderValues) {
        assert.ok(!error.message.includes(tenderValue), `${headerRow}: "${error.message}" repeats ${tenderValue}`);
      }
    }
  }
  const badCellErrors = parseErrors(buildSchedule(["Example Bidder,Bucket,Example Bidder,each,Example Bidder"]));
  assert.deepEqual(badCellErrors.map((error) => error.code), ["bad_line_number", "bad_quantity", "bad_price"]);
  assert.ok(badCellErrors.every((error) => !error.message.includes("Example Bidder")));
});

test("an unclosed quote is reported at the row where it starts", () => {
  const errors = parseErrors(buildSchedule(['1,"Bucket,10,each,41.20', "2,Mop,5,each,10.00"]));
  assert.deepEqual(errors.map((error) => [error.code, error.rowNumber]), [["unclosed_quote", 6]]);
});

test("semicolon-delimited exports are supported, including decimal commas", () => {
  const schedule = [
    "tender_number;ABC/1;;;",
    "delivery_town;Exampleton;;;",
    "bidder_name;Example Bidder;;;",
    ";;;;",
    "line;description;quantity;unit;unit_price_incl_vat",
    '1;"Bucket; plastic, 10 L";120;each;412,00',
    "2;Mop;80;each;R 1 234,5",
    "3;Gloves;200;box;168.00",
  ].join("\r\n");
  assert.deepEqual(
    parseSuccessfully(schedule).lines.map((line) => [line.description, line.unitPriceInclVatCents]),
    [
      ["Bucket; plastic, 10 L", 41200],
      ["Mop", 123450],
      ["Gloves", 16800],
    ],
  );
});

test("Windows-1252 bytes (Excel's plain CSV) are decoded instead of failing", () => {
  const schedule = buildSchedule(["1,Refuse bags 750\u00D7950 mm,10,roll,42.80"]);
  const windows1252Bytes = new Uint8Array([...schedule].map((character) => character.charCodeAt(0)));
  assert.equal(parseSuccessfully(windows1252Bytes).lines[0].description, "Refuse bags 750\u00D7950 mm");
});
