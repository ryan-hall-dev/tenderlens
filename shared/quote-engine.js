// @ts-check
/**
 * TenderLens quote engine: prices a TenderLens supplier request against one market
 * supplier's catalogue and returns the receipt that the supplier's `quote_items`
 * action sends back.
 *
 * Pure, deterministic, browser and Node ES module, no dependencies beyond the shared
 * request format (copied next to it into `<supplier>/shared/` by copy-assets).
 *
 * Rules (docs/plans/tenderlens-v1.md "Money and rules", data/README.md):
 * - integer cents only; VAT 15%; half-up rounding via `roundHalfUp`;
 * - unit price: bulk price when quantity >= `pricing.bulkMinimumQuantity`, else single;
 * - each tender line is a stand-alone order, so it carries the full per-order delivery;
 * - `deliveryPerUnitCents = roundHalfUp(deliveryCents / quantity)`;
 * - `deliveredInclVatCents = roundHalfUp((unitPriceExclVatCents + deliveryPerUnitCents) × 115 / 100)`;
 * - matching follows the reference algorithm in data/README.md.
 *
 * Unmatched lines (`match: "none"`) have `sku`, `productName`, `spec` and every price
 * field set to `null`. If the supplier does not deliver to the requested town, every
 * line is `none` (unpriced) and `noDeliveryReason` explains why; it is `null` when the
 * supplier delivers. A delivery charge is never guessed.
 */

import { parseRequest, REQUEST_FORMAT_HEADER } from "./request-format.js";

const VAT_MULTIPLIER_NUMERATOR = 115;
const VAT_MULTIPLIER_DENOMINATOR = 100;
const UNIT_TOKENS = new Set(["l", "ml", "g", "kg", "mm", "cm", "m"]);
const STOP_WORDS = new Set(["with", "of", "and", "a", "the", "for"]);

/**
 * @typedef {object} CatalogueItem
 * @property {string} sku
 * @property {string} productName
 * @property {string} spec
 * @property {number} singleUnitPriceExclVatCents
 * @property {number} bulkUnitPriceExclVatCents
 * @property {{requiredTerms: string[], specificationTerms: string[]}} matchTerms
 */

/**
 * @typedef {object} Catalogue
 * @property {{supplierId: string}} supplier
 * @property {{pricesIncludeVat: boolean, bulkMinimumQuantity: number}} pricing
 * @property {{chargeBasis: string, townDistancesKm: Record<string, number>,
 *   distanceBands: {maxDistanceKm: number | null, deliveryCents: number}[]}} delivery
 * @property {CatalogueItem[]} items
 */

/**
 * @typedef {"exact" | "close" | "none"} MatchKind
 */

/**
 * @typedef {object} ReceiptItem
 * @property {number} line
 * @property {MatchKind} match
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
 * @property {"TENDERLENS-QUOTE/1"} format
 * @property {string} supplierId
 * @property {string} town
 * @property {string} request_text
 * @property {string | null} noDeliveryReason null when the supplier delivers to `town`
 * @property {ReceiptItem[]} items one per request line, in request order
 */

/**
 * Rounds the rational `numerator / denominator` to the nearest integer, halves upwards
 * (towards positive infinity: 2.5 → 3, −2.5 → −2), with exact integer maths.
 *
 * @param {number} numerator safe integer
 * @param {number} denominator positive safe integer
 * @returns {number}
 */
export function roundHalfUp(numerator, denominator) {
  if (!Number.isSafeInteger(numerator)) {
    throw new RangeError(`roundHalfUp numerator must be a safe integer, got ${numerator}.`);
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError(`roundHalfUp denominator must be a positive safe integer, got ${denominator}.`);
  }
  const bigNumerator = BigInt(numerator);
  const bigDenominator = BigInt(denominator);
  // floor((2n + d) / 2d) = floor(n/d + 1/2). BigInt division truncates, so floor by hand.
  const doubledNumeratorPlusDenominator = 2n * bigNumerator + bigDenominator;
  const doubledDenominator = 2n * bigDenominator;
  let roundedValue = doubledNumeratorPlusDenominator / doubledDenominator;
  if (doubledNumeratorPlusDenominator % doubledDenominator < 0n) {
    roundedValue -= 1n;
  }
  return Number(roundedValue);
}

/**
 * Turns a description into match terms (data/README.md steps 1–3).
 *
 * @param {string} description
 * @returns {string[]}
 */
export function descriptionToMatchTerms(description) {
  const rawTokens = description
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("×", "x")
    .split(/[^a-z0-9%]+/)
    .filter((token) => token !== "");
  /** @type {string[]} */
  const mergedTokens = [];
  for (const token of rawTokens) {
    const previousToken = mergedTokens.at(-1);
    if (UNIT_TOKENS.has(token) && previousToken !== undefined && /[0-9]$/.test(previousToken)) {
      mergedTokens[mergedTokens.length - 1] = previousToken + token;
    } else {
      mergedTokens.push(token);
    }
  }
  return mergedTokens.filter((token) => !STOP_WORDS.has(token));
}

/**
 * @param {string[]} descriptionTerms
 * @param {CatalogueItem} catalogueItem
 * @returns {MatchKind}
 */
function matchKindForItem(descriptionTerms, catalogueItem) {
  const descriptionTermSet = new Set(descriptionTerms);
  const { requiredTerms, specificationTerms } = catalogueItem.matchTerms;
  if (!requiredTerms.every((requiredTerm) => descriptionTermSet.has(requiredTerm))) {
    return "none";
  }
  const coveredTerms = new Set([...requiredTerms, ...specificationTerms]);
  return descriptionTerms.every((descriptionTerm) => coveredTerms.has(descriptionTerm)) ? "exact" : "close";
}

/**
 * Validates the catalogue fields the engine relies on, so a bad catalogue fails loudly.
 *
 * @param {Catalogue} catalogue
 */
function assertCatalogueIsUsable(catalogue) {
  if (typeof catalogue?.supplier?.supplierId !== "string" || catalogue.supplier.supplierId === "") {
    throw new Error("Catalogue is missing supplier.supplierId.");
  }
  const supplierId = catalogue.supplier.supplierId;
  if (catalogue.pricing?.pricesIncludeVat !== false) {
    throw new Error(`Catalogue ${supplierId}: prices must be excl. VAT (pricing.pricesIncludeVat false).`);
  }
  if (!Number.isSafeInteger(catalogue.pricing.bulkMinimumQuantity) || catalogue.pricing.bulkMinimumQuantity <= 0) {
    throw new Error(`Catalogue ${supplierId}: pricing.bulkMinimumQuantity must be a positive whole number.`);
  }
  if (catalogue.delivery?.chargeBasis !== "per_order") {
    throw new Error(`Catalogue ${supplierId}: only delivery.chargeBasis "per_order" is supported.`);
  }
  if (!Array.isArray(catalogue.items)) {
    throw new Error(`Catalogue ${supplierId}: items must be a list.`);
  }
  for (const catalogueItem of catalogue.items) {
    const requiredTerms = catalogueItem?.matchTerms?.requiredTerms;
    // An item with no required terms would match every description.
    if (!Array.isArray(requiredTerms) || requiredTerms.length === 0 || !requiredTerms.every((term) => typeof term === "string" && term !== "")) {
      throw new Error(`Catalogue ${supplierId}: ${catalogueItem?.sku} needs at least one non-empty matchTerms.requiredTerms entry.`);
    }
    for (const priceField of /** @type {const} */ (["singleUnitPriceExclVatCents", "bulkUnitPriceExclVatCents"])) {
      const priceCents = catalogueItem[priceField];
      if (!Number.isSafeInteger(priceCents) || priceCents < 0) {
        throw new Error(`Catalogue ${supplierId}: ${catalogueItem.sku} ${priceField} must be whole cents.`);
      }
    }
  }
}

/**
 * Finds the per-order delivery charge to a town, or the reason there is none.
 *
 * @param {Catalogue} catalogue
 * @param {string} town
 * @returns {{deliveryCents: number, noDeliveryReason: null} | {deliveryCents: null, noDeliveryReason: string}}
 */
export function deliveryChargeForTown(catalogue, town) {
  const normalisedTown = town.trim().toLowerCase();
  const townEntry = Object.entries(catalogue.delivery.townDistancesKm).find(
    ([listedTown]) => listedTown.trim().toLowerCase() === normalisedTown,
  );
  if (townEntry === undefined) {
    return { deliveryCents: null, noDeliveryReason: `${catalogue.supplier.supplierId} does not deliver to ${town}.` };
  }
  const [, distanceKm] = townEntry;
  const coveringBand = catalogue.delivery.distanceBands.find(
    (distanceBand) => distanceBand.maxDistanceKm === null || distanceKm <= distanceBand.maxDistanceKm,
  );
  if (coveringBand === undefined) {
    return {
      deliveryCents: null,
      noDeliveryReason: `${catalogue.supplier.supplierId} does not deliver to ${town} (${distanceKm} km is beyond its delivery bands).`,
    };
  }
  return { deliveryCents: coveringBand.deliveryCents, noDeliveryReason: null };
}

/**
 * @param {number} line
 * @returns {ReceiptItem}
 */
function unmatchedReceiptItem(line) {
  return {
    line,
    match: "none",
    sku: null,
    productName: null,
    spec: null,
    unitPriceExclVatCents: null,
    deliveryCents: null,
    deliveryPerUnitCents: null,
    deliveredInclVatCents: null,
  };
}

/**
 * @param {Catalogue} catalogue
 * @param {CatalogueItem} catalogueItem
 * @param {number} quantity
 * @param {number} deliveryCents
 */
function priceItemAsStandAloneOrder(catalogue, catalogueItem, quantity, deliveryCents) {
  const unitPriceExclVatCents =
    quantity >= catalogue.pricing.bulkMinimumQuantity
      ? catalogueItem.bulkUnitPriceExclVatCents
      : catalogueItem.singleUnitPriceExclVatCents;
  const deliveryPerUnitCents = roundHalfUp(deliveryCents, quantity);
  const deliveredInclVatCents = roundHalfUp(
    (unitPriceExclVatCents + deliveryPerUnitCents) * VAT_MULTIPLIER_NUMERATOR,
    VAT_MULTIPLIER_DENOMINATOR,
  );
  return { unitPriceExclVatCents, deliveryCents, deliveryPerUnitCents, deliveredInclVatCents };
}

const MATCH_KIND_PREFERENCE = { exact: 0, close: 1 };

/**
 * Quotes a TenderLens request against one catalogue.
 *
 * @param {{catalogue: Catalogue, requestText: string}} quoteInput
 *   `requestText` must be canonical request text (see request-format.js); it is echoed
 *   back as `request_text` so TenderLens can check it equals what it sent.
 * @returns {Receipt}
 * @throws {import("./request-format.js").RequestFormatError} for malformed request text
 * @throws {Error} for an unusable catalogue
 */
export function quoteRequest({ catalogue, requestText }) {
  assertCatalogueIsUsable(catalogue);
  const supplierRequest = parseRequest(requestText);
  const { deliveryCents, noDeliveryReason } = deliveryChargeForTown(catalogue, supplierRequest.town);

  const items = supplierRequest.lines.map(({ line, quantity, description }) => {
    if (deliveryCents === null) {
      return unmatchedReceiptItem(line);
    }
    const descriptionTerms = descriptionToMatchTerms(description);
    const candidates = catalogue.items
      .map((catalogueItem) => ({ catalogueItem, match: matchKindForItem(descriptionTerms, catalogueItem) }))
      .filter((candidate) => candidate.match !== "none")
      .map((candidate) => ({
        ...candidate,
        match: /** @type {"exact" | "close"} */ (candidate.match),
        pricing: priceItemAsStandAloneOrder(catalogue, candidate.catalogueItem, quantity, deliveryCents),
      }));
    if (candidates.length === 0) {
      return unmatchedReceiptItem(line);
    }
    candidates.sort(
      (first, second) =>
        MATCH_KIND_PREFERENCE[first.match] - MATCH_KIND_PREFERENCE[second.match] ||
        first.pricing.deliveredInclVatCents - second.pricing.deliveredInclVatCents ||
        (first.catalogueItem.sku < second.catalogueItem.sku ? -1 : first.catalogueItem.sku > second.catalogueItem.sku ? 1 : 0),
    );
    const bestCandidate = candidates[0];
    return {
      line,
      match: bestCandidate.match,
      sku: bestCandidate.catalogueItem.sku,
      productName: bestCandidate.catalogueItem.productName,
      spec: bestCandidate.catalogueItem.spec,
      ...bestCandidate.pricing,
    };
  });

  return {
    format: REQUEST_FORMAT_HEADER,
    supplierId: catalogue.supplier.supplierId,
    town: supplierRequest.town,
    request_text: requestText,
    noDeliveryReason,
    items,
  };
}
