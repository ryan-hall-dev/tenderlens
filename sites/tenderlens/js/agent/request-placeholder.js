// @ts-check
/**
 * Supplier request placeholder: the supplier askers (tender_lens.hocon supplier_asker_rules)
 * call their market supplier's tool with `request` set to SUPPLIER_REQUEST_PLACEHOLDER
 * instead of re-typing the ~20-line request text, which took the model 10-30 s per check.
 * Page code puts the canonical request text in its place before the runtime runs the call.
 *
 * How: wraps the top network's `LlmClient.chat` (`engine.top.llm`, runtime/llm.js) once,
 * after boot. runtime/runner.js parses each tool call's `function.arguments` only after
 * `chat` returns, so the runtime's consent request, the permission card, the trace and the
 * remote call all see the substituted text. Peer networks get their own LlmClient
 * (runtime/engine.js _compile), so the market suppliers' own agents are never touched.
 * Wraps, never patches (ADR 0001).
 *
 * Fail closed: the placeholder is replaced only when
 * - a price-check run is running and has a request text (`requestTextForRun`, the text the
 *   permission cards showed and the consent gate and receipt tap compare against), and
 * - the call is to the tool of a market supplier to be asked in this turn, and
 * - its `request` argument is exactly the placeholder.
 * Anything else passes through unchanged: a placeholder left in place then fails the
 * consent gate's exact-text match, as any other wrong text does. A model that types the
 * full text still works.
 */

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").Supplier} Supplier */

/** What a supplier asker puts in `request`; must match supplier_asker_rules in tender_lens.hocon. */
export const SUPPLIER_REQUEST_PLACEHOLDER = "[[TENDERLENS_REQUEST_TEXT]]";

/**
 * A tool call as LlmClient.chat returns it (OpenAI shape, arguments as a JSON string).
 * @typedef {{ id?: string, type?: string, function: { name: string, arguments: string } }} ModelToolCall
 */

/**
 * Returns the tool calls with the placeholder replaced on the given market supplier tools.
 * Calls that are not replaced are returned as the same objects.
 * @param {object} options
 * @param {readonly ModelToolCall[]} options.toolCalls
 * @param {readonly string[]} options.marketSupplierToolNames tools of the suppliers to ask this turn
 * @param {string} options.requestText the canonical request text for the running check
 * @returns {ModelToolCall[]}
 */
export function substituteSupplierRequestPlaceholder({ toolCalls, marketSupplierToolNames, requestText }) {
  if (requestText === "") throw new Error("The supplier request text must not be empty.");
  return toolCalls.map((toolCall) => {
    if (!marketSupplierToolNames.includes(toolCall?.function?.name)) return toolCall;
    /** @type {unknown} */
    let parsedArguments;
    try {
      parsedArguments = JSON.parse(toolCall.function.arguments);
    } catch {
      return toolCall;
    }
    if (typeof parsedArguments !== "object" || parsedArguments === null || Array.isArray(parsedArguments)) return toolCall;
    if (/** @type {{ request?: unknown }} */ (parsedArguments).request !== SUPPLIER_REQUEST_PLACEHOLDER) return toolCall;
    const substitutedArguments = { ...parsedArguments, request: requestText };
    return { ...toolCall, function: { ...toolCall.function, arguments: JSON.stringify(substitutedArguments) } };
  });
}

/**
 * Wraps `llmClient.chat` once so supplier askers' placeholders become the request text.
 * @param {object} options
 * @param {{ chat: Function }} options.llmClient `engine.top.llm`
 * @param {Pick<TenderLensStore, "getState">} options.store
 * @param {() => Supplier[]} options.suppliersToAskThisTurn turns.js suppliersToAskThisTurn
 * @param {(runId: string) => string | null} options.requestTextForRun turns.js requestTextForRun
 */
export function installSupplierRequestPlaceholder({ llmClient, store, suppliersToAskThisTurn, requestTextForRun }) {
  if (!llmClient || typeof llmClient.chat !== "function") {
    throw new Error("installSupplierRequestPlaceholder needs engine.top.llm; install it after boot() resolves.");
  }
  const originalChat = llmClient.chat.bind(llmClient);
  llmClient.chat = async (/** @type {unknown[]} */ ...chatArguments) => {
    const modelResponse = await originalChat(...chatArguments);
    if (!Array.isArray(modelResponse?.toolCalls) || modelResponse.toolCalls.length === 0) return modelResponse;
    const state = store.getState();
    if (state.run.status !== "running" || state.run.id === null) return modelResponse;
    const requestText = requestTextForRun(state.run.id);
    if (typeof requestText !== "string" || requestText === "") return modelResponse;
    const marketSupplierToolNames = suppliersToAskThisTurn().map((supplier) => supplier.agentName);
    return { ...modelResponse, toolCalls: substituteSupplierRequestPlaceholder({ toolCalls: modelResponse.toolCalls, marketSupplierToolNames, requestText }) };
  };
}
