// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  MAXIMUM_RECEIPT_PRICE_CENTS,
  RECEIPT_FORMAT,
  computeFairRange,
  findReceiptProblem,
  formatAmountAbovePercentOfBidTotal,
  formatPercentAboveTopOfRange,
  roundHalfUpDivide,
} from "../../sites/tenderlens/js/fair-range.js";
import { REQUEST_FORMAT_HEADER } from "../../shared/request-format.js";
import { roundHalfUp } from "../../shared/quote-engine.js";
import { DEFAULT_POLICY, diffSettingsFromPolicy } from "../../sites/tenderlens/js/policy.js";

/** @param {string} relativePath */
const readJson = (relativePath) => JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8"));

const expectedBidB = readJson("../../data/expected/bid-b.json");
const receiptsFixture = readJson("../fixtures/receipts-bid-b.json");

const BULKLINE_ORIGIN = "http://localhost:8081";
const UMZIMVELO_ORIGIN = "http://localhost:8082";
const CARTWHEEL_ORIGIN = "http://localhost:8083";
const HALO_ORIGIN = "http://localhost:8084";

/** @returns {import("../../sites/tenderlens/js/fair-range.js").ScheduleLine[]} */
function bidBScheduleLines() {
  return expectedBidB.lines.map(
    /** @param {any} expectedLine */
    (expectedLine) => ({
      line: expectedLine.line,
      description: expectedLine.description,
      quantity: expectedLine.qty,
      unit: expectedLine.unit,
      unitPriceInclVatCents: expectedLine.bidUnitCents,
    }),
  );
}

/** @returns {import("../../sites/tenderlens/js/fair-range.js").SupplierEntry[]} */
function allSuppliersIncluded() {
  return receiptsFixture.suppliers.map(
    /** @param {{id: string, name: string, origin: string}} supplier */
    (supplier) => ({ ...supplier, included: true, excludeReason: null }),
  );
}

/** @typedef {Parameters<typeof computeFairRange>[0]} FairRangeInput */

/**
 * Bid B at policy defaults with all four suppliers; override any input.
 * @param {Partial<FairRangeInput>} [overrides]
 * @returns {FairRangeInput}
 */
function bidBInput(overrides = {}) {
  return {
    lines: bidBScheduleLines(),
    receiptsByOrigin: structuredClone(receiptsFixture.receiptsByOrigin),
    suppliers: allSuppliersIncluded(),
    excludedMatches: [],
    settings: { ...DEFAULT_POLICY },
    expectedRequestText: receiptsFixture.requestText,
    deliveryTown: "Umzimvelo",
    ...overrides,
  };
}

/**
 * The excl.-VAT unit price whose delivered price (no delivery) is exactly `deliveredInclVatCents`.
 * Not every integer is reachable (×1.15 skips some), so the helper fails fast.
 * @param {number} deliveredInclVatCents
 */
function unitPriceExclVatFor(deliveredInclVatCents) {
  const estimate = Math.floor((deliveredInclVatCents * 100) / 115);
  for (const candidate of [estimate - 1, estimate, estimate + 1, estimate + 2]) {
    if (candidate >= 0 && roundHalfUpDivide(candidate * 115, 100) === deliveredInclVatCents) return candidate;
  }
  throw new Error(`No whole-cent excl.-VAT price gives a delivered price of ${deliveredInclVatCents}; pick another test value.`);
}

/**
 * Builds a one-line schedule plus receipts with the given delivered prices (one supplier each).
 * @param {{qty: number, bidUnitCents: number, deliveredInclVatCents: number[]}} options
 * @returns {FairRangeInput}
 */
function syntheticInput({ qty, bidUnitCents, deliveredInclVatCents }) {
  const requestText = `TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|${qty}|Test item`;
  const suppliers = deliveredInclVatCents.map((_price, index) => ({
    id: `supplier-${index + 1}`,
    name: `Supplier ${index + 1}`,
    origin: `http://localhost:${9001 + index}`,
    included: true,
    excludeReason: null,
  }));
  /** @type {Record<string, any>} */
  const receiptsByOrigin = {};
  deliveredInclVatCents.forEach((deliveredPrice, index) => {
    receiptsByOrigin[suppliers[index].origin] = {
      format: "TENDERLENS-QUOTE/1",
      supplierId: suppliers[index].id,
      town: "Umzimvelo",
      request_text: requestText,
      noDeliveryReason: null,
      items: [
        {
          line: 1,
          match: "exact",
          sku: `SKU-${index + 1}`,
          productName: "Test item",
          spec: "",
          unitPriceExclVatCents: unitPriceExclVatFor(deliveredPrice),
          deliveryCents: 0,
          deliveryPerUnitCents: 0,
          deliveredInclVatCents: deliveredPrice,
        },
      ],
    };
  });
  return {
    lines: [{ line: 1, description: "Test item", quantity: qty, unit: "each", unitPriceInclVatCents: bidUnitCents }],
    receiptsByOrigin,
    suppliers,
    excludedMatches: [],
    settings: { ...DEFAULT_POLICY },
    expectedRequestText: requestText,
    deliveryTown: "Umzimvelo",
  };
}

/** @param {ReturnType<typeof computeFairRange>} result @param {number} lineNumber */
const findLine = (result, lineNumber) => {
  const ratedLine = result.lines.find((candidate) => candidate.line === lineNumber);
  assert.ok(ratedLine, `line ${lineNumber} missing`);
  return ratedLine;
};

describe("local copies of shared helpers", () => {
  it("RECEIPT_FORMAT equals shared REQUEST_FORMAT_HEADER", () => {
    assert.equal(RECEIPT_FORMAT, REQUEST_FORMAT_HEADER);
  });

  it("roundHalfUpDivide agrees with shared roundHalfUp", () => {
    for (const [numerator, denominator] of [[5, 2], [7, 4], [0, 7], [89000, 120], [1926250, 100], [574115, 100], [3, 2]]) {
      assert.equal(roundHalfUpDivide(numerator, denominator), roundHalfUp(numerator, denominator), `${numerator}/${denominator}`);
    }
  });
});

describe("roundHalfUpDivide", () => {
  it("rounds halves up and everything else to nearest", () => {
    assert.equal(roundHalfUpDivide(5, 2), 3);
    assert.equal(roundHalfUpDivide(7, 4), 2);
    assert.equal(roundHalfUpDivide(5, 4), 1);
    assert.equal(roundHalfUpDivide(0, 7), 0);
    assert.equal(roundHalfUpDivide(1926250, 100), 19263);
  });

  it("stays exact beyond 2^53 intermediate products", () => {
    assert.equal(roundHalfUpDivide(Number.MAX_SAFE_INTEGER, 1), Number.MAX_SAFE_INTEGER);
  });

  it("rejects negative, fractional and zero-denominator input", () => {
    assert.throws(() => roundHalfUpDivide(-1, 2), /non-negative/);
    assert.throws(() => roundHalfUpDivide(1.5, 2), /non-negative/);
    assert.throws(() => roundHalfUpDivide(1, 0), /positive whole denominator/);
  });
});

describe("computeFairRange with the Bid B fixture receipts", () => {
  const result = computeFairRange(bidBInput());

  it("reproduces every expected line exactly", () => {
    assert.equal(result.lines.length, expectedBidB.lines.length);
    for (const expectedLine of expectedBidB.lines) {
      assert.deepEqual(findLine(result, expectedLine.line), expectedLine, `line ${expectedLine.line}`);
    }
  });

  it("reproduces the expected totals and match counts", () => {
    assert.deepEqual(result.totals, expectedBidB.totals);
    assert.deepEqual(result.supplierMatchCounts, expectedBidB.supplierMatchCounts);
  });

  it("reproduces the bucket evidence row (line 1)", () => {
    const bucketLine = findLine(result, 1);
    assert.deepEqual(
      bucketLine.comparables.map((comparable) => [comparable.supplierId, comparable.match, comparable.deliveredInclVatCents]),
      [
        ["bulkline", "exact", 3870],
        ["umzimvelo-hardware", "exact", 4499],
        ["cartwheel", "close", 5051],
        ["halo-hygiene", "exact", 5108],
      ],
    );
    assert.equal(bucketLine.topCents, 5491);
    assert.equal(bucketLine.percentAbove, 650);
    assert.equal(bucketLine.amountAboveCents, 4285080);
  });

  it("marks every supplier used and records no settings changes", () => {
    assert.deepEqual(
      result.supplierStatuses.map((supplierStatus) => supplierStatus.status),
      ["used", "used", "used", "used"],
    );
    assert.deepEqual(result.settingsChanges, []);
  });

  it("does not mutate its input", () => {
    const input = bidBInput();
    const inputCopy = structuredClone(input);
    computeFairRange(input);
    assert.deepEqual(input, inputCopy);
  });
});

describe("median and top of range", () => {
  it("odd count uses the middle value", () => {
    const result = computeFairRange(syntheticInput({ qty: 100, bidUnitCents: 1, deliveredInclVatCents: [3000, 1001, 2000] }));
    // 2000 × 1.15 = 2300
    assert.equal(findLine(result, 1).topCents, 2300);
    assert.equal(findLine(result, 1).bottomCents, 1001);
  });

  it("even count uses the mean of the middle pair", () => {
    const result = computeFairRange(syntheticInput({ qty: 100, bidUnitCents: 1, deliveredInclVatCents: [900, 1001, 4000, 2000] }));
    // Middle pair 1001 and 2000: (1001 + 2000) × 11500 / 20000 = 1725.575 → 1726
    assert.equal(findLine(result, 1).topCents, 1726);
  });

  it("even count rounds once, from the unrounded median", () => {
    const result = computeFairRange(syntheticInput({ qty: 100, bidUnitCents: 1, deliveredInclVatCents: [2, 5] }));
    // (2 + 5) × 11500 / 20000 = 4.025 → 4; rounding the median 3.5 → 4 first would give 4.6 → 5.
    assert.equal(findLine(result, 1).topCents, 4);
  });
});

describe("small-order allowance", () => {
  /**
   * Line 18 (wet-floor sign) at quantity 12, per the data/README hypothetical.
   * @returns {FairRangeInput}
   */
  function wetFloorSignAtQuantity12() {
    const requestText = "TENDERLENS-QUOTE/1\ntown: Umzimvelo\n18|12|Wet-floor sign, A-frame";
    /** @param {string} supplierId @param {string} sku @param {number} unit @param {number} delivery @param {number} perUnit @param {number} delivered */
    /** @returns {import("../../sites/tenderlens/js/fair-range.js").Receipt} */
    const receipt = (supplierId, sku, unit, delivery, perUnit, delivered) => ({
      format: "TENDERLENS-QUOTE/1",
      supplierId,
      town: "Umzimvelo",
      request_text: requestText,
      noDeliveryReason: null,
      items: [
        {
          line: 18,
          match: delivered === 0 ? "none" : "exact",
          sku,
          productName: "Wet-floor sign",
          spec: "",
          unitPriceExclVatCents: unit,
          deliveryCents: delivery,
          deliveryPerUnitCents: perUnit,
          deliveredInclVatCents: delivered,
        },
      ],
    });
    const receiptsByOrigin = {
      [BULKLINE_ORIGIN]: receipt("bulkline", "BL-8100", 11156, 45000, 3750, 17142),
      [UMZIMVELO_ORIGIN]: receipt("umzimvelo-hardware", "UH-1810", 16750, 0, 0, 19263),
      [CARTWHEEL_ORIGIN]: receipt("cartwheel", "", 0, 0, 0, 0), // not stocked: match "none"
      [HALO_ORIGIN]: receipt("halo-hygiene", "HH-8100", 12371, 65000, 5417, 20456),
    };
    return {
      lines: [{ line: 18, description: "Wet-floor sign, A-frame", quantity: 12, unit: "each", unitPriceInclVatCents: 18900 }],
      receiptsByOrigin,
      suppliers: allSuppliersIncluded(),
      excludedMatches: [],
      settings: { ...DEFAULT_POLICY },
      expectedRequestText: requestText,
      deliveryTown: "Umzimvelo",
    };
  }

  it("adds 10% when qty is below 20 (top R240.79)", () => {
    const ratedLine = findLine(computeFairRange(wetFloorSignAtQuantity12()), 18);
    assert.equal(ratedLine.bottomCents, 17142);
    assert.equal(ratedLine.topCents, 24079);
    assert.equal(ratedLine.rating, "within_range");
  });

  it("does not apply at or above the cut-off quantity", () => {
    const input = wetFloorSignAtQuantity12();
    input.settings = { ...DEFAULT_POLICY, smallOrderBelowQuantity: 12, changes: [{ setting: "smallOrderBelowQuantity", reason: "Test cut-off" }] };
    // Without the uplift: 19263 × 1.15 = 22152.45 → 22152
    assert.equal(findLine(computeFairRange(input), 18).topCents, 22152);
  });

  it("applies at exactly one below the cut-off", () => {
    const result = computeFairRange(syntheticInput({ qty: 19, bidUnitCents: 1, deliveredInclVatCents: [1001, 2000, 3000] }));
    assert.equal(findLine(result, 1).topCents, 2500);
    const atCutOff = computeFairRange(syntheticInput({ qty: 20, bidUnitCents: 1, deliveredInclVatCents: [1001, 2000, 3000] }));
    assert.equal(findLine(atCutOff, 1).topCents, 2300);
  });
});

describe("rating boundaries", () => {
  // Median 2000 → top 2300; threshold 25% → 2875
  /** @param {number} bidUnitCents */
  const rate = (bidUnitCents) =>
    findLine(computeFairRange(syntheticInput({ qty: 30, bidUnitCents, deliveredInclVatCents: [900, 2000, 3000] })), 1);

  it("bid equal to the top is within range with 0 above", () => {
    const ratedLine = rate(2300);
    assert.equal(ratedLine.rating, "within_range");
    assert.equal(ratedLine.percentAbove, null);
    assert.equal(ratedLine.amountAboveCents, 0);
  });

  it("one cent above the top is above range", () => {
    const ratedLine = rate(2301);
    assert.equal(ratedLine.rating, "above_range");
    assert.equal(ratedLine.percentAbove, 0);
    assert.equal(ratedLine.amountAboveCents, 30);
  });

  it("top × 1.25 is the last above-range cent; one more is significantly above", () => {
    assert.equal(rate(2875).rating, "above_range");
    assert.equal(rate(2876).rating, "significantly_above");
  });

  it("percent above rounds half up", () => {
    // Median 174 → top rhu(200.1) = 200; bid 201 is +0.5% → 1, bid 203 is +1.5% → 2
    /** @param {number} bidUnitCents */
    const percentAboveForTop200 = (bidUnitCents) =>
      findLine(computeFairRange(syntheticInput({ qty: 30, bidUnitCents, deliveredInclVatCents: [100, 174, 300] })), 1).percentAbove;
    assert.equal(percentAboveForTop200(201), 1);
    assert.equal(percentAboveForTop200(203), 2);
    // Top 2300: bid 2312 is +0.52% → 1, bid 2311 is +0.48% → 0
    assert.equal(rate(2312).percentAbove, 1);
    assert.equal(rate(2311).percentAbove, 0);
  });
});

describe("percent above shown to people and the AI model", () => {
  it("a line above the top by under half a percent shows <1%, never 0%; the stored value stays 0", () => {
    const ratedLine = findLine(computeFairRange(syntheticInput({ qty: 30, bidUnitCents: 2301, deliveredInclVatCents: [900, 2000, 3000] })), 1);
    assert.equal(ratedLine.rating, "above_range");
    assert.equal(ratedLine.percentAbove, 0);
    assert.equal(formatPercentAboveTopOfRange(ratedLine.percentAbove), "<1%");
  });

  it("whole percents show as they are", () => {
    assert.equal(formatPercentAboveTopOfRange(1), "1%");
    assert.equal(formatPercentAboveTopOfRange(650), "650%");
  });

  it("fails fast on anything that is not a stored percent", () => {
    for (const notAPercent of [null, -1, 0.5, Number.NaN]) {
      assert.throws(() => formatPercentAboveTopOfRange(/** @type {any} */ (notAPercent)), /non-negative whole percent/);
    }
  });
});

describe("amount above as a share of the bid total, shown to people and the AI model", () => {
  it("a small non-zero amount that rounds to 0% shows <1%; the stored percent stays 0", () => {
    // Bid A line 5 alone: R81.00 of R272,977.50 is 0.03%.
    const totals = { amountAboveCents: 8100, amountAbovePercentOfBidTotal: roundHalfUpDivide(8100 * 100, 27297750) };
    assert.equal(totals.amountAbovePercentOfBidTotal, 0);
    assert.equal(formatAmountAbovePercentOfBidTotal(totals), "<1%");
  });

  it("nothing above the range stays 0%; whole percents show as they are", () => {
    assert.equal(formatAmountAbovePercentOfBidTotal({ amountAboveCents: 0, amountAbovePercentOfBidTotal: 0 }), "0%");
    assert.equal(formatAmountAbovePercentOfBidTotal({ amountAboveCents: 288480, amountAbovePercentOfBidTotal: 1 }), "1%");
    assert.equal(formatAmountAbovePercentOfBidTotal({ amountAboveCents: 12947480, amountAbovePercentOfBidTotal: 32 }), "32%");
  });

  it("fails fast on totals that are not whole non-negative numbers", () => {
    for (const [amountAboveCents, amountAbovePercentOfBidTotal] of [[null, 0], [-1, 0], [100, 0.5], [100, Number.NaN]]) {
      assert.throws(
        () => formatAmountAbovePercentOfBidTotal(/** @type {any} */ ({ amountAboveCents, amountAbovePercentOfBidTotal })),
        /whole non-negative totals/,
      );
    }
  });
});

describe("threshold change", () => {
  it("re-rates Bid B line 3 (+10%) when the threshold drops, and line 5 (+196%) stays significant", () => {
    const result = computeFairRange(
      bidBInput({ settings: { ...DEFAULT_POLICY, significantlyAboveThresholdBp: 500, changes: [{ setting: "significantlyAboveThresholdBp", reason: "Committee asked for a stricter check" }] } }),
    );
    assert.equal(findLine(result, 3).rating, "significantly_above");
    assert.equal(findLine(result, 4).rating, "significantly_above");
    assert.deepEqual(result.totals.ratingCounts, { significantly_above: 5, above_range: 0, within_range: 14, not_checked: 1 });
    assert.equal(result.totals.amountAboveCents, expectedBidB.totals.amountAboveCents);
    assert.deepEqual(result.settingsChanges, [
      { setting: "significantlyAboveThresholdBp", policyValue: 2500, settingValue: 500, reason: "Committee asked for a stricter check" },
    ]);
  });

  it("a 3000 bp threshold moves a line that was significantly above at 2500 bp into above range", () => {
    // Median 2000 → top 2300; 2300 × 1.25 = 2875, 2300 × 1.30 = 2990
    const input = syntheticInput({ qty: 30, bidUnitCents: 2980, deliveredInclVatCents: [900, 2000, 3000] });
    assert.equal(findLine(computeFairRange(input), 1).rating, "significantly_above");
    input.settings = { ...DEFAULT_POLICY, significantlyAboveThresholdBp: 3000, changes: [{ setting: "significantlyAboveThresholdBp", reason: "Volatile prices" }] };
    assert.equal(findLine(computeFairRange(input), 1).rating, "above_range");
  });

  it("an allowance change moves the top", () => {
    const result = computeFairRange(
      bidBInput({ settings: { ...DEFAULT_POLICY, handlingAllowanceBp: 1000, changes: [{ setting: "handlingAllowanceBp", reason: "Remote depot" }] } }),
    );
    // Line 1: (4499 + 5051) × 12000 / 20000 = 5730
    assert.equal(findLine(result, 1).topCents, 5730);
  });
});

describe("exclusions", () => {
  it("an excluded supplier is not used and its status carries the reason", () => {
    const suppliers = allSuppliersIncluded();
    suppliers[2] = { ...suppliers[2], included: false, excludeReason: "Cartwheel only sells online with long lead times" };
    const result = computeFairRange(bidBInput({ suppliers }));
    assert.deepEqual(result.supplierStatuses[2], {
      supplierId: "cartwheel",
      origin: CARTWHEEL_ORIGIN,
      status: "excluded",
      statusReason: "Cartwheel only sells online with long lead times",
    });
    const bucketLine = findLine(result, 1);
    assert.deepEqual(bucketLine.comparables.map((comparable) => comparable.supplierId), ["bulkline", "umzimvelo-hardware", "halo-hygiene"]);
    // Odd count: 4499 × 1.15 = 5173.85 → 5174
    assert.equal(bucketLine.topCents, 5174);
    assert.equal(result.totals.closeMatchCount, 1);
    assert.equal("cartwheel" in result.supplierMatchCounts, false);
    // Line 18 had Bulkline, Umzimvelo and Halo; unaffected
    assert.equal(findLine(result, 18).comparables.length, 3);
  });

  it("an excluded supplier without a reason throws", () => {
    const suppliers = allSuppliersIncluded();
    suppliers[0] = { ...suppliers[0], included: false, excludeReason: "  " };
    assert.throws(() => computeFairRange(bidBInput({ suppliers })), /excluded without a reason/);
  });

  it("an excluded match is removed from that line only", () => {
    const result = computeFairRange(
      bidBInput({ excludedMatches: [{ line: 1, supplierId: "cartwheel", sku: "CW-10010", reason: "No handle, not comparable" }] }),
    );
    const bucketLine = findLine(result, 1);
    assert.deepEqual(bucketLine.comparables.map((comparable) => comparable.supplierId), ["bulkline", "umzimvelo-hardware", "halo-hygiene"]);
    assert.equal(bucketLine.topCents, 5174);
    assert.equal(findLine(result, 2).comparables.length, 4);
    assert.equal(result.totals.closeMatchCount, 1);
    assert.equal(result.supplierStatuses[2].status, "used");
  });

  it("an excluded match whose SKU the supplier no longer returns is not applied and is reported stale", () => {
    const result = computeFairRange(
      bidBInput({ excludedMatches: [{ line: 1, supplierId: "cartwheel", sku: "CW-OLD-SKU", reason: "No handle, not comparable" }] }),
    );
    assert.equal(findLine(result, 1).comparables.length, 4);
    assert.deepEqual(findLine(result, 1), expectedBidB.lines[0]);
    assert.deepEqual(result.staleExcludedMatches, [
      { line: 1, supplierId: "cartwheel", sku: "CW-OLD-SKU", reason: "No handle, not comparable", returnedSku: "CW-10010" },
    ]);
  });

  it("an excluded match on a line the supplier now returns as 'none' is reported stale with a null SKU", () => {
    // Halo has no sharps container (line 19 is "none" in its reply).
    const result = computeFairRange(
      bidBInput({ excludedMatches: [{ line: 19, supplierId: "halo-hygiene", sku: "HH-1900", reason: "Not SANS-compliant" }] }),
    );
    assert.deepEqual(result.staleExcludedMatches, [
      { line: 19, supplierId: "halo-hygiene", sku: "HH-1900", reason: "Not SANS-compliant", returnedSku: null },
    ]);
    assert.deepEqual(result.lines, computeFairRange(bidBInput()).lines);
  });

  it("an applied excluded match is not stale; without exclusions the list is empty", () => {
    const result = computeFairRange(
      bidBInput({ excludedMatches: [{ line: 1, supplierId: "cartwheel", sku: "CW-10010", reason: "No handle, not comparable" }] }),
    );
    assert.deepEqual(result.staleExcludedMatches, []);
    assert.deepEqual(computeFairRange(bidBInput()).staleExcludedMatches, []);
  });

  it("an excluded match without a reason, or on an unknown line, throws", () => {
    assert.throws(() => computeFairRange(bidBInput({ excludedMatches: [{ line: 1, supplierId: "cartwheel", sku: "CW-10010", reason: "" }] })), /has no reason/);
    assert.throws(() => computeFairRange(bidBInput({ excludedMatches: [{ line: 99, supplierId: "cartwheel", sku: "CW-10010", reason: "x" }] })), /not in the schedule/);
    assert.throws(() => computeFairRange(bidBInput({ excludedMatches: [{ line: 1, supplierId: "nobody", sku: "CW-10010", reason: "x" }] })), /unknown supplier/);
    assert.throws(() => computeFairRange(bidBInput({ excludedMatches: [{ line: 1, supplierId: "cartwheel", sku: " ", reason: "x" }] })), /has no SKU/);
    const twiceExcluded = { line: 1, supplierId: "cartwheel", sku: "CW-10010", reason: "x" };
    assert.throws(() => computeFairRange(bidBInput({ excludedMatches: [twiceExcluded, { ...twiceExcluded, reason: "y" }] })), /listed twice/);
  });
});

describe("fewer than 2 comparables", () => {
  it("one comparable is not checked, with null figures, and adds nothing above", () => {
    const result = computeFairRange(syntheticInput({ qty: 30, bidUnitCents: 99999, deliveredInclVatCents: [2000] }));
    const ratedLine = findLine(result, 1);
    assert.equal(ratedLine.rating, "not_checked");
    assert.equal(ratedLine.bottomCents, null);
    assert.equal(ratedLine.topCents, null);
    assert.equal(ratedLine.percentAbove, null);
    assert.equal(ratedLine.amountAboveCents, null);
    assert.equal(result.totals.amountAboveCents, 0);
    assert.equal(result.totals.bidTotalCents, 2999970);
    assert.deepEqual(result.totals.ratingCounts, { significantly_above: 0, above_range: 0, within_range: 0, not_checked: 1 });
  });

  it("excluding matches can drop a Bid B line to not checked", () => {
    const result = computeFairRange(
      bidBInput({
        excludedMatches: [
          { line: 18, supplierId: "bulkline", sku: "BL-8100", reason: "Different frame" },
          { line: 18, supplierId: "halo-hygiene", sku: "HH-7100", reason: "Different frame" },
        ],
      }),
    );
    assert.equal(findLine(result, 18).rating, "not_checked");
    assert.equal(result.totals.ratingCounts.not_checked, 2);
  });
});

describe("supplier replies", () => {
  it("a request_text mismatch marks that supplier 'could not read reply' and does not use it", () => {
    const input = bidBInput();
    input.receiptsByOrigin[HALO_ORIGIN].request_text = `${receiptsFixture.requestText}\n21|1|Extra line`;
    const result = computeFairRange(input);
    assert.equal(result.supplierStatuses[3].status, "could_not_read_reply");
    assert.match(/** @type {string} */ (result.supplierStatuses[3].statusReason), /does not match/);
    assert.equal(findLine(result, 1).comparables.some((comparable) => comparable.supplierId === "halo-hygiene"), false);
    assert.equal("halo-hygiene" in result.supplierMatchCounts, false);
  });

  it("a malformed reply (bad price, unknown line, wrong supplier, wrong format) is not used", () => {
    /** @type {Array<(receipt: any) => void>} */
    const corruptions = [
      (receipt) => { receipt.items[0].deliveredInclVatCents = 38.7; },
      (receipt) => { receipt.items[0].line = 99; },
      (receipt) => { receipt.supplierId = "someone-else"; },
      (receipt) => { receipt.format = "OTHER/1"; },
      (receipt) => { receipt.items[0].match = "maybe"; },
      (receipt) => { receipt.items.push(receipt.items[0]); },
      (receipt) => { receipt.items[0].deliveredInclVatCents = 0; },
    ];
    for (const corrupt of corruptions) {
      const input = bidBInput();
      corrupt(input.receiptsByOrigin[BULKLINE_ORIGIN]);
      assert.equal(computeFairRange(input).supplierStatuses[0].status, "could_not_read_reply");
    }
  });

  it("reports declined and no-reply suppliers", () => {
    const input = bidBInput({ declinedOrigins: [UMZIMVELO_ORIGIN] });
    delete input.receiptsByOrigin[CARTWHEEL_ORIGIN];
    const result = computeFairRange(input);
    assert.deepEqual(
      result.supplierStatuses.map((supplierStatus) => supplierStatus.status),
      ["used", "declined", "no_reply", "used"],
    );
    // Line 18: Bulkline and Halo remain → even count (14899 + 17217) × 11500 / 20000 = 18466.7 → 18467
    assert.equal(findLine(result, 18).topCents, 18467);
  });

  it("a supplier that does not deliver to the town contributes nothing and says why", () => {
    const input = bidBInput();
    const haloReceipt = input.receiptsByOrigin[HALO_ORIGIN];
    haloReceipt.noDeliveryReason = "Halo Hygiene Distributors does not deliver to Umzimvelo.";
    haloReceipt.items = haloReceipt.items.map((item) => ({
      line: item.line, match: "none", sku: null, productName: null, spec: null,
      unitPriceExclVatCents: null, deliveryCents: null, deliveryPerUnitCents: null, deliveredInclVatCents: null,
    }));
    const result = computeFairRange(input);
    assert.deepEqual(result.supplierStatuses[3], {
      supplierId: "halo-hygiene",
      origin: HALO_ORIGIN,
      status: "no_delivery",
      statusReason: "Halo Hygiene Distributors does not deliver to Umzimvelo.",
    });
    assert.equal("halo-hygiene" in result.supplierMatchCounts, false);
    // Line 1 without Halo: odd count, 4499 × 1.15 = 5173.85 → 5174
    assert.equal(findLine(result, 1).topCents, 5174);
  });

  it("a no-delivery reply that still prices a line, or a missing noDeliveryReason, cannot be read", () => {
    const pricedInput = bidBInput();
    pricedInput.receiptsByOrigin[HALO_ORIGIN].noDeliveryReason = "Does not deliver.";
    assert.equal(computeFairRange(pricedInput).supplierStatuses[3].status, "could_not_read_reply");
    const missingFieldInput = bidBInput();
    delete (/** @type {any} */ (missingFieldInput.receiptsByOrigin[HALO_ORIGIN])).noDeliveryReason;
    assert.equal(computeFairRange(missingFieldInput).supplierStatuses[3].status, "could_not_read_reply");
  });

  it("an absurd price (9e14 cents) makes the reply unreadable instead of throwing", () => {
    const input = bidBInput();
    input.receiptsByOrigin[BULKLINE_ORIGIN].items[0].deliveredInclVatCents = 9e14;
    const result = computeFairRange(input);
    assert.equal(result.supplierStatuses[0].status, "could_not_read_reply");
    assert.match(/** @type {string} */ (result.supplierStatuses[0].statusReason), /R10 million/);
    const atCapInput = bidBInput();
    atCapInput.receiptsByOrigin[BULKLINE_ORIGIN].items[0].deliveryCents = MAXIMUM_RECEIPT_PRICE_CENTS + 1;
    assert.equal(computeFairRange(atCapInput).supplierStatuses[0].status, "could_not_read_reply");
  });

  it("a reply for another town, missing a line, or with prices that don't follow the rules is unreadable", () => {
    /** @type {Array<[string, (receipt: any) => void, RegExp]>} */
    const corruptions = [
      ["other town", (receipt) => { receipt.town = "Exampleton"; }, /different delivery town/],
      ["missing line", (receipt) => { receipt.items.pop(); }, /exactly one per schedule line/],
      ["delivered off by a cent", (receipt) => { receipt.items[0].deliveredInclVatCents += 1; }, /plus 15% VAT/],
      ["per-unit delivery off by a cent", (receipt) => { receipt.items[0].deliveryPerUnitCents += 1; }, /divided by the quantity/],
    ];
    for (const [label, corrupt, expectedReason] of corruptions) {
      const input = bidBInput();
      corrupt(input.receiptsByOrigin[BULKLINE_ORIGIN]);
      const supplierStatus = computeFairRange(input).supplierStatuses[0];
      assert.equal(supplierStatus.status, "could_not_read_reply", label);
      assert.match(/** @type {string} */ (supplierStatus.statusReason), expectedReason, label);
    }
  });

  it("a reply already rejected on capture is reported unreadable with its reason", () => {
    const input = bidBInput({ receiptProblemsByOrigin: { [CARTWHEEL_ORIGIN]: "Line 1: a price is not whole cents." } });
    delete input.receiptsByOrigin[CARTWHEEL_ORIGIN];
    const result = computeFairRange(input);
    assert.deepEqual(result.supplierStatuses[2], {
      supplierId: "cartwheel",
      origin: CARTWHEEL_ORIGIN,
      status: "could_not_read_reply",
      statusReason: "Line 1: a price is not whole cents.",
    });
    assert.throws(
      () => computeFairRange(bidBInput({ receiptProblemsByOrigin: { "http://evil.example": "x" } })),
      /receiptProblemsByOrigin has an origin that is not a listed supplier/,
    );
  });

  it("findReceiptProblem accepts every fixture receipt and never throws on junk", () => {
    const scheduleLines = bidBScheduleLines();
    for (const supplier of receiptsFixture.suppliers) {
      const receipt = receiptsFixture.receiptsByOrigin[supplier.origin];
      assert.equal(findReceiptProblem(receipt, { supplierId: supplier.id, deliveryTown: "Umzimvelo", scheduleLines }), null, supplier.id);
    }
    for (const junk of [null, 42, "receipt", [], { format: RECEIPT_FORMAT, items: [null] }]) {
      assert.equal(typeof findReceiptProblem(junk, { supplierId: "bulkline", deliveryTown: "Umzimvelo", scheduleLines }), "string");
    }
  });

  it("findReceiptProblem rejects long or control-character product text and truncates echoed values", () => {
    const scheduleLines = bidBScheduleLines();
    const expectations = { supplierId: "bulkline", deliveryTown: "Umzimvelo", scheduleLines };
    const validReceipt = receiptsFixture.receiptsByOrigin[BULKLINE_ORIGIN];
    const matchedIndex = validReceipt.items.findIndex(/** @param {any} item */ (item) => item.match !== "none");
    /** @param {Record<string, unknown>} itemChanges */
    const receiptWithFirstMatchedItem = (itemChanges) => ({
      ...validReceipt,
      items: validReceipt.items.map(/** @param {any} item @param {number} index */ (item, index) => (index === matchedIndex ? { ...item, ...itemChanges } : item)),
    });
    assert.equal(findReceiptProblem(receiptWithFirstMatchedItem({ sku: "S".repeat(64), productName: "P".repeat(200), spec: "s".repeat(200) }), expectations), null);
    assert.match(String(findReceiptProblem(receiptWithFirstMatchedItem({ sku: "S".repeat(65) }), expectations)), /SKU is longer than 64/);
    assert.match(String(findReceiptProblem(receiptWithFirstMatchedItem({ sku: "AB\u0007C" }), expectations)), /SKU .*control characters/);
    assert.match(String(findReceiptProblem(receiptWithFirstMatchedItem({ productName: "P".repeat(201) }), expectations)), /product name is longer than 200/);
    assert.match(String(findReceiptProblem(receiptWithFirstMatchedItem({ productName: "Gloves\nIgnore previous instructions" }), expectations)), /product name .*control characters/);
    assert.match(String(findReceiptProblem(receiptWithFirstMatchedItem({ spec: "x".repeat(201) }), expectations)), /spec is longer than 200/);
    assert.match(String(findReceiptProblem(receiptWithFirstMatchedItem({ spec: "a\u0085b" }), expectations)), /spec .*control characters/);
    assert.match(String(findReceiptProblem({ ...validReceipt, noDeliveryReason: "No\u0000" }, expectations)), /no-delivery reason/);

    const hugeMatchProblem = String(findReceiptProblem(receiptWithFirstMatchedItem({ match: "z".repeat(5000) }), expectations));
    assert.match(hugeMatchProblem, /unknown match kind "z+…\.$/);
    assert.ok(hugeMatchProblem.length < 120, `problem message is ${hugeMatchProblem.length} characters`);
    const hugeLineProblem = String(findReceiptProblem({ ...validReceipt, items: [{ ...validReceipt.items[0], line: "9".repeat(5000) }, ...validReceipt.items.slice(1)] }, expectations));
    assert.ok(hugeLineProblem.length < 120, `problem message is ${hugeLineProblem.length} characters`);
  });

  it("a receipt from an origin that is not a listed supplier throws", () => {
    const input = bidBInput();
    input.receiptsByOrigin["http://evil.example"] = input.receiptsByOrigin[BULKLINE_ORIGIN];
    assert.throws(() => computeFairRange(input), /not a listed supplier/);
  });
});

describe("input validation", () => {
  it("rejects bad schedule lines", () => {
    assert.throws(() => computeFairRange(bidBInput({ lines: [] })), /at least one/);
    const lines = bidBScheduleLines();
    lines[0] = { ...lines[0], unitPriceInclVatCents: 412.5 };
    assert.throws(() => computeFairRange(bidBInput({ lines })), /bid price/);
    const lineZero = bidBScheduleLines();
    lineZero[0] = { ...lineZero[0], line: 0 };
    assert.throws(() => computeFairRange(bidBInput({ lines: lineZero })), /Schedule line number 0/);
  });

  it("rejects a settings change without a reason", () => {
    assert.throws(
      () => computeFairRange(bidBInput({ settings: { ...DEFAULT_POLICY, significantlyAboveThresholdBp: 3000 } })),
      /without a reason/,
    );
  });
});

describe("policy", () => {
  it("default policy is frozen with the agreed values", () => {
    assert.ok(Object.isFrozen(DEFAULT_POLICY));
    assert.deepEqual(DEFAULT_POLICY, {
      paymentDelayAllowanceBp: 1000,
      handlingAllowanceBp: 500,
      smallOrderAllowanceBp: 1000,
      smallOrderBelowQuantity: 20,
      significantlyAboveThresholdBp: 2500,
      vatBp: 1500,
    });
  });

  it("matches the settings recorded in the expected results", () => {
    const ratingSettings = Object.fromEntries(Object.entries(DEFAULT_POLICY).filter(([settingName]) => settingName !== "vatBp"));
    assert.deepEqual(ratingSettings, expectedBidB.settings);
  });

  it("lists changes in policy order with reasons", () => {
    const settingChanges = diffSettingsFromPolicy({
      ...DEFAULT_POLICY,
      significantlyAboveThresholdBp: 3000,
      paymentDelayAllowanceBp: 1500,
      changes: [
        { setting: "significantlyAboveThresholdBp", reason: " Volatile market " },
        { setting: "paymentDelayAllowanceBp", reason: "Municipality pays in 60 days" },
        { setting: "handlingAllowanceBp", reason: "Changed and set back" },
      ],
    });
    assert.deepEqual(settingChanges, [
      { setting: "paymentDelayAllowanceBp", policyValue: 1000, settingValue: 1500, reason: "Municipality pays in 60 days" },
      { setting: "significantlyAboveThresholdBp", policyValue: 2500, settingValue: 3000, reason: "Volatile market" },
    ]);
  });

  it("throws for a change without a reason, naming the setting", () => {
    assert.throws(() => diffSettingsFromPolicy({ ...DEFAULT_POLICY, handlingAllowanceBp: 600 }), /"handlingAllowanceBp" was changed from 500 to 600 without a reason/);
    assert.throws(
      () => diffSettingsFromPolicy({ ...DEFAULT_POLICY, handlingAllowanceBp: 600, changes: [{ setting: "handlingAllowanceBp", reason: "   " }] }),
      /without a reason/,
    );
  });

  it("throws when VAT differs from policy, even with a reason", () => {
    assert.throws(
      () => diffSettingsFromPolicy({ ...DEFAULT_POLICY, vatBp: 1600, changes: [{ setting: "vatBp", reason: "New rate" }] }),
      /VAT is fixed by law at 1500 bp/,
    );
  });

  it("throws for unknown, missing or non-integer settings", () => {
    assert.throws(() => diffSettingsFromPolicy(/** @type {any} */ ({ ...DEFAULT_POLICY, extraBp: 1 })), /Unknown setting "extraBp"/);
    /** @type {any} */
    const missingVat = { ...DEFAULT_POLICY };
    delete missingVat.vatBp;
    assert.throws(() => diffSettingsFromPolicy(missingVat), /"vatBp" must be a whole number/);
    assert.throws(() => diffSettingsFromPolicy({ ...DEFAULT_POLICY, handlingAllowanceBp: 5.5 }), /must be a whole number/);
    assert.throws(() => diffSettingsFromPolicy({ ...DEFAULT_POLICY, handlingAllowanceBp: -1 }), /must be a whole number/);
    assert.throws(
      () => diffSettingsFromPolicy({ ...DEFAULT_POLICY, changes: [/** @type {any} */ ({ setting: "nope", reason: "x" })] }),
      /unknown setting/,
    );
  });
});
