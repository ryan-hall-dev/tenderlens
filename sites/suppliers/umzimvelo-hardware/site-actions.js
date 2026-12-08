// @ts-check
// Registers this site's own actions with the agent runtime (agent-manifest.json
// "actions.module"). Only names in "actions.agentTools" become website_* tools.
// The page's own chat gets a local-only quote_items that takes a town and a list of items;
// other agent sites get the bridge's quote_items (bridge/bridge-actions.js), which takes
// TenderLens's fixed request text. Both return the same prices; the page's result leaves out
// the request format header and request text (see js/quotes.js).
import { QUOTE_VISITOR_ITEMS_DESCRIPTION, QUOTE_VISITOR_ITEMS_INPUT_SCHEMA, quoteVisitorItems } from "./js/quotes.js";

/**
 * @param {{register: (definition: object) => unknown}} actions The runtime's registry facade.
 */
export function registerActions(actions) {
  actions.register({
    name: "quote_items",
    description: QUOTE_VISITOR_ITEMS_DESCRIPTION,
    effect: "read",
    availability: "local-only",
    inputSchema: QUOTE_VISITOR_ITEMS_INPUT_SCHEMA,
    execute: quoteVisitorItems,
  });
}
