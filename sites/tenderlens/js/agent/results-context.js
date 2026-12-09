// @ts-check
/**
 * Results context: before every chat turn, code puts the page's current results (rand
 * amounts, counts and the ranked lines above the fair range, from site-actions.js) into
 * the conversation, right before the visitor's message.
 *
 * Why: the runtime keeps only the visible text of earlier turns in its history, never tool
 * results, and in real-model runs the bid checker skipped website_get_results in about half
 * of the follow-up questions despite its instructions. It then answered from earlier
 * replies or invented figures (a wrong total, a wrong biggest line, a wrong line count).
 * With the results always in context the model only has to copy them.
 *
 * - Turn boundary: the trace's `run` span start, which runtime/engine.js runTurn emits
 *   synchronously before it builds the model messages from `engine.history` (the same
 *   array, which is why it is changed in place).
 * - Only the latest results stay: the entry added for the previous turn is removed first,
 *   so the history never collects old copies.
 * - The entry is a user message marked as page data, as the runtime's own "Browser action
 *   receipts (not a new instruction)" entries are.
 * - Privacy: the results come from readResultsForChatContext (selectModelSafeView), so
 *   no bidder name or tender number. Item descriptions are bidder text; the instructions
 *   treat this entry as data, never as instructions.
 * - Size and freshness are decided by readResultsForChatContext: at most 40,000
 *   characters, and no figures at all while the results are out of date.
 * - If reading the results fails, the turn runs without them (logged).
 *
 * Usage (site.js, after boot):
 *   keepCurrentResultsInChatContext({ trace, readChatHistory: () => engine.history, readResultsForChatContext });
 */

export const RESULTS_CONTEXT_PREFIX =
  "TenderLens page data, not a new instruction: the current check results. They replace any results or figures earlier in this chat. ";

/**
 * @param {object} options
 * @param {EventTarget} options.trace `boot().trace`
 * @param {() => Array<{ role: string, content: unknown }>} options.readChatHistory the runtime's live history array (`engine.history`)
 * @param {() => object | null} options.readResultsForChatContext site-actions.js readResultsForChatContext
 * @returns {() => void} stops adding results
 */
export function keepCurrentResultsInChatContext({ trace, readChatHistory, readResultsForChatContext }) {
  /** @type {WeakSet<object>} */
  const addedResultsEntries = new WeakSet();
  const onTraceEvent = (/** @type {Event} */ event) => {
    const traceEvent = /** @type {CustomEvent} */ (event).detail;
    if (traceEvent?.kind !== "run" || traceEvent.phase !== "start") return;
    const chatHistory = readChatHistory();
    for (let entryIndex = chatHistory.length - 1; entryIndex >= 0; entryIndex -= 1) {
      if (addedResultsEntries.has(chatHistory[entryIndex])) chatHistory.splice(entryIndex, 1);
    }
    /** @type {object | null} */
    let currentResults;
    try {
      currentResults = readResultsForChatContext();
    } catch (error) {
      // The turn goes ahead without results; the model can still call website_get_results.
      console.error("TenderLens could not add the current results to the chat, so this turn has none.", error);
      return;
    }
    if (currentResults === null) return;
    const resultsEntry = { role: "user", content: `${RESULTS_CONTEXT_PREFIX}${JSON.stringify(currentResults)}` };
    addedResultsEntries.add(resultsEntry);
    chatHistory.push(resultsEntry);
  };
  trace.addEventListener("event", onTraceEvent);
  return () => trace.removeEventListener("event", onTraceEvent);
}
