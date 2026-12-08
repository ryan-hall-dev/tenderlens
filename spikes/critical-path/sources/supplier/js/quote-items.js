// Spike supplier quote logic: deterministic fake prices, receipt shape per the plan's
// Interface contracts. Used by both the local site action and the bridge action.
import { parseRequest, REQUEST_FORMAT_HEADER } from "./request-format.js";

export const SUPPLIER_ID = "%%SUPPLIER_ID%%";
const PRICE_FACTOR_BASIS_POINTS = Number("%%SUPPLIER_PRICE_FACTOR_BP%%");
const DELIVERY_CENTS = Number("%%SUPPLIER_DELIVERY_CENTS%%");
const VAT_MULTIPLIER_NUMERATOR = 115;
const VAT_MULTIPLIER_DENOMINATOR = 100;
const REQUEST_TEXT_MAX_LENGTH = 20000;

/** @param {number} numerator @param {number} denominator */
function roundHalfUp(numerator, denominator) {
  return Math.floor((numerator * 2 + denominator) / (denominator * 2));
}

/** A stable fake base price per description, so every run gives the same receipt. */
function baseUnitPriceCents(description) {
  let hash = 0;
  for (const character of description) {
    hash = (hash * 31 + character.codePointAt(0)) % 100000;
  }
  return 1000 + hash;
}

/**
 * @param {{request_text: string}} args
 */
export function quoteItems({ request_text: requestText }) {
  const { deliveryTown, lines } = parseRequest(requestText);
  return {
    format: REQUEST_FORMAT_HEADER,
    supplierId: SUPPLIER_ID,
    town: deliveryTown,
    request_text: requestText,
    items: lines.map(({ line, quantity, description }) => {
      const unitPriceExclVatCents = roundHalfUp(baseUnitPriceCents(description) * PRICE_FACTOR_BASIS_POINTS, 10000);
      const deliveryPerUnitCents = roundHalfUp(DELIVERY_CENTS, quantity);
      return {
        line,
        match: "exact",
        sku: `${SUPPLIER_ID}-${line}`,
        productName: description,
        spec: description,
        unitPriceExclVatCents,
        deliveryCents: DELIVERY_CENTS,
        deliveryPerUnitCents,
        deliveredInclVatCents: roundHalfUp((unitPriceExclVatCents + deliveryPerUnitCents) * VAT_MULTIPLIER_NUMERATOR, VAT_MULTIPLIER_DENOMINATOR),
      };
    }),
  };
}

export const QUOTE_ITEMS_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["request_text"],
  properties: {
    request_text: {
      type: "string",
      minLength: 1,
      maxLength: REQUEST_TEXT_MAX_LENGTH,
      description: "The whole TENDERLENS-QUOTE/1 request, character for character.",
    },
  },
};

export const QUOTE_ITEMS_DESCRIPTION = "Quote delivered prices for a TENDERLENS-QUOTE/1 request. Pass the whole request text unchanged as request_text. Returns one priced item per request line. Changes nothing.";
