// @ts-check
// The action this site shares with other agent sites through its action bridge
// (bridge/action-bridge.html, written by build_network). When TenderLens's assistant calls
// this site's quotes network, the bridge runs quote_items here, in a hidden frame on this
// site's origin with no page, using this site's own catalogue and the shared quote engine.
import { QUOTE_REQUEST_TEXT_DESCRIPTION, QUOTE_REQUEST_TEXT_INPUT_SCHEMA, quoteRequestText } from "../js/quotes.js";

// Only TenderLens may call it. The build fills in the origin for each environment.
const TENDERLENS_CALLER_ORIGINS = ["%%ORIGIN_TENDERLENS%%"];

/**
 * @param {{register: (definition: object) => unknown}} actions The runtime's registry facade.
 */
export function registerActions(actions) {
  actions.register({
    name: "quote_items",
    description: QUOTE_REQUEST_TEXT_DESCRIPTION,
    effect: "read",
    availability: "bridge",
    callerOrigins: TENDERLENS_CALLER_ORIGINS,
    inputSchema: QUOTE_REQUEST_TEXT_INPUT_SCHEMA,
    execute: quoteBridgeRequest,
  });
}

/**
 * @param {{request_text: string}} bridgeArguments
 */
function quoteBridgeRequest({ request_text: requestText }) {
  return quoteRequestText(requestText);
}
