// @ts-check
/**
 * Fair-range engine: rates every schedule line against the delivered prices that market
 * suppliers returned (their `quote_items` receipts). Pure, deterministic, integer cents and
 * basis points, half-up rounding. Rules: docs/plans/tenderlens-v1.md "Money and rules".
 * Inputs use the canonical shapes shared with state.js and fingerprint.js (schedule line
 * `{line, description, quantity, unit, unitPriceInclVatCents}`, the state's Supplier, the
 * check record's excluded match). Output field names match `data/expected/*.json`
 * (`qty`, `bidUnitCents`, `supplierId`) so the golden test can compare directly.
 */

import { diffSettingsFromPolicy } from "./policy.js";

// Local copies of shared/request-format.js REQUEST_FORMAT_HEADER and shared/quote-engine.js
// roundHalfUp: copy-assets puts only request-format.js into the TenderLens site, and only
// into the generated (gitignored) sites/tenderlens/shared/, so source imports would break the
// unit tests and typecheck. fair-range.test.mjs asserts both copies agree with shared/.
export const RECEIPT_FORMAT = "TENDERLENS-QUOTE/1";

/**
 * Highest price (cents) accepted in a supplier reply: R10 million, ten times the highest bid
 * unit price a schedule may hold. Keeps every product in the maths far below 2^53, so an
 * absurd reply is "couldn't read reply" instead of an overflow error.
 */
export const MAXIMUM_RECEIPT_PRICE_CENTS = 1_000_000_000;

const VAT_INCLUSIVE_PERCENT = 115;

const BASIS_POINTS_PER_WHOLE = 10000;
const MINIMUM_COMPARABLE_COUNT = 2;
const COMPARABLE_MATCH_KINDS = ["exact", "close"];
const RECEIPT_MATCH_KINDS = ["exact", "close", "none"];

/** @typedef {import("./policy.js").Settings} Settings */
/** @typedef {import("./policy.js").SettingChange} SettingChange */
/** @typedef {"within_range" | "above_range" | "significantly_above" | "not_checked"} LineRating */
/** @typedef {"used" | "declined" | "excluded" | "could_not_read_reply" | "no_reply" | "no_delivery"} SupplierStatusName */

/**
 * Canonical schedule line `{line, description, quantity, unit, unitPriceInclVatCents}`
 * (bid unit price in cents, VAT-inclusive and delivered).
 * @typedef {import("./fingerprint.js").ScheduleLine} ScheduleLine
 */

/**
 * A market supplier as the state store holds it; `excludeReason` is required when
 * `included` is false. State's Supplier objects can be passed as they are.
 * @typedef {Pick<import("./state.js").Supplier, "id" | "name" | "origin" | "included" | "excludeReason">} SupplierEntry
 */

/**
 * A comparable the committee removed from one line: `{line, supplierId, sku, reason}`.
 * @typedef {import("./fingerprint.js").ExcludedMatch} ExcludedMatch
 */

/**
 * @typedef {object} ReceiptItem
 * @property {number} line
 * @property {"exact" | "close" | "none"} match
 * @property {string | null} sku
 * @property {string | null} productName
 * @property {string | null} spec
 * @property {number | null} unitPriceExclVatCents
 * @property {number | null} deliveryCents
 * @property {number | null} deliveryPerUnitCents
 * @property {number | null} deliveredInclVatCents
 */

/**
 * @typedef {object} Receipt
 * @property {string} format
 * @property {string} supplierId
 * @property {string} town
 * @property {string} request_text
 * @property {string | null} noDeliveryReason null when the supplier delivers to the town; otherwise
 *   why not, and every item is match "none"
 * @property {ReceiptItem[]} items
 */

/**
 * @typedef {object} Comparable
 * @property {string} supplierId
 * @property {string} sku
 * @property {string} productName
 * @property {"exact" | "close"} match
 * @property {number} unitPriceExclVatCents
 * @property {number} deliveryCents
 * @property {number} deliveryPerUnitCents
 * @property {number} deliveredInclVatCents
 */

/**
 * @typedef {object} RatedLine
 * @property {number} line
 * @property {string} description
 * @property {string} unit
 * @property {number} qty
 * @property {number} bidUnitCents
 * @property {Comparable[]} comparables in supplier order
 * @property {number | null} bottomCents
 * @property {number | null} topCents
 * @property {LineRating} rating
 * @property {number | null} percentAbove null when within range or not checked
 * @property {number | null} amountAboveCents 0 when within range, null when not checked
 */

/**
 * @typedef {object} SupplierStatus
 * @property {string} supplierId
 * @property {string} origin
 * @property {SupplierStatusName} status
 * @property {string | null} statusReason exclusion reason, no-delivery reason, or why the reply could not be read
 */

/**
 * @typedef {object} FairRangeTotals
 * @property {number} bidTotalCents
 * @property {number} amountAboveCents
 * @property {number} amountAbovePercentOfBidTotal
 * @property {number} linesAboveRange
 * @property {Record<LineRating, number>} ratingCounts
 * @property {number} closeMatchCount close matches among the comparables used
 */

/**
 * An excluded match that no longer applies because the supplier's reply for that line now
 * names a different product (`returnedSku`), or no product (`returnedSku` null). The
 * supplier's current product stays in the range; the UI shows these so the committee can
 * review them.
 * @typedef {ExcludedMatch & { returnedSku: string | null }} StaleExcludedMatch
 */

/**
 * @typedef {object} FairRangeResult
 * @property {RatedLine[]} lines
 * @property {FairRangeTotals} totals
 * @property {Record<string, number>} supplierMatchCounts exact + close matches per used supplier
 * @property {SupplierStatus[]} supplierStatuses in supplier order
 * @property {SettingChange[]} settingsChanges settings that differ from the policy, with reasons
 * @property {StaleExcludedMatch[]} staleExcludedMatches excluded matches not applied because the
 *   used supplier's reply for that line has another SKU or none; always present (empty when none).
 *   Not part of `data/expected/*.json`, which holds no exclusions.
 */

/**
 * Divides and rounds half up. Both operands must be non-negative safe integers (all
 * TenderLens amounts are); BigInt keeps intermediate products exact.
 *
 * @param {number} numerator
 * @param {number} denominator
 * @returns {number}
 */
export function roundHalfUpDivide(numerator, denominator) {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new Error(`roundHalfUpDivide needs a non-negative whole numerator, got ${numerator}.`);
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new Error(`roundHalfUpDivide needs a positive whole denominator, got ${denominator}.`);
  }
  const bigNumerator = BigInt(numerator);
  const bigDenominator = BigInt(denominator);
  return Number((2n * bigNumerator + bigDenominator) / (2n * bigDenominator));
}

/**
 * A line's percentAbove as display text, without the sign: 12 → "12%". A bid above the top
 * by less than half a percent rounds to 0, which would read as "not above"; it shows "<1%".
 * Display only: the stored percentAbove (results, check record, fingerprint) stays 0.
 *
 * @param {number} percentAbove
 * @returns {string}
 */
export function formatPercentAboveTopOfRange(percentAbove) {
  if (!Number.isSafeInteger(percentAbove) || percentAbove < 0) {
    throw new Error(`formatPercentAboveTopOfRange needs a non-negative whole percent, got ${percentAbove}.`);
  }
  return percentAbove === 0 ? "<1%" : `${percentAbove}%`;
}

/**
 * The amount above the fair range as a share of the bid total, as display text: 3 → "3%".
 * A non-zero amount under half a percent of the bid total rounds to 0, which would read as
 * "nothing above"; it shows "<1%". Nothing above at all stays "0%". Display only: the stored
 * amountAbovePercentOfBidTotal (results, check record, fingerprint) is unchanged.
 *
 * @param {Pick<FairRangeTotals, 'amountAboveCents' | 'amountAbovePercentOfBidTotal'>} totals
 * @returns {string}
 */
export function formatAmountAbovePercentOfBidTotal({ amountAboveCents, amountAbovePercentOfBidTotal }) {
  if (!isNonNegativeSafeInteger(amountAboveCents) || !isNonNegativeSafeInteger(amountAbovePercentOfBidTotal)) {
    throw new Error(
      `formatAmountAbovePercentOfBidTotal needs whole non-negative totals, got ${amountAboveCents} cents and ${amountAbovePercentOfBidTotal}%.`,
    );
  }
  return amountAbovePercentOfBidTotal === 0 && amountAboveCents > 0 ? "<1%" : `${amountAbovePercentOfBidTotal}%`;
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isNonNegativeSafeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyText(value) {
  return typeof value === "string" && value.trim() !== "";
}

/** Longest SKU, and longest product name or spec, accepted in a supplier reply. */
export const MAXIMUM_RECEIPT_SKU_LENGTH = 64;
export const MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH = 200;
/** Longest supplier value echoed back inside a problem message. */
const MAXIMUM_ECHOED_VALUE_LENGTH = 40;
// eslint-disable-next-line no-control-regex -- the point is to find control characters.
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Receipt text (product name, SKU, spec, no-delivery reason): non-empty, short, no control
 * characters, so a reply can't flood or break the page and the check record.
 * @param {unknown} value
 * @param {number} maximumLength
 * @returns {boolean}
 */
function isAcceptableReceiptText(value, maximumLength) {
  return isNonEmptyText(value) && value.length <= maximumLength && !CONTROL_CHARACTER_PATTERN.test(value);
}

/**
 * A supplier-sent value as short JSON for a problem message.
 * @param {unknown} value
 * @returns {string}
 */
function describeEchoedValue(value) {
  const asJson = JSON.stringify(value) ?? String(value);
  return asJson.length <= MAXIMUM_ECHOED_VALUE_LENGTH ? asJson : `${asJson.slice(0, MAXIMUM_ECHOED_VALUE_LENGTH)}…`;
}

/** @param {ScheduleLine[]} lines */
function validateScheduleLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error("computeFairRange needs at least one schedule line.");
  }
  const seenLineNumbers = new Set();
  for (const scheduleLine of lines) {
    if (!isNonNegativeSafeInteger(scheduleLine?.line) || scheduleLine.line === 0 || seenLineNumbers.has(scheduleLine.line)) {
      throw new Error(`Schedule line number ${JSON.stringify(scheduleLine?.line)} is missing, invalid or repeated.`);
    }
    seenLineNumbers.add(scheduleLine.line);
    if (!isNonNegativeSafeInteger(scheduleLine.quantity) || scheduleLine.quantity === 0) {
      throw new Error(`Schedule line ${scheduleLine.line}: quantity must be a positive whole number.`);
    }
    if (!isNonNegativeSafeInteger(scheduleLine.unitPriceInclVatCents)) {
      throw new Error(`Schedule line ${scheduleLine.line}: bid price must be whole cents of 0 or more.`);
    }
  }
}

/** @param {SupplierEntry[]} suppliers */
function validateSuppliers(suppliers) {
  if (!Array.isArray(suppliers)) throw new Error("computeFairRange needs a suppliers list.");
  const seenSupplierIds = new Set();
  const seenOrigins = new Set();
  for (const supplier of suppliers) {
    if (!isNonEmptyText(supplier?.id) || seenSupplierIds.has(supplier.id)) {
      throw new Error(`Supplier id ${JSON.stringify(supplier?.id)} is missing or repeated.`);
    }
    if (!isNonEmptyText(supplier.origin) || seenOrigins.has(supplier.origin)) {
      throw new Error(`Supplier "${supplier.id}": origin is missing or repeated.`);
    }
    seenSupplierIds.add(supplier.id);
    seenOrigins.add(supplier.origin);
    if (typeof supplier.included !== "boolean") {
      throw new Error(`Supplier "${supplier.id}": included must be true or false.`);
    }
    if (!supplier.included && !isNonEmptyText(supplier.excludeReason)) {
      throw new Error(`Supplier "${supplier.id}" is excluded without a reason. Add a reason for the exclusion.`);
    }
  }
}

/**
 * @param {ExcludedMatch[]} excludedMatches
 * @param {Set<number>} scheduleLineNumbers
 * @param {Set<string>} supplierIds
 */
function validateExcludedMatches(excludedMatches, scheduleLineNumbers, supplierIds) {
  if (!Array.isArray(excludedMatches)) throw new Error("excludedMatches must be a list.");
  const seenLineAndSupplierKeys = new Set();
  for (const excludedMatch of excludedMatches) {
    const label = `Excluded match (line ${JSON.stringify(excludedMatch?.line)}, supplier ${JSON.stringify(excludedMatch?.supplierId)})`;
    if (!scheduleLineNumbers.has(excludedMatch?.line)) throw new Error(`${label} names a line that is not in the schedule.`);
    if (!supplierIds.has(excludedMatch.supplierId)) throw new Error(`${label} names an unknown supplier.`);
    if (!isNonEmptyText(excludedMatch.sku)) throw new Error(`${label} has no SKU. Name the excluded product.`);
    const lineAndSupplierKey = `${excludedMatch.line}|${excludedMatch.supplierId}`;
    if (seenLineAndSupplierKeys.has(lineAndSupplierKey)) throw new Error(`${label} is listed twice.`);
    seenLineAndSupplierKeys.add(lineAndSupplierKey);
    if (!isNonEmptyText(excludedMatch.reason)) throw new Error(`${label} has no reason. Add a reason for the exclusion.`);
  }
}

/**
 * @param {Record<string, unknown>} valuesByOrigin
 * @param {string} inputName
 * @param {Set<string>} supplierOrigins
 */
function validateKeyedBySupplierOrigin(valuesByOrigin, inputName, supplierOrigins) {
  if (valuesByOrigin === null || typeof valuesByOrigin !== "object") {
    throw new Error(`${inputName} must be an object keyed by supplier origin.`);
  }
  for (const origin of Object.keys(valuesByOrigin)) {
    if (!supplierOrigins.has(origin)) throw new Error(`${inputName} has an origin that is not a listed supplier: ${origin}.`);
  }
}

/** @param {unknown} price */
function isAcceptedReceiptPrice(price) {
  return isNonNegativeSafeInteger(price) && price <= MAXIMUM_RECEIPT_PRICE_CENTS;
}

/**
 * @typedef {object} ReceiptExpectations
 * @property {string} supplierId the supplier whose site was asked
 * @property {string} deliveryTown the town the request named
 * @property {ScheduleLine[]} scheduleLines the lines the request listed (one reply item each)
 */

/**
 * The one receipt validator (used by computeFairRange and state.recordReceipt): why a
 * supplier reply can't be used, or null when it can. A reply is external input, so anything
 * unexpected makes the whole reply unusable rather than partly trusted; it never throws.
 * Checks format, supplier, town, exactly one item per schedule line, whole-cent prices up
 * to MAXIMUM_RECEIPT_PRICE_CENTS, and that the per-unit delivery and delivered price follow
 * the published rules. Whether `request_text` equals the text sent is checked by
 * computeFairRange, which knows that text.
 *
 * @param {unknown} receipt
 * @param {ReceiptExpectations} expectations
 * @returns {string | null}
 */
export function findReceiptProblem(receipt, { supplierId, deliveryTown, scheduleLines }) {
  if (receipt === null || typeof receipt !== "object") return "The reply is not a receipt object.";
  const candidate = /** @type {Record<string, any>} */ (receipt);
  if (candidate.format !== RECEIPT_FORMAT) return `The reply format is not ${RECEIPT_FORMAT}.`;
  if (candidate.supplierId !== supplierId) return "The reply names a different supplier.";
  if (typeof candidate.request_text !== "string") return "The reply does not say which request it answered.";
  if (candidate.town !== deliveryTown) return "The reply is for a different delivery town.";
  if (candidate.noDeliveryReason !== null && !isAcceptableReceiptText(candidate.noDeliveryReason, MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH)) {
    return `The reply's no-delivery reason must be null or text of at most ${MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH} characters without control characters.`;
  }
  if (!Array.isArray(candidate.items)) return "The reply has no item list.";
  const quantityByLineNumber = new Map(scheduleLines.map((scheduleLine) => [scheduleLine.line, scheduleLine.quantity]));
  if (candidate.items.length !== quantityByLineNumber.size) {
    return `The reply has ${candidate.items.length} items; it needs exactly one per schedule line (${quantityByLineNumber.size}).`;
  }
  const seenLineNumbers = new Set();
  for (const item of candidate.items) {
    const quantity = quantityByLineNumber.get(item?.line);
    if (quantity === undefined || seenLineNumbers.has(item.line)) {
      return `The reply has an unknown or repeated line ${describeEchoedValue(item?.line)}.`;
    }
    seenLineNumbers.add(item.line);
    if (!RECEIPT_MATCH_KINDS.includes(item.match)) return `Line ${item.line}: unknown match kind ${describeEchoedValue(item.match)}.`;
    if (item.match === "none") continue;
    if (candidate.noDeliveryReason !== null) return `Line ${item.line}: priced although the supplier does not deliver to the town.`;
    if (!isNonEmptyText(item.sku) || !isNonEmptyText(item.productName)) return `Line ${item.line}: the product is not named.`;
    if (!isAcceptableReceiptText(item.sku, MAXIMUM_RECEIPT_SKU_LENGTH)) {
      return `Line ${item.line}: the SKU is longer than ${MAXIMUM_RECEIPT_SKU_LENGTH} characters or has control characters.`;
    }
    if (!isAcceptableReceiptText(item.productName, MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH)) {
      return `Line ${item.line}: the product name is longer than ${MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH} characters or has control characters.`;
    }
    if (item.spec !== null && item.spec !== undefined && item.spec !== "" && !isAcceptableReceiptText(item.spec, MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH)) {
      return `Line ${item.line}: the spec is longer than ${MAXIMUM_RECEIPT_PRODUCT_TEXT_LENGTH} characters or has control characters.`;
    }
    const prices = [item.unitPriceExclVatCents, item.deliveryCents, item.deliveryPerUnitCents, item.deliveredInclVatCents];
    if (!prices.every(isAcceptedReceiptPrice)) return `Line ${item.line}: a price is not whole cents between 0 and R10 million.`;
    // A zero delivered price would make the top of the range 0 and every bid look infinitely high.
    if (item.deliveredInclVatCents === 0) return `Line ${item.line}: the delivered price is zero.`;
    if (item.deliveryPerUnitCents !== roundHalfUpDivide(item.deliveryCents, quantity)) {
      return `Line ${item.line}: the delivery per unit does not equal the delivery charge divided by the quantity.`;
    }
    const expectedDeliveredCents = roundHalfUpDivide((item.unitPriceExclVatCents + item.deliveryPerUnitCents) * VAT_INCLUSIVE_PERCENT, 100);
    if (item.deliveredInclVatCents !== expectedDeliveredCents) {
      return `Line ${item.line}: the delivered price does not equal (unit price + delivery per unit) plus 15% VAT.`;
    }
  }
  return null;
}

/**
 * @param {SupplierEntry} supplier
 * @param {Record<string, Receipt>} receiptsByOrigin
 * @param {Record<string, string>} receiptProblemsByOrigin
 * @param {Set<string>} declinedOrigins
 * @param {string} expectedRequestText
 * @param {Omit<ReceiptExpectations, "supplierId">} receiptExpectations
 * @returns {SupplierStatus}
 */
function determineSupplierStatus(supplier, receiptsByOrigin, receiptProblemsByOrigin, declinedOrigins, expectedRequestText, receiptExpectations) {
  const { id: supplierId, origin } = supplier;
  if (!supplier.included) {
    return { supplierId, origin, status: "excluded", statusReason: /** @type {string} */ (supplier.excludeReason).trim() };
  }
  if (declinedOrigins.has(origin)) return { supplierId, origin, status: "declined", statusReason: null };
  if (Object.hasOwn(receiptProblemsByOrigin, origin)) {
    return { supplierId, origin, status: "could_not_read_reply", statusReason: receiptProblemsByOrigin[origin] };
  }
  if (!Object.hasOwn(receiptsByOrigin, origin)) return { supplierId, origin, status: "no_reply", statusReason: null };
  const receipt = receiptsByOrigin[origin];
  const receiptProblem =
    findReceiptProblem(receipt, { supplierId, ...receiptExpectations }) ??
    (receipt.request_text === expectedRequestText ? null : "The request the supplier answered does not match the request TenderLens sent.");
  if (receiptProblem !== null) return { supplierId, origin, status: "could_not_read_reply", statusReason: receiptProblem };
  if (receipt.noDeliveryReason !== null) return { supplierId, origin, status: "no_delivery", statusReason: receipt.noDeliveryReason.trim() };
  return { supplierId, origin, status: "used", statusReason: null };
}

/**
 * Top of the fair range: the median delivered price plus the allowance, from the
 * unrounded median, rounded once.
 *
 * @param {number[]} sortedDeliveredCents ascending, at least one value
 * @param {number} allowanceBp
 */
function computeTopCents(sortedDeliveredCents, allowanceBp) {
  const upliftedBasisPoints = BASIS_POINTS_PER_WHOLE + allowanceBp;
  const middleIndex = Math.floor(sortedDeliveredCents.length / 2);
  if (sortedDeliveredCents.length % 2 === 1) {
    return roundHalfUpDivide(sortedDeliveredCents[middleIndex] * upliftedBasisPoints, BASIS_POINTS_PER_WHOLE);
  }
  const middlePairSum = sortedDeliveredCents[middleIndex - 1] + sortedDeliveredCents[middleIndex];
  return roundHalfUpDivide(middlePairSum * upliftedBasisPoints, 2 * BASIS_POINTS_PER_WHOLE);
}

/**
 * @param {number} bidUnitCents
 * @param {number} topCents
 * @param {number} significantlyAboveThresholdBp
 * @returns {LineRating}
 */
function rateBid(bidUnitCents, topCents, significantlyAboveThresholdBp) {
  if (bidUnitCents <= topCents) return "within_range";
  // bid <= top × (1 + threshold), compared exactly by multiplying both sides by 10000.
  const scaledBid = BigInt(bidUnitCents) * BigInt(BASIS_POINTS_PER_WHOLE);
  const scaledThreshold = BigInt(topCents) * BigInt(BASIS_POINTS_PER_WHOLE + significantlyAboveThresholdBp);
  return scaledBid <= scaledThreshold ? "above_range" : "significantly_above";
}

/**
 * @param {ScheduleLine} scheduleLine
 * @param {Comparable[]} comparables
 * @param {Settings} settings
 * @returns {RatedLine}
 */
function rateLine(scheduleLine, comparables, settings) {
  const { line, description, unit, quantity: qty, unitPriceInclVatCents: bidUnitCents } = scheduleLine;
  const lineBase = { line, description, unit, qty, bidUnitCents, comparables };
  if (comparables.length < MINIMUM_COMPARABLE_COUNT) {
    return { ...lineBase, bottomCents: null, topCents: null, rating: "not_checked", percentAbove: null, amountAboveCents: null };
  }
  const sortedDeliveredCents = comparables.map((comparable) => comparable.deliveredInclVatCents).sort((a, b) => a - b);
  const isSmallOrder = qty < settings.smallOrderBelowQuantity;
  const allowanceBp =
    settings.paymentDelayAllowanceBp + settings.handlingAllowanceBp + (isSmallOrder ? settings.smallOrderAllowanceBp : 0);
  const topCents = computeTopCents(sortedDeliveredCents, allowanceBp);
  const rating = rateBid(bidUnitCents, topCents, settings.significantlyAboveThresholdBp);
  const isAboveTop = rating !== "within_range";
  return {
    ...lineBase,
    bottomCents: sortedDeliveredCents[0],
    topCents,
    rating,
    percentAbove: isAboveTop ? roundHalfUpDivide((bidUnitCents - topCents) * 100, topCents) : null,
    amountAboveCents: isAboveTop ? (bidUnitCents - topCents) * qty : 0,
  };
}

/** @param {RatedLine[]} ratedLines @returns {FairRangeTotals} */
function computeTotals(ratedLines) {
  /** @type {Record<LineRating, number>} */
  const ratingCounts = { significantly_above: 0, above_range: 0, within_range: 0, not_checked: 0 };
  let bidTotalCents = 0;
  let amountAboveCents = 0;
  let closeMatchCount = 0;
  for (const ratedLine of ratedLines) {
    ratingCounts[ratedLine.rating] += 1;
    bidTotalCents += ratedLine.bidUnitCents * ratedLine.qty;
    amountAboveCents += ratedLine.amountAboveCents ?? 0;
    closeMatchCount += ratedLine.comparables.filter((comparable) => comparable.match === "close").length;
  }
  if (!Number.isSafeInteger(bidTotalCents)) throw new Error("The bid total is too large to compute exactly.");
  return {
    bidTotalCents,
    amountAboveCents,
    amountAbovePercentOfBidTotal: bidTotalCents === 0 ? 0 : roundHalfUpDivide(amountAboveCents * 100, bidTotalCents),
    linesAboveRange: ratingCounts.significantly_above + ratingCounts.above_range,
    ratingCounts,
    closeMatchCount,
  };
}

/**
 * Rates every schedule line against the comparable delivered prices from the suppliers'
 * receipts.
 *
 * - A supplier is used only if included, not declined, its reply was not already rejected
 *   (`receiptProblemsByOrigin`), and its receipt passes findReceiptProblem, answers exactly
 *   `expectedRequestText` and has no `noDeliveryReason`; otherwise its status says why not.
 * - Comparables per line are exact/close matches from used suppliers minus excluded matches.
 *   An excluded match applies only while the supplier still returns the same SKU for that
 *   line; otherwise it is listed in `staleExcludedMatches` and the product stays in the range.
 *   Fewer than two means "not_checked".
 *
 * @param {object} input
 * @param {ScheduleLine[]} input.lines schedule lines in schedule order
 * @param {Record<string, Receipt>} input.receiptsByOrigin captured `quote_items` results
 * @param {Record<string, string>} [input.receiptProblemsByOrigin] replies rejected on capture
 *   (state.recordReceipt), each with the reason; shown as "could not read reply"
 * @param {SupplierEntry[]} input.suppliers all market suppliers, in display order
 * @param {ExcludedMatch[]} [input.excludedMatches] matches the committee excluded, each with a reason
 * @param {string[]} [input.declinedOrigins] supplier origins the user declined to contact
 * @param {Settings} input.settings every policy value plus `changes` reasons
 * @param {string} input.expectedRequestText the request text TenderLens sent to every supplier
 * @param {string} input.deliveryTown the delivery town named in that request
 * @returns {FairRangeResult}
 * @throws {Error} invalid input, or a settings change, exclusion or excluded match without a reason
 */
export function computeFairRange({
  lines,
  receiptsByOrigin,
  receiptProblemsByOrigin = {},
  suppliers,
  excludedMatches = [],
  declinedOrigins = [],
  settings,
  expectedRequestText,
  deliveryTown,
}) {
  const settingsChanges = diffSettingsFromPolicy(settings);
  validateScheduleLines(lines);
  validateSuppliers(suppliers);
  if (!isNonEmptyText(expectedRequestText)) throw new Error("computeFairRange needs the expected request text.");
  if (!isNonEmptyText(deliveryTown)) throw new Error("computeFairRange needs the delivery town.");
  const scheduleLineNumbers = new Set(lines.map((scheduleLine) => scheduleLine.line));
  validateExcludedMatches(excludedMatches, scheduleLineNumbers, new Set(suppliers.map((supplier) => supplier.id)));
  const supplierOrigins = new Set(suppliers.map((supplier) => supplier.origin));
  validateKeyedBySupplierOrigin(receiptsByOrigin, "receiptsByOrigin", supplierOrigins);
  validateKeyedBySupplierOrigin(receiptProblemsByOrigin, "receiptProblemsByOrigin", supplierOrigins);
  if (!Array.isArray(declinedOrigins)) throw new Error("declinedOrigins must be a list of origins.");
  const declinedOriginSet = new Set(declinedOrigins);

  const supplierStatuses = suppliers.map((supplier) =>
    determineSupplierStatus(supplier, receiptsByOrigin, receiptProblemsByOrigin, declinedOriginSet, expectedRequestText, {
      deliveryTown,
      scheduleLines: lines,
    }),
  );
  const usedSuppliers = suppliers.filter((_supplier, supplierIndex) => supplierStatuses[supplierIndex].status === "used");
  /** @type {Map<string, ExcludedMatch>} */
  const excludedMatchByLineAndSupplier = new Map(
    excludedMatches.map((excludedMatch) => [`${excludedMatch.line}|${excludedMatch.supplierId}`, excludedMatch]),
  );
  /** @type {StaleExcludedMatch[]} */
  const staleExcludedMatches = [];

  /** @type {Record<string, number>} */
  const supplierMatchCounts = {};
  /** @type {Map<number, Comparable[]>} */
  const comparablesByLine = new Map(lines.map((scheduleLine) => [scheduleLine.line, []]));
  for (const supplier of usedSuppliers) {
    const receiptItems = receiptsByOrigin[supplier.origin].items;
    const matchedItems = receiptItems.filter((item) => COMPARABLE_MATCH_KINDS.includes(item.match));
    supplierMatchCounts[supplier.id] = matchedItems.length;
    for (const excludedMatch of excludedMatches) {
      if (excludedMatch.supplierId !== supplier.id) continue;
      const matchedItemForLine = matchedItems.find((item) => item.line === excludedMatch.line);
      const returnedSku = matchedItemForLine?.sku ?? null;
      if (returnedSku !== excludedMatch.sku) staleExcludedMatches.push({ ...excludedMatch, returnedSku });
    }
    for (const item of matchedItems) {
      const excludedMatch = excludedMatchByLineAndSupplier.get(`${item.line}|${supplier.id}`);
      if (excludedMatch !== undefined && excludedMatch.sku === item.sku) continue;
      /** @type {Comparable[]} */ (comparablesByLine.get(item.line)).push({
        supplierId: supplier.id,
        sku: /** @type {string} */ (item.sku),
        productName: /** @type {string} */ (item.productName),
        match: /** @type {"exact" | "close"} */ (item.match),
        unitPriceExclVatCents: /** @type {number} */ (item.unitPriceExclVatCents),
        deliveryCents: /** @type {number} */ (item.deliveryCents),
        deliveryPerUnitCents: /** @type {number} */ (item.deliveryPerUnitCents),
        deliveredInclVatCents: /** @type {number} */ (item.deliveredInclVatCents),
      });
    }
  }

  const ratedLines = lines.map((scheduleLine) =>
    rateLine(scheduleLine, /** @type {Comparable[]} */ (comparablesByLine.get(scheduleLine.line)), settings),
  );
  return {
    lines: ratedLines,
    totals: computeTotals(ratedLines),
    supplierMatchCounts,
    supplierStatuses,
    settingsChanges,
    staleExcludedMatches,
  };
}
