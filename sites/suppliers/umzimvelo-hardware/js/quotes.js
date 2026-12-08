// @ts-check
/**
 * The `quote_items` operation, in two forms:
 * - `quoteRequestText`: TenderLens's fixed TENDERLENS-QUOTE/1 text, shared through the bridge;
 *   returns the Receipt (docs/plans/tenderlens-v1.md "Interface contracts");
 * - `quoteVisitorItems`: a delivery town and a list of items, for this site's own chat;
 *   returns a VisitorQuote: the same prices already written in rand, with no `format` or
 *   `request_text`. Those two fields made the model treat a visitor's quote as a TenderLens
 *   call and answer "Quote is ready." with no prices, and the model sometimes divided cents
 *   wrongly (R387.00 for 3870 cents) (staging smoke test, 8 Dec).
 *
 * Both price with the shared quote engine against this supplier's catalogue. A request
 * the format refuses comes back as `{ok: false, reason}` (nothing quoted), so the agent
 * reads a clear reason instead of an "unknown outcome". Any other error is unexpected and
 * is thrown. No DOM access: the bridge frame has no page.
 */

import { quoteRequest } from "../shared/quote-engine.js";
import { formatRequest, MAXIMUM_REQUEST_LINE_COUNT, RequestFormatError } from "../shared/request-format.js";
import { formatRandFromCents, loadCatalogue } from "./catalogue.js";

/** @typedef {import("../shared/quote-engine.js").Receipt} Receipt */
/** @typedef {import("../shared/quote-engine.js").ReceiptItem} ReceiptItem */
/**
 * @typedef {object} VisitorQuoteItem
 * @property {number} line
 * @property {number} quantity
 * @property {import("../shared/quote-engine.js").MatchKind} match
 * @property {string | null} sku
 * @property {string | null} productName
 * @property {string | null} spec
 * @property {string | null} unitPriceExclVat rand, e.g. "R29.90"
 * @property {string | null} deliveryChargePerOrder rand
 * @property {string | null} deliveredPricePerUnitInclVat rand
 */
/** @typedef {{town: string, noDeliveryReason: string | null, items: VisitorQuoteItem[]}} VisitorQuote */
/** @typedef {{ok: false, reason: string}} QuoteRefusal */

// Generous for 200 tender lines with long descriptions; bounds what a caller can send.
const REQUEST_TEXT_MAXIMUM_LENGTH = 60000;
const ITEM_DESCRIPTION_MAXIMUM_LENGTH = 200;
const DELIVERY_TOWN_MAXIMUM_LENGTH = 80;
const ITEM_QUANTITY_MAXIMUM = 1000000;

/**
 * @param {unknown} error
 * @returns {QuoteRefusal}
 */
function refusalForFormatError(error) {
  if (error instanceof RequestFormatError) {
    return { ok: false, reason: `Nothing was quoted: ${error.message}` };
  }
  throw error;
}

/**
 * Quotes canonical TENDERLENS-QUOTE/1 text exactly as given.
 *
 * @param {string} requestText
 * @returns {Promise<Receipt | QuoteRefusal>}
 */
export async function quoteRequestText(requestText) {
  const catalogue = await loadCatalogue();
  try {
    return quoteRequest({ catalogue, requestText });
  } catch (error) {
    return refusalForFormatError(error);
  }
}

/**
 * @param {number | null} amountCents
 * @returns {string | null}
 */
function randOrNull(amountCents) {
  return amountCents === null ? null : formatRandFromCents(amountCents);
}

/**
 * @param {ReceiptItem} receiptItem
 * @param {number} quantity
 * @returns {VisitorQuoteItem}
 */
function visitorQuoteItem(receiptItem, quantity) {
  return {
    line: receiptItem.line,
    quantity,
    match: receiptItem.match,
    sku: receiptItem.sku,
    productName: receiptItem.productName,
    spec: receiptItem.spec,
    unitPriceExclVat: randOrNull(receiptItem.unitPriceExclVatCents),
    deliveryChargePerOrder: randOrNull(receiptItem.deliveryCents),
    deliveredPricePerUnitInclVat: randOrNull(receiptItem.deliveredInclVatCents),
  };
}

/**
 * Quotes a visitor's items: numbers them 1, 2, 3… in the order given, builds the canonical
 * request text, quotes it like a TenderLens request, then writes the prices in rand.
 *
 * @param {{delivery_town: string, items: {description: string, quantity: number}[]}} visitorRequest
 * @returns {Promise<VisitorQuote | QuoteRefusal>}
 */
export async function quoteVisitorItems({ delivery_town: deliveryTown, items }) {
  /** @type {string} */
  let requestText;
  try {
    requestText = formatRequest({
      town: deliveryTown,
      lines: items.map((item, itemIndex) => ({ line: itemIndex + 1, quantity: item.quantity, description: item.description })),
    });
  } catch (error) {
    return refusalForFormatError(error);
  }
  const receiptOrRefusal = await quoteRequestText(requestText);
  if (!("format" in receiptOrRefusal)) {
    return receiptOrRefusal;
  }
  return {
    town: receiptOrRefusal.town,
    noDeliveryReason: receiptOrRefusal.noDeliveryReason,
    items: receiptOrRefusal.items.map((receiptItem, itemIndex) => visitorQuoteItem(receiptItem, items[itemIndex].quantity)),
  };
}

export const QUOTE_REQUEST_TEXT_DESCRIPTION =
  "Quote delivered prices for a TENDERLENS-QUOTE/1 request. Pass the whole request text, character for character, " +
  "as request_text. Returns one item per line, in order, with line, match (exact, close or none), sku, productName, " +
  "spec, unitPriceExclVatCents (the unit price at that quantity),deliveryCents (per order; each line is its own order), " +
  "deliveryPerUnitCents and deliveredInclVatCents (VAT 15%). Prices are whole cents. A line with match none is not " +
  "stocked. A non-null noDeliveryReason means we do not deliver to that town and nothing is priced. " +
  "Returns ok false with a reason when the request cannot be read. Changes nothing.";

export const QUOTE_REQUEST_TEXT_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["request_text"],
  properties: {
    request_text: {
      type: "string",
      minLength: 1,
      maxLength: REQUEST_TEXT_MAXIMUM_LENGTH,
      description: "The whole TENDERLENS-QUOTE/1 request, unchanged.",
    },
  },
};

export const QUOTE_VISITOR_ITEMS_DESCRIPTION =
  "Quote delivered prices for the visitor's items from our catalogue. Call it when the visitor asks what items cost " +
  "or cost delivered; ask first for the delivery town and each quantity if they did not give them. Describe each " +
  "item in singular words with its size, such as \"bucket 10 L with handle\" or \"nitrile gloves medium box of 100\". " +
  "Returns one item per line, in order, with line, quantity, match (exact, close or none), sku, productName, spec, " +
  "unitPriceExclVat (the unit price at that quantity), deliveryChargePerOrder (each line is its own order) and " +
  "deliveredPricePerUnitInclVat (unit price plus its share of delivery, VAT 15%). Prices are already in rand. A line " +
  "with match none is not stocked. A non-null noDeliveryReason means we do not deliver to that town and nothing is " +
  "priced. Returns ok false with a reason when the request cannot be read. Changes nothing.";

export const QUOTE_VISITOR_ITEMS_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["delivery_town", "items"],
  properties: {
    delivery_town: {
      type: "string",
      minLength: 1,
      maxLength: DELIVERY_TOWN_MAXIMUM_LENGTH,
      description: "The town the order is delivered to, as the visitor wrote it.",
    },
    items: {
      type: "array",
      minItems: 1,
      maxItems: MAXIMUM_REQUEST_LINE_COUNT,
      description: "The items to price, in the visitor's order. Line numbers in the result follow this order, from 1.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "quantity"],
        properties: {
          description: {
            type: "string",
            minLength: 1,
            maxLength: ITEM_DESCRIPTION_MAXIMUM_LENGTH,
            description: "The item in singular words with its size and type, without \"|\" or line breaks.",
          },
          quantity: {
            type: "integer",
            minimum: 1,
            maximum: ITEM_QUANTITY_MAXIMUM,
            description: "How many units the visitor wants.",
          },
        },
      },
    },
  },
};
