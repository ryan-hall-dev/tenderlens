// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  MAXIMUM_DECOMPRESSED_PART_BYTES,
  MAXIMUM_WORKBOOK_FILE_BYTES,
  MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT,
  readFirstSheetAsRows,
} from "../../sites/tenderlens/js/xlsx.js";
import { parsePricingSchedule } from "../../sites/tenderlens/js/csv.js";
import {
  TEMPLATE_ROWS,
  buildBidBWorkbookBytes,
  buildTemplateWorkbookBytes,
  buildWorkbookBytes,
  buildWorkbookParts,
  zipWorkbookParts,
} from "../../scripts/make-pricing-template-xlsx.mjs";

const REPOSITORY_ROOT = new URL("../../", import.meta.url);
const SPREADSHEET_NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const SHEET_PART_NAME = "xl/worksheets/sheet1.xml";
const SCHEDULE_HEADER_ROW = ["line", "description", "quantity", "unit", "unit_price_incl_vat"];
const TENDER_ROWS = [
  ["tender_number", "ABC/SCM/2026/012"],
  ["delivery_town", "Exampleton"],
  ["bidder_name", "Example Bidder"],
];

/** @param {string} relativePath */
async function readRepositoryBytes(relativePath) {
  return new Uint8Array(await readFile(new URL(relativePath, REPOSITORY_ROOT)));
}

/**
 * @param {(string | number)[][]} rows
 * @param {{ stringStorage?: "inline" | "shared" }} [options]
 */
function workbookParts(rows, { stringStorage = "inline" } = {}) {
  return buildWorkbookParts({ sheetName: "Sheet1", rows, stringStorage, textColumnIndexes: [], boldRowIndexes: [], columnWidths: [] });
}

/** @param {(string | number)[][]} rows */
function workbookBytes(rows) {
  return zipWorkbookParts(workbookParts(rows));
}

/**
 * A workbook whose first sheet is the given sheetData content.
 * @param {string} sheetDataXml
 * @param {Record<string, string>} [overrideParts]
 */
function workbookWithSheetData(sheetDataXml, overrideParts = {}) {
  return zipWorkbookParts({
    ...workbookParts([["x"]]),
    [SHEET_PART_NAME]: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${SPREADSHEET_NAMESPACE}"><sheetData>${sheetDataXml}</sheetData></worksheet>`,
    ...overrideParts,
  });
}

/** @param {Uint8Array} bytes */
function readRows(bytes) {
  const result = readFirstSheetAsRows(bytes);
  if (!result.ok) assert.fail(`expected rows, got ${JSON.stringify(result.errors)}`);
  return result.rows;
}

/** @param {Uint8Array} bytes */
function readErrors(bytes) {
  const result = readFirstSheetAsRows(bytes);
  if (result.ok) assert.fail("expected errors, got rows");
  return result.errors;
}

/**
 * Overwrites one entry's declared uncompressed size in both its central directory record and
 * its local header, as a hostile zip would.
 * @param {Uint8Array} zipBytes
 * @param {string} partName
 * @param {number} declaredSize
 */
function setDeclaredUncompressedSize(zipBytes, partName, declaredSize) {
  const patched = zipBytes.slice();
  const view = new DataView(patched.buffer);
  const nameBytes = new TextEncoder().encode(partName);
  const nameMatchesAt = (/** @type {number} */ offset) => nameBytes.every((byte, index) => patched[offset + index] === byte);
  let patchedRecordCount = 0;
  for (let offset = 0; offset + 46 < patched.length; offset += 1) {
    const signature = view.getUint32(offset, true);
    if (signature === 0x04034b50 && view.getUint16(offset + 26, true) === nameBytes.length && nameMatchesAt(offset + 30)) {
      view.setUint32(offset + 22, declaredSize, true);
      patchedRecordCount += 1;
    } else if (signature === 0x02014b50 && view.getUint16(offset + 28, true) === nameBytes.length && nameMatchesAt(offset + 46)) {
      view.setUint32(offset + 24, declaredSize, true);
      patchedRecordCount += 1;
    }
  }
  assert.equal(patchedRecordCount, 2, `expected a local and a central record for ${partName}`);
  return patched;
}

// ---------------------------------------------------------------------------
// Template, parity and missing details
// ---------------------------------------------------------------------------

test("the committed Excel template and Bid B fixture are what the generator writes now", async () => {
  assert.deepEqual(await readRepositoryBytes("data/template/pricing_schedule_template.xlsx"), buildTemplateWorkbookBytes());
  assert.deepEqual(await readRepositoryBytes("tests/unit/fixtures/xlsx/bid_B_goldline.xlsx"), await buildBidBWorkbookBytes());
});

test("template round-trip: the Excel template reads back as the rows written, like the CSV template", async () => {
  const templateBytes = await readRepositoryBytes("data/template/pricing_schedule_template.xlsx");
  const expectedRows = TEMPLATE_ROWS.map((row) => {
    const cells = row.map(String);
    while (cells.length > 0 && cells.at(-1) === "") cells.pop();
    return cells;
  });
  assert.deepEqual(readRows(templateBytes), expectedRows);

  // Same tender details as the CSV template; prices blank, so it gets the same "empty template" error.
  const csvResult = parsePricingSchedule(await readRepositoryBytes("data/template/pricing_schedule_template.csv"), { fileName: "t.csv" });
  const xlsxResult = parsePricingSchedule(templateBytes, { fileName: "pricing_schedule_template.xlsx" });
  assert.equal(xlsxResult.ok, false);
  assert.equal(csvResult.ok, false);
  if (xlsxResult.ok || csvResult.ok) return;
  assert.deepEqual(xlsxResult.errors.map((error) => error.code), ["prices_blank"]);
  assert.deepEqual(csvResult.errors.map((error) => error.code), ["prices_blank"]);

  // Filled in by a bidder (prices typed into the Text-formatted column), it parses.
  const filledRows = TEMPLATE_ROWS.map((row) => {
    if (row[0] === "bidder_name") return ["bidder_name", "Example Bidder"];
    if (typeof row[0] === "number") return [...row.slice(0, 4), row[0] === 1 ? "R 412,50" : "89.50"];
    return row;
  });
  const filledResult = parsePricingSchedule(workbookBytes(filledRows), { fileName: "filled.xlsx" });
  if (!filledResult.ok) assert.fail(JSON.stringify(filledResult.errors));
  assert.deepEqual(filledResult.missingTenderFields, []);
  assert.deepEqual(filledResult.lines.map((line) => [line.line, line.quantity, line.unitPriceInclVatCents]), [
    [1, 120, 41250],
    [2, 80, 8950],
  ]);
});

test("Bid B as Excel (shared strings, numeric cells) parses exactly like the Bid B CSV", async () => {
  const csvResult = parsePricingSchedule(await readRepositoryBytes("data/bids/bid_B_goldline.csv"), { fileName: "bid_B_goldline.csv" });
  const xlsxResult = parsePricingSchedule(await readRepositoryBytes("tests/unit/fixtures/xlsx/bid_B_goldline.xlsx"), { fileName: "bid_B_goldline.xlsx" });
  assert.equal(csvResult.ok, true);
  assert.deepEqual(xlsxResult, csvResult);
});

test("a table-only workbook parses and lists the missing tender details", () => {
  const result = parsePricingSchedule(workbookBytes([SCHEDULE_HEADER_ROW, [1, "Bucket", 10, "each", 41.2]]), { fileName: "table.xlsx" });
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  assert.deepEqual(result.missingTenderFields, ["tender_number", "delivery_town", "bidder_name"]);
  assert.deepEqual(result.tender, { tenderNumber: "", deliveryTown: "", bidderName: "" });
  assert.deepEqual(result.lines, [{ line: 1, description: "Bucket", quantity: 10, unit: "each", unitPriceInclVatCents: 4120 }]);
});

test("error row numbers are the worksheet's own row numbers, blank rows included", () => {
  const result = parsePricingSchedule(workbookBytes([...TENDER_ROWS, [], [], SCHEDULE_HEADER_ROW, [1, "Bucket", "ten", "each", 41.2]]), { fileName: "rows.xlsx" });
  if (result.ok) assert.fail("expected errors");
  assert.deepEqual(result.errors.map((error) => [error.code, error.rowNumber]), [["bad_quantity", 7]]);
});

// ---------------------------------------------------------------------------
// Cell reading
// ---------------------------------------------------------------------------

test("cells: shared strings with rich-text runs (phonetic runs left out), inline strings, entities, Excel escapes", () => {
  const sharedStringsXml =
    `<sst xmlns="${SPREADSHEET_NAMESPACE}"><si><t>plain</t></si>` +
    `<si><r><rPr><b/></rPr><t>Rich </t></r><r><t xml:space="preserve">text &amp; more</t></r><rPh sb="0" eb="1"><t>PHONETIC</t></rPh></si>` +
    `<si/><si><t>line_x000D_\nbreak</t></si></sst>`;
  const relsXml =
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`;
  const rows = readRows(
    workbookWithSheetData(
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><r><t>in</t></r><r><t>line</t></r></is></c>` +
        `<c r="B2" t="inlineStr"><is><t>&lt;a&gt; &quot;b&quot; &apos;c&apos; &#169; &#xA9; &unknown; &amp</t></is></c></row>`,
      { "xl/sharedStrings.xml": sharedStringsXml, "xl/_rels/workbook.xml.rels": relsXml },
    ),
  );
  assert.deepEqual(rows, [
    ["plain", "Rich text & more", "", "line\r\nbreak"],
    ["inline", `<a> "b" 'c' © © &unknown; &amp`],
  ]);
});

test("cells: column letters keep blanks in place, missing rows stay empty, numbers stay text", () => {
  const rows = readRows(
    workbookWithSheetData(
      `<row r="2"><c r="C2"><v>412</v></c><c r="A2"><v>1</v></c><c r="E2" s="3"/><c r="J2"><v>1.5E-3</v></c></row>` +
        `<row r="4" spans="1:2"><c r="B4" t="b"><v>1</v></c></row>`,
    ),
  );
  assert.deepEqual(rows, [[], ["1", "", "412", "", "", "", "", "", "", "0.0015"], [], ["", "1"]]);
});

test("cells: rows and cells without r attributes, namespace prefixes, CDATA, '>' inside attribute values", () => {
  const sheetXml =
    `<?xml version="1.0"?><!-- written by a library --><x:worksheet xmlns:x="${SPREADSHEET_NAMESPACE}" note="a > b"><x:sheetData>` +
    `<x:row><x:c t="inlineStr"><x:is><x:t>first</x:t></x:is></x:c><x:c><x:v>2</x:v></x:c></x:row>` +
    `<x:row><x:c t="str"><x:f>A1</x:f><x:v><![CDATA[a<b]]></x:v></x:c></x:row>` +
    `</x:sheetData></x:worksheet>`;
  assert.deepEqual(readRows(workbookWithSheetData("", { [SHEET_PART_NAME]: sheetXml })), [["first", "2"], ["a<b"]]);
});

test("cells: numeric cells read as Excel displays them (15 significant digits, no exponent); text cells untouched", () => {
  const rows = readRows(
    workbookWithSheetData(
      `<row r="1"><c r="A1"><v>103.49999999999999</v></c><c r="B1" t="n"><v>1E+3</v></c><c r="C1"><v>1.5E-3</v></c>` +
        `<c r="D1"><v>0.30000000000000004</v></c><c r="E1"><v>412</v></c><c r="F1"><v>89.5</v></c><c r="G1"><v>-2.0000000000000004</v></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>103.49999999999999</t></is></c><c r="B2" t="str"><f>"1E+3"</f><v>1E+3</v></c></row>`,
    ),
  );
  assert.deepEqual(rows, [
    ["103.5", "1000", "0.0015", "0.3", "412", "89.5", "-2"],
    ["103.49999999999999", "1E+3"],
  ]);
});

test("a cached VAT-formula price and an exponent quantity parse as valid values", () => {
  const sheetDataXml =
    `<row r="1"><c r="A1" t="inlineStr"><is><t>line</t></is></c><c r="B1" t="inlineStr"><is><t>description</t></is></c>` +
    `<c r="C1" t="inlineStr"><is><t>quantity</t></is></c><c r="D1" t="inlineStr"><is><t>unit</t></is></c><c r="E1" t="inlineStr"><is><t>unit_price_incl_vat</t></is></c>` +
    `<c r="F1" t="inlineStr"><is><t>price_excl_vat</t></is></c></row>` +
    `<row r="2"><c r="A2"><v>1</v></c><c r="B2" t="inlineStr"><is><t>Bucket</t></is></c><c r="C2"><v>1E+3</v></c>` +
    `<c r="D2" t="inlineStr"><is><t>each</t></is></c><c r="E2"><f>F2*1.15</f><v>103.49999999999999</v></c><c r="F2"><v>90</v></c></row>`;
  const result = parsePricingSchedule(workbookWithSheetData(sheetDataXml), { fileName: "vat.xlsx" });
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  assert.deepEqual(result.lines, [{ line: 1, description: "Bucket", quantity: 1000, unit: "each", unitPriceInclVatCents: 10350 }]);
});

test("cells: text outside <v> or <t> in malformed XML never joins a cell's value", () => {
  assert.deepEqual(readRows(workbookWithSheetData(`<row r="1"><c r="A1"><v>1</c><c r="B1">junk<v>2</v></c></row><row r="2"><c r="A2"><v>3</row><row r="3">junk<c r="A3"><v>4</v></c></row>`)), [
    ["1", "2"],
    // A2 is never closed, so it is dropped rather than guessed at.
    [],
    ["4"],
  ]);
});

test("cells: numeric references to NUL, other control characters, surrogates or beyond U+10FFFF are left undecoded", () => {
  const references = ["&#0;", "&#x1;", "&#8;", "&#x1F;", "&#xD800;", "&#57343;", "&#xFFFE;", "&#x110000;", "&#9;", "&#xA;", "&#13;", "&#x10FFFF;"];
  const cellsXml = references.map((reference, index) => `<c r="${String.fromCharCode(65 + (index % 10))}${Math.floor(index / 10) + 1}" t="inlineStr"><is><t>a${reference}b</t></is></c>`);
  const rows = readRows(workbookWithSheetData(`<row r="1">${cellsXml.slice(0, 10).join("")}</row><row r="2">${cellsXml.slice(10).join("")}</row>`));
  assert.deepEqual(rows, [
    ["a&#0;b", "a&#x1;b", "a&#8;b", "a&#x1F;b", "a&#xD800;b", "a&#57343;b", "a&#xFFFE;b", "a&#x110000;b", "a\tb", "a\nb"],
    ["a\rb", "a\u{10FFFF}b"],
  ]);
});

test("cells: a formula with a saved value reads the value; the first visible sheet is the one read", () => {
  const workbookXml =
    `<workbook xmlns="${SPREADSHEET_NAMESPACE}" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    `<sheet name="Hidden" sheetId="2" state="hidden" rel:id="rId7"/><sheet name="Shown" sheetId="1" rel:id="rId1"/></sheets></workbook>`;
  const rows = readRows(workbookWithSheetData(`<row r="1"><c r="A1"><f>2*3</f><v>6</v></c></row>`, { "xl/workbook.xml": workbookXml }));
  assert.deepEqual(rows, [["6"]]);
});

// ---------------------------------------------------------------------------
// Hostile and unsupported files
// ---------------------------------------------------------------------------

test("hostile: a zip bomb is refused, from its honest size header or, when the header lies, from its real output", () => {
  const bombSheetXml = `<worksheet xmlns="${SPREADSHEET_NAMESPACE}"><sheetData>${" ".repeat(MAXIMUM_DECOMPRESSED_PART_BYTES + 1024)}</sheetData></worksheet>`;
  const honestBomb = workbookWithSheetData("", { [SHEET_PART_NAME]: bombSheetXml });
  assert.ok(honestBomb.length < MAXIMUM_WORKBOOK_FILE_BYTES, "the bomb fixture must pass the file size limit");
  // Honest header: refused from the declared size, before decompressing.
  assert.deepEqual(readErrors(honestBomb).map((error) => error.code), ["workbook_part_too_large"]);
  // Lying header (claims 1 KB): decompression stops once the real output passes 1 KB.
  const lyingBomb = setDeclaredUncompressedSize(honestBomb, SHEET_PART_NAME, 1024);
  assert.deepEqual(readErrors(lyingBomb).map((error) => error.code), ["unreadable_workbook"]);
  assert.deepEqual(parsePricingSchedule(lyingBomb, { fileName: "bomb.xlsx" }), { ok: false, errors: readErrors(lyingBomb) });
});

test("hostile: a part whose real size differs from its header is damaged, not silently truncated", () => {
  const rowsXml = Array.from({ length: 50 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index}</v></c></row>`).join("");
  const honest = workbookWithSheetData(rowsXml);
  assert.equal(readRows(honest).length, 50);
  for (const declaredSize of [100, 1_000_000]) {
    assert.deepEqual(readErrors(setDeclaredUncompressedSize(honest, SHEET_PART_NAME, declaredSize)).map((error) => error.code), ["unreadable_workbook"]);
  }
});

test(`hostile: more than ${MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT} zip entries`, () => {
  const parts = workbookParts([["x"]]);
  const baseEntryCount = Object.keys(parts).length;
  /** @param {number} entryCount */
  const withEntryCount = (entryCount) => {
    /** @type {Record<string, string>} */
    const paddedParts = { ...parts };
    for (let index = baseEntryCount; index < entryCount; index += 1) paddedParts[`customXml/item${index}.xml`] = "<a/>";
    return zipWorkbookParts(paddedParts);
  };
  assert.deepEqual(readRows(withEntryCount(MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT)), [["x"]]);
  assert.deepEqual(readErrors(withEntryCount(MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT + 1)).map((error) => error.code), ["too_many_workbook_parts"]);
});

test("hostile: values beyond row 300 or column J are refused; empty formatted cells there are ignored", () => {
  assert.deepEqual(readRows(workbookWithSheetData(`<row r="300"><c r="J300"><v>1</v></c></row><row r="5000" s="2"><c r="A5000" s="1"/><c r="Z5000" t="inlineStr"><is><t></t></is></c></row>`)).length, 300);
  const tooFarDown = readErrors(workbookWithSheetData(`<row r="301"><c r="A301" t="inlineStr"><is><t>Example Bidder</t></is></c></row>`));
  assert.deepEqual(tooFarDown.map((error) => [error.code, error.rowNumber]), [["too_many_rows", 301]]);
  const tooFarRight = readErrors(workbookWithSheetData(`<row r="3"><c r="K3" t="inlineStr"><is><t>Example Bidder</t></is></c></row>`));
  assert.deepEqual(tooFarRight.map((error) => [error.code, error.rowNumber]), [["too_many_columns", 3]]);
  for (const error of [...tooFarDown, ...tooFarRight]) assert.ok(!error.message.includes("Example Bidder"));
});

test("hostile: a formula without a saved value is an error naming the row, never the formula or values", () => {
  const errors = readErrors(workbookWithSheetData(`<row r="8"><c r="A8" t="inlineStr"><is><t>Example Bidder</t></is></c><c r="E8"><f>Example_Bidder*2</f></c></row>`));
  assert.deepEqual(errors, [
    {
      code: "formula_without_value",
      rowNumber: 8,
      message: "Row 8: a cell has a formula but no saved result. Open the file in Excel, save it, then upload it again (or type the values instead of formulas).",
    },
  ]);
});

test("hostile: a missing sheet (no sheet listed, all hidden, or the part absent) is an error", () => {
  const relationshipsNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const workbookWithSheets = (/** @type {string} */ sheetsXml) =>
    `<workbook xmlns="${SPREADSHEET_NAMESPACE}" xmlns:r="${relationshipsNamespace}"><sheets>${sheetsXml}</sheets></workbook>`;
  const missingSheetWorkbooks = [
    workbookWithSheetData("", { "xl/workbook.xml": workbookWithSheets("") }),
    workbookWithSheetData("", { "xl/workbook.xml": workbookWithSheets(`<sheet name="A" sheetId="1" state="veryHidden" r:id="rId1"/>`) }),
    workbookWithSheetData("", { "xl/workbook.xml": workbookWithSheets(`<sheet name="A" sheetId="1" r:id="rId404"/>`) }),
    // The styles relationship is not a worksheet.
    workbookWithSheetData("", { "xl/workbook.xml": workbookWithSheets(`<sheet name="A" sheetId="1" r:id="rId2"/>`) }),
  ];
  const partsWithoutSheet = workbookParts([["x"]]);
  delete partsWithoutSheet[SHEET_PART_NAME];
  missingSheetWorkbooks.push(zipWorkbookParts(partsWithoutSheet));
  for (const workbook of missingSheetWorkbooks) {
    assert.deepEqual(readErrors(workbook).map((error) => [error.code, error.rowNumber]), [["missing_sheet", null]]);
  }
});

test("hostile: damaged and non-workbook zips, DOCTYPE, bad shared string index, files over 2 MB", () => {
  const validWorkbook = workbookBytes([["x"]]);
  const partsWithoutWorkbook = workbookParts([["x"]]);
  delete partsWithoutWorkbook["xl/workbook.xml"];
  const encryptedFlagWorkbook = validWorkbook.slice();
  const centralDirectoryOffset = new DataView(encryptedFlagWorkbook.buffer).getUint32(encryptedFlagWorkbook.length - 6, true);
  encryptedFlagWorkbook[centralDirectoryOffset + 8] |= 0x01;
  const unreadableFiles = [
    new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]),
    validWorkbook.subarray(0, validWorkbook.length - 30),
    zipWorkbookParts(partsWithoutWorkbook),
    encryptedFlagWorkbook,
    workbookWithSheetData("", { [SHEET_PART_NAME]: `<!DOCTYPE x [<!ENTITY a "aaaa">]><worksheet><sheetData><row><c t="inlineStr"><is><t>&a;</t></is></c></row></sheetData></worksheet>` }),
    workbookWithSheetData(`<row r="1"><c r="A1" t="s"><v>7</v></c></row>`),
    workbookWithSheetData(`<row r="1"><c r="1A"><v>1</v></c></row>`),
  ];
  for (const unreadableFile of unreadableFiles) {
    assert.deepEqual(readErrors(unreadableFile).map((error) => error.code), ["unreadable_workbook"]);
  }
  const oversizedFile = new Uint8Array(MAXIMUM_WORKBOOK_FILE_BYTES + 1);
  oversizedFile.set(validWorkbook);
  assert.deepEqual(readErrors(oversizedFile).map((error) => error.code), ["workbook_too_large"]);
});

test("unsupported Excel formats (.xls, password-protected, .xlsb) get the 'save as .xlsx or CSV' error", () => {
  const oleCompoundDocument = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  const cases = [
    { bytes: oleCompoundDocument, fileName: "bid.xls" },
    { bytes: oleCompoundDocument, fileName: "bid.xlsx" },
    { bytes: oleCompoundDocument, fileName: "bid.csv" },
    { bytes: workbookBytes([["x"]]), fileName: "bid.xlsb" },
  ];
  for (const { bytes, fileName } of cases) {
    const result = parsePricingSchedule(bytes, { fileName });
    if (result.ok) assert.fail(`${fileName}: expected an error`);
    assert.deepEqual(result.errors.map((error) => [error.code, error.rowNumber]), [["unsupported_workbook_format", null]], fileName);
    assert.match(result.errors[0].message, /Excel Workbook \(\.xlsx\)" or "CSV UTF-8/);
  }
});

test("an empty first sheet is an empty file", () => {
  const result = parsePricingSchedule(workbookWithSheetData(""), { fileName: "empty.xlsx" });
  assert.deepEqual(result.ok ? [] : result.errors.map((error) => error.code), ["empty_file"]);
});

test("a large realistic schedule (200 lines, shared strings) reads quickly", () => {
  const rows = [...TENDER_ROWS, [], SCHEDULE_HEADER_ROW, ...Array.from({ length: 200 }, (_, index) => [index + 1, `Item ${index + 1}`, 10, "each", 41.2])];
  const startTime = performance.now();
  const result = parsePricingSchedule(buildWorkbookBytes({ sheetName: "S", rows, stringStorage: "shared", textColumnIndexes: [], boldRowIndexes: [], columnWidths: [] }), { fileName: "big.xlsx" });
  assert.ok(performance.now() - startTime < 1000);
  assert.equal(result.ok && result.lines.length, 200);
});
