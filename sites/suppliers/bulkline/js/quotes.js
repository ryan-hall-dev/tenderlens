// @ts-check
/**
 * The `quote_items` operation, in two forms that return the same Receipt
 * (docs/plans/tenderlens-v1.md "Interface contracts"):
 * - `quoteRequestText`: TenderLens's fixed TENDERLENS-QUOTE/1 text, shared through the bridge;
 * - `quoteVisitorItems`: a delivery town and a list of items, for this site's own chat.
 *
 * Both price with the shared quote engine against this supplier's catalogue. A request
 * the format refuses comes back as `{ok: false, reason}` (nothing quoted), so the agent
 * reads a clear reason instead of an "unknown outcome". Any other error is unexpected and
 * is thrown. No DOM access: the bridge frame has no page.
 */

import { quoteRequest } from "../shared/quote-engine.js";
import { formatRequest, MAXIMUM_REQUEST_LINE_COUNT, RequestFormatError } from "../shared/request-format.js";
import { loadCatalogue } from "./catalogue.js";

/** @typedef {import("../shared/quote-engine.js").Receipt} Receipt */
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
 * Quotes a visitor's items: numbers them 1, 2, 3… in the order given, builds the canonical
 * request text, then quotes it like a TenderLens request.
 *
 * @param {{delivery_town: string, items: {description: string, quantity: number}[]}} visitorRequest
 * @returns {Promise<Receipt | QuoteRefusal>}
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
  return quoteRequestText(requestText);
}

const RECEIPT_DESCRIPTION =
  "Returns one item per line, in order, with line, match (exact, close or none), sku, productName, spec, " +
  "unitPriceExclVatCents (the unit price at that quantity),deliveryCents (per order; each line is its own order), " +
  "deliveryPerUnitCents and deliveredInclVatCents (VAT 15%). Prices are whole cents. A line with match none is not " +
  "stocked. A non-null noDeliveryReason means we do not deliver to that town and nothing is priced. " +
  "Returns ok false with a reason when the request cannot be read. Changes nothing.";

export const QUOTE_REQUEST_TEXT_DESCRIPTION =
  "Quote delivered prices for a TENDERLENS-QUOTE/1 request. Pass the whole request text, character for character, " +
  `as request_text. ${RECEIPT_DESCRIPTION}`;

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
  RECEIPT_DESCRIPTION;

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
