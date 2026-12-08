// Shared with TenderLens through this site's action bridge (hidden frame on this origin).
import { QUOTE_ITEMS_DESCRIPTION, QUOTE_ITEMS_INPUT_SCHEMA, quoteItems } from "../js/quote-items.js";

const TENDERLENS_CALLER_ORIGINS = ["%%ORIGIN_TENDERLENS%%"];

export function registerActions(actions) {
  actions.register({
    name: "quote_items",
    description: QUOTE_ITEMS_DESCRIPTION,
    effect: "read",
    availability: "bridge",
    callerOrigins: TENDERLENS_CALLER_ORIGINS,
    inputSchema: QUOTE_ITEMS_INPUT_SCHEMA,
    execute: quoteItems,
  });
}
