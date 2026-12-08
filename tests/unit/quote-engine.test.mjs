// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatRequest, RequestFormatError } from "../../shared/request-format.js";
import {
  quoteRequest,
  roundHalfUp,
  descriptionToMatchTerms,
  deliveryChargeForTown,
} from "../../shared/quote-engine.js";

const DATA_DIRECTORY_URL = new URL("../../data/", import.meta.url);
const SUPPLIER_IDS_IN_EVIDENCE_ORDER = ["bulkline", "umzimvelo-hardware", "cartwheel", "halo-hygiene"];
const SHARPS_CONTAINER_LINE = 19;

/** @param {string} relativePath */
function readDataJson(relativePath) {
  return JSON.parse(readFileSync(new URL(relativePath, DATA_DIRECTORY_URL), "utf8"));
}

const cataloguesBySupplierId = Object.fromEntries(
  SUPPLIER_IDS_IN_EVIDENCE_ORDER.map((supplierId) => [supplierId, readDataJson(`catalogues/${supplierId}.json`)]),
);

/**
 * Splits one CSV row, honouring double-quoted fields. Just enough for the demo bids;
 * the real CSV parser is sites/tenderlens/js/csv.js (task 2.2).
 *
 * @param {string} csvRow
 * @returns {string[]}
 */
function splitCsvRow(csvRow) {
  /** @type {string[]} */
  const fields = [];
  let currentField = "";
  let isInsideQuotes = false;
  for (let characterIndex = 0; characterIndex < csvRow.length; characterIndex += 1) {
    const character = csvRow[characterIndex];
    if (isInsideQuotes && character === '"' && csvRow[characterIndex + 1] === '"') {
      currentField += '"';
      characterIndex += 1;
    } else if (character === '"') {
      isInsideQuotes = !isInsideQuotes;
    } else if (character === "," && !isInsideQuotes) {
      fields.push(currentField);
      currentField = "";
    } else {
      currentField += character;
    }
  }
  fields.push(currentField);
  return fields;
}

/**
 * Builds the supplier request (town + lines) from a demo bid CSV.
 *
 * @param {string} bidFileName
 * @returns {import("../../shared/request-format.js").SupplierRequest}
 */
function supplierRequestFromBidCsv(bidFileName) {
  const csvRows = readFileSync(new URL(`bids/${bidFileName}`, DATA_DIRECTORY_URL), "utf8")
    .replace(/^\uFEFF/, "")
    .split("\r\n")
    .filter((csvRow) => csvRow !== "")
    .map(splitCsvRow);
  const headerRowIndex = csvRows.findIndex((fields) => fields[0] === "line");
  const townRow = csvRows.find((fields) => fields[0] === "delivery_town");
  assert.ok(headerRowIndex > 0 && townRow, `${bidFileName}: header or delivery_town row not found`);
  const lines = csvRows.slice(headerRowIndex + 1).map(([lineText, description, quantityText]) => ({
    line: Number(lineText),
    quantity: Number(quantityText),
    description,
  }));
  return { town: townRow[1], lines };
}

/**
 * @param {string} supplierId
 * @param {string} requestText
 */
function quoteForSupplier(supplierId, requestText) {
  return quoteRequest({ catalogue: cataloguesBySupplierId[supplierId], requestText });
}

/** @param {number} line @param {number} quantity @param {string} description @param {string} [town] */
function singleLineRequestText(line, quantity, description, town = "Umzimvelo") {
  return formatRequest({ town, lines: [{ line, quantity, description }] });
}

test("roundHalfUp rounds exact rationals half up with integer maths", () => {
  assert.equal(roundHalfUp(0, 7), 0);
  assert.equal(roundHalfUp(6, 3), 2);
  assert.equal(roundHalfUp(5, 2), 3, "2.5 rounds up");
  assert.equal(roundHalfUp(7, 2), 4, "3.5 rounds up");
  assert.equal(roundHalfUp(1, 3), 0);
  assert.equal(roundHalfUp(2, 3), 1);
  assert.equal(roundHalfUp(89000, 120), 742, "R890 / 120 = 741.67 → 742");
  assert.equal(roundHalfUp(89000, 60), 1483, "R890 / 60 = 1483.33 → 1483");
  assert.equal(roundHalfUp(45000, 12), 3750, "exact quotient");
  assert.equal(roundHalfUp(16750 * 115, 100), 19263, "19262.50 → 19263");
  assert.equal(roundHalfUp(25130 * 115, 100), 28900, "28899.50 → 28900");
  assert.equal(roundHalfUp(12956 * 115, 100), 14899, "14899.40 → 14899");
  assert.equal(roundHalfUp((4499 + 5051) * 11500, 20000), 5491, "bucket top 5491.25");
  assert.equal(roundHalfUp(-5, 2), -2, "negative halves round towards +infinity");
  assert.equal(roundHalfUp(-7, 3), -2);
  assert.equal(roundHalfUp(-8, 3), -3);
  assert.equal(roundHalfUp(Number.MAX_SAFE_INTEGER, 1), Number.MAX_SAFE_INTEGER, "no float overflow");
  assert.equal(roundHalfUp(Number.MAX_SAFE_INTEGER, 2), 4503599627370496);
});

test("roundHalfUp rejects non-integers and non-positive denominators", () => {
  assert.throws(() => roundHalfUp(1.5, 2), RangeError);
  assert.throws(() => roundHalfUp(1, 0), RangeError);
  assert.throws(() => roundHalfUp(1, -2), RangeError);
  assert.throws(() => roundHalfUp(1, 0.5), RangeError);
  assert.throws(() => roundHalfUp(Number.NaN, 1), RangeError);
});

test("descriptionToMatchTerms follows the data/README.md tokenising steps", () => {
  assert.deepEqual(descriptionToMatchTerms("Bucket, plastic, 10 L, with handle"), ["bucket", "plastic", "10l", "handle"]);
  assert.deepEqual(descriptionToMatchTerms("Refuse bags, black, 750×950 mm, roll of 20"), [
    "refuse",
    "bags",
    "black",
    "750x950mm",
    "roll",
    "20",
  ]);
  assert.deepEqual(descriptionToMatchTerms("Overall, two-piece, navy, size L"), ["overall", "two", "piece", "navy", "size", "l"]);
  assert.deepEqual(descriptionToMatchTerms("Hand sanitiser, 70% alcohol, 5 L"), ["hand", "sanitiser", "70%", "alcohol", "5l"]);
  assert.deepEqual(descriptionToMatchTerms("ＢＵＣＫＥＴ 10 ｌ"), ["bucket", "10l"], "NFKC folds full-width text");
  assert.deepEqual(descriptionToMatchTerms("Wet-floor sign, A-frame"), ["wet", "floor", "sign", "frame"]);
});

for (const { bidFileName, expectedFileName } of [
  { bidFileName: "bid_A_thandeka.csv", expectedFileName: "bid-a.json" },
  { bidFileName: "bid_B_goldline.csv", expectedFileName: "bid-b.json" },
]) {
  test(`every catalogue reproduces every comparable in expected/${expectedFileName}`, () => {
    const expectedResults = readDataJson(`expected/${expectedFileName}`);
    const supplierRequest = supplierRequestFromBidCsv(bidFileName);
    assert.equal(supplierRequest.town, expectedResults.requestDeliveryTown);
    assert.equal(supplierRequest.lines.length, expectedResults.lines.length);
    const requestText = formatRequest(supplierRequest);

    for (const supplierId of SUPPLIER_IDS_IN_EVIDENCE_ORDER) {
      const receipt = quoteForSupplier(supplierId, requestText);
      assert.equal(receipt.format, "TENDERLENS-QUOTE/1");
      assert.equal(receipt.supplierId, supplierId);
      assert.equal(receipt.town, "Umzimvelo");
      assert.equal(receipt.request_text, requestText);
      assert.equal(receipt.noDeliveryReason, null);
      assert.deepEqual(
        receipt.items.map((receiptItem) => receiptItem.line),
        supplierRequest.lines.map((requestLine) => requestLine.line),
      );
      const matchedItemCount = receipt.items.filter((receiptItem) => receiptItem.match !== "none").length;
      assert.equal(matchedItemCount, expectedResults.supplierMatchCounts[supplierId], `${supplierId} match count`);

      for (const expectedLine of expectedResults.lines) {
        const receiptItem = receipt.items.find((item) => item.line === expectedLine.line);
        assert.ok(receiptItem, `${supplierId} receipt has line ${expectedLine.line}`);
        const expectedComparable = expectedLine.comparables.find(
          (/** @type {{supplierId: string}} */ comparable) => comparable.supplierId === supplierId,
        );
        if (expectedComparable === undefined) {
          assert.equal(receiptItem.match, "none", `${supplierId} line ${expectedLine.line} should not match`);
          continue;
        }
        const expectedReceiptFields = { ...expectedComparable, line: expectedLine.line, spec: receiptItem.spec };
        delete expectedReceiptFields.supplierId;
        assert.deepEqual(receiptItem, expectedReceiptFields, `${supplierId} line ${expectedLine.line}`);
      }
    }
  });
}

test("Cartwheel bucket: R890 / 120 = 742 cents per unit, delivered R50.51, close match", () => {
  const receipt = quoteForSupplier("cartwheel", singleLineRequestText(1, 120, "Bucket, plastic, 10 L, with handle"));
  assert.deepEqual(receipt.items[0], {
    line: 1,
    match: "close",
    sku: "CW-10010",
    productName: "Utility bucket 10 L",
    spec: "Polypropylene, moulded grip rim (no handle)",
    unitPriceExclVatCents: 3650,
    deliveryCents: 89000,
    deliveryPerUnitCents: 742,
    deliveredInclVatCents: 5051,
  });
});

test("bulk price applies at qty >= 50 (boundary), single price below", () => {
  const bleachAtBulkBoundary = quoteForSupplier("cartwheel", singleLineRequestText(9, 50, "Bleach, 5 L")).items[0];
  assert.equal(bleachAtBulkBoundary.unitPriceExclVatCents, 7263);
  const bleachBelowBulk = quoteForSupplier("cartwheel", singleLineRequestText(9, 49, "Bleach, 5 L")).items[0];
  assert.equal(bleachBelowBulk.unitPriceExclVatCents, 8130);
});

test("half-up cases from the check sheet: Umzimvelo Hardware wet-floor sign 19263, Bulkline sanitiser 28900", () => {
  const wetFloorSign = quoteForSupplier("umzimvelo-hardware", singleLineRequestText(18, 25, "Wet-floor sign, A-frame")).items[0];
  assert.equal(wetFloorSign.unitPriceExclVatCents, 16750);
  assert.equal(wetFloorSign.deliveredInclVatCents, 19263);
  const sanitiser = quoteForSupplier("bulkline", singleLineRequestText(5, 60, "Hand sanitiser, 70% alcohol, 5 L")).items[0];
  assert.equal(sanitiser.deliveredInclVatCents, 28900);
});

test("small-order hypothetical (line 18 at qty 12) prices each line as a stand-alone order", () => {
  const requestText = singleLineRequestText(18, 12, "Wet-floor sign, A-frame");
  const deliveredBySupplier = Object.fromEntries(
    SUPPLIER_IDS_IN_EVIDENCE_ORDER.map((supplierId) => [
      supplierId,
      quoteForSupplier(supplierId, requestText).items[0].deliveredInclVatCents,
    ]),
  );
  assert.deepEqual(deliveredBySupplier, {
    bulkline: 17142,
    "umzimvelo-hardware": 19263,
    cartwheel: null,
    "halo-hygiene": 20456,
  });
});

test("each line carries the full per-order delivery charge, whatever else is in the request", () => {
  const twoLineRequestText = formatRequest({
    town: "Umzimvelo",
    lines: [
      { line: 1, quantity: 120, description: "Bucket, plastic, 10 L, with handle" },
      { line: 2, quantity: 80, description: "Mop, cotton, 400 g, with handle" },
    ],
  });
  const receipt = quoteForSupplier("bulkline", twoLineRequestText);
  assert.deepEqual(
    receipt.items.map((receiptItem) => receiptItem.deliveryCents),
    [45000, 45000],
  );
});

test("sharps container (line 19) matches no supplier, with null product and price fields", () => {
  const requestText = singleLineRequestText(SHARPS_CONTAINER_LINE, 80, "Sharps container, 5 L, SANS-compliant");
  for (const supplierId of SUPPLIER_IDS_IN_EVIDENCE_ORDER) {
    assert.deepEqual(quoteForSupplier(supplierId, requestText).items[0], {
      line: SHARPS_CONTAINER_LINE,
      match: "none",
      sku: null,
      productName: null,
      spec: null,
      unitPriceExclVatCents: null,
      deliveryCents: null,
      deliveryPerUnitCents: null,
      deliveredInclVatCents: null,
    });
  }
});

test("each supplier's extra product (intendedMatch null) matches no tender line", () => {
  const supplierRequest = supplierRequestFromBidCsv("bid_B_goldline.csv");
  const requestText = formatRequest(supplierRequest);
  for (const supplierId of SUPPLIER_IDS_IN_EVIDENCE_ORDER) {
    const extraProductSkus = cataloguesBySupplierId[supplierId].items
      .filter((/** @type {{intendedMatch: unknown}} */ catalogueItem) => catalogueItem.intendedMatch === null)
      .map((/** @type {{sku: string}} */ catalogueItem) => catalogueItem.sku);
    assert.equal(extraProductSkus.length, 1, `${supplierId} has one extra product`);
    const quotedSkus = quoteForSupplier(supplierId, requestText).items.map((receiptItem) => receiptItem.sku);
    assert.ok(!quotedSkus.includes(extraProductSkus[0]), `${supplierId} ${extraProductSkus[0]} must not match`);
  }
});

test("delivery bands: Bulkline charges R890 beyond 300 km (Exampleton), town lookup ignores case and spaces", () => {
  assert.deepEqual(deliveryChargeForTown(cataloguesBySupplierId.bulkline, "Exampleton"), {
    deliveryCents: 89000,
    noDeliveryReason: null,
  });
  assert.deepEqual(deliveryChargeForTown(cataloguesBySupplierId.bulkline, "  uMZIMVELO "), {
    deliveryCents: 45000,
    noDeliveryReason: null,
  });
  const bucketToExampleton = quoteForSupplier(
    "bulkline",
    singleLineRequestText(1, 120, "Bucket, plastic, 10 L, with handle", "exampleton"),
  );
  assert.equal(bucketToExampleton.town, "exampleton", "the receipt echoes the requested town");
  assert.equal(bucketToExampleton.items[0].deliveryPerUnitCents, 742);
});

test("a town the supplier does not serve leaves every line unpriced with an explicit reason", () => {
  const requestText = formatRequest({
    town: "Exampleton",
    lines: [
      { line: 1, quantity: 120, description: "Bucket, plastic, 10 L, with handle" },
      { line: 9, quantity: 50, description: "Bleach, 5 L" },
    ],
  });
  const receipt = quoteForSupplier("umzimvelo-hardware", requestText);
  assert.equal(receipt.noDeliveryReason, "umzimvelo-hardware does not deliver to Exampleton.");
  assert.ok(receipt.items.every((receiptItem) => receiptItem.match === "none" && receiptItem.deliveredInclVatCents === null));

  const catalogueWithShortBands = structuredClone(cataloguesBySupplierId.bulkline);
  catalogueWithShortBands.delivery.distanceBands = [{ maxDistanceKm: 300, deliveryCents: 45000 }];
  const outOfBandReceipt = quoteRequest({ catalogue: catalogueWithShortBands, requestText });
  assert.match(outOfBandReceipt.noDeliveryReason ?? "", /420 km is beyond its delivery bands/);
  assert.ok(outOfBandReceipt.items.every((receiptItem) => receiptItem.match === "none"));
});

test("when several items match a line: exact beats close, then lowest delivered price, then lowest sku", () => {
  const baseItem = {
    productName: "Bucket",
    spec: "",
    singleUnitPriceExclVatCents: 5000,
    bulkUnitPriceExclVatCents: 5000,
    matchTerms: { requiredTerms: ["bucket"], specificationTerms: ["plastic", "10l", "handle"] },
  };
  /** @param {object[]} items */
  const catalogueWithItems = (items) => ({ ...structuredClone(cataloguesBySupplierId.bulkline), items });
  const requestText = singleLineRequestText(1, 120, "Bucket, plastic, 10 L, with handle");
  const closeButCheaper = {
    ...baseItem,
    sku: "A-1",
    bulkUnitPriceExclVatCents: 100,
    matchTerms: { requiredTerms: ["bucket"], specificationTerms: [] },
  };

  const exactWins = quoteRequest({ catalogue: catalogueWithItems([closeButCheaper, { ...baseItem, sku: "Z-9" }]), requestText });
  assert.equal(exactWins.items[0].sku, "Z-9");

  const cheaperWins = quoteRequest({
    catalogue: catalogueWithItems([{ ...baseItem, sku: "A-1" }, { ...baseItem, sku: "B-2", bulkUnitPriceExclVatCents: 4000 }]),
    requestText,
  });
  assert.equal(cheaperWins.items[0].sku, "B-2");

  const lowestSkuWins = quoteRequest({
    catalogue: catalogueWithItems([{ ...baseItem, sku: "C-3" }, { ...baseItem, sku: "B-2" }]),
    requestText,
  });
  assert.equal(lowestSkuWins.items[0].sku, "B-2");
});

test("quoteRequest fails fast on malformed request text and unusable catalogues", () => {
  assert.throws(
    () => quoteRequest({ catalogue: cataloguesBySupplierId.bulkline, requestText: "hello" }),
    RequestFormatError,
  );
  const vatInclusiveCatalogue = structuredClone(cataloguesBySupplierId.bulkline);
  vatInclusiveCatalogue.pricing.pricesIncludeVat = true;
  const requestText = singleLineRequestText(1, 1, "Bucket");
  assert.throws(() => quoteRequest({ catalogue: vatInclusiveCatalogue, requestText }), /excl\. VAT/);
  const perItemCatalogue = structuredClone(cataloguesBySupplierId.bulkline);
  perItemCatalogue.delivery.chargeBasis = "per_item";
  assert.throws(() => quoteRequest({ catalogue: perItemCatalogue, requestText }), /per_order/);
  const fractionalPriceCatalogue = structuredClone(cataloguesBySupplierId.bulkline);
  fractionalPriceCatalogue.items[0].bulkUnitPriceExclVatCents = 29.9;
  assert.throws(() => quoteRequest({ catalogue: fractionalPriceCatalogue, requestText }), /whole cents/);
  for (const badRequiredTerms of [[], [""], undefined]) {
    const noRequiredTermsCatalogue = structuredClone(cataloguesBySupplierId.bulkline);
    noRequiredTermsCatalogue.items[0].matchTerms.requiredTerms = badRequiredTerms;
    assert.throws(() => quoteRequest({ catalogue: noRequiredTermsCatalogue, requestText }), /requiredTerms/);
  }
  assert.throws(
    () => quoteRequest({ catalogue: /** @type {any} */ ({ supplier: {} }), requestText }),
    /supplier\.supplierId/,
  );
});
