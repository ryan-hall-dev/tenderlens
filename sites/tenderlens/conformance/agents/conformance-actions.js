// @ts-check
/**
 * Site actions of the conformance test network (conformance/agents/agent-manifest.json
 * `actions.module`). The runtime loads this module itself (action-transport.js
 * loadActionModule) and offers each action listed in `actions.agentTools` as a
 * `website_<name>` tool. conformance.html imports the same module URL to read the
 * handler log, so a check can prove whether a handler ran and with which arguments.
 */

/** @typedef {{actionName: string, handlerArguments: Record<string, unknown>}} HandlerInvocation */

/** @type {HandlerInvocation[]} */
const handlerInvocations = [];

/** @returns {HandlerInvocation[]} every handler run since the page loaded, oldest first. */
export function listHandlerInvocations() {
  return handlerInvocations.map((invocation) => ({ ...invocation, handlerArguments: { ...invocation.handlerArguments } }));
}

/**
 * @param {{register: (definition: object) => string}} actions
 */
export function registerActions(actions) {
  actions.register({
    name: "lookup_reference",
    description: "Looks up a fictional reference code on this page (read only).",
    effect: "read",
    availability: "local-only",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["reference_code"],
      properties: { reference_code: { type: "string", minLength: 1, maxLength: 40, description: "A reference code such as CONF-7." } },
    },
    /** @param {{reference_code: string}} handlerArguments */
    execute: (handlerArguments) => {
      handlerInvocations.push({ actionName: "lookup_reference", handlerArguments: { ...handlerArguments } });
      return { reference_code: handlerArguments.reference_code, status: "found", note: "Fictional reference used by the conformance page." };
    },
  });
  actions.register({
    name: "record_note",
    description: "Records a note on this page. Cannot be undone, so the visitor confirms it first.",
    effect: "irreversible",
    availability: "local-only",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["note"],
      properties: { note: { type: "string", minLength: 1, maxLength: 200, description: "The note to record." } },
    },
    /** @param {{note: string}} handlerArguments */
    execute: (handlerArguments) => {
      handlerInvocations.push({ actionName: "record_note", handlerArguments: { ...handlerArguments } });
      return { recorded: true };
    },
  });
}
