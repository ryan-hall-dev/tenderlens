// The supplier's own chat gets a local-only quote_items with the same name and input.
import { QUOTE_ITEMS_DESCRIPTION, QUOTE_ITEMS_INPUT_SCHEMA, quoteItems } from "./js/quote-items.js";

export function registerActions(actions) {
  actions.register({
    name: "quote_items",
    description: QUOTE_ITEMS_DESCRIPTION,
    effect: "read",
    availability: "local-only",
    inputSchema: QUOTE_ITEMS_INPUT_SCHEMA,
    execute: quoteItems,
  });
}
