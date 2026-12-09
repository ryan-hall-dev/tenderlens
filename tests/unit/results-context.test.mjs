// @ts-check
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { keepCurrentResultsInChatContext, RESULTS_CONTEXT_PREFIX } from "../../sites/tenderlens/js/agent/results-context.js";

const RESULTS_FOR_CHAT = { summary: { total_above_fair_range: "R129,474.80", number_of_lines_above_fair_range: 5 } };

/** @param {EventTarget} trace @param {string} phase @param {string} [kind] */
function emitTraceEvent(trace, phase, kind = "run") {
  trace.dispatchEvent(new CustomEvent("event", { detail: { kind, phase, id: "span-1" } }));
}

/**
 * @param {{ results?: object | null }} [options]
 */
function setUp({ results = RESULTS_FOR_CHAT } = {}) {
  const trace = new EventTarget();
  const page = { chatHistory: /** @type {Array<{ role: string, content: unknown }>} */ ([]), results };
  const stop = keepCurrentResultsInChatContext({ trace, readChatHistory: () => page.chatHistory, readResultsForChatContext: () => page.results });
  return { trace, page, stop };
}

/** @param {Array<{ role: string, content: unknown }>} chatHistory */
function resultsEntries(chatHistory) {
  return chatHistory.filter((entry) => typeof entry.content === "string" && entry.content.startsWith(RESULTS_CONTEXT_PREFIX));
}

describe("keepCurrentResultsInChatContext", () => {
  test("adds the current results as the last history entry when a turn starts, marked as page data", () => {
    const { trace, page } = setUp();
    page.chatHistory.push({ role: "user", content: "What is the total?" }, { role: "assistant", content: "The total above the fair range is R382.50." });
    emitTraceEvent(trace, "start");
    assert.equal(page.chatHistory.length, 3);
    assert.deepEqual(page.chatHistory.at(-1), { role: "user", content: `${RESULTS_CONTEXT_PREFIX}${JSON.stringify(RESULTS_FOR_CHAT)}` });
    assert.match(RESULTS_CONTEXT_PREFIX, /not a new instruction/);
  });

  test("keeps only the latest results: the previous turn's entry is replaced, other entries stay in order", () => {
    const { trace, page } = setUp();
    emitTraceEvent(trace, "start");
    page.chatHistory.push({ role: "user", content: "How many lines?" }, { role: "assistant", content: "5 lines." });
    page.results = { summary: { total_above_fair_range: "R100.00" } };
    emitTraceEvent(trace, "start");
    assert.equal(resultsEntries(page.chatHistory).length, 1);
    assert.deepEqual(
      page.chatHistory.map((entry) => entry.role),
      ["user", "assistant", "user"],
    );
    assert.match(String(page.chatHistory.at(-1)?.content), /R100\.00/);
  });

  test("changes the live history array in place (the runtime reads the same array)", () => {
    const { trace, page } = setUp();
    const sameArray = page.chatHistory;
    emitTraceEvent(trace, "start");
    assert.equal(page.chatHistory, sameArray);
    assert.equal(sameArray.length, 1);
  });

  test("adds nothing without results and removes the old entry when results are gone (a new check started)", () => {
    const { trace, page } = setUp({ results: null });
    emitTraceEvent(trace, "start");
    assert.deepEqual(page.chatHistory, []);
    page.results = RESULTS_FOR_CHAT;
    emitTraceEvent(trace, "start");
    page.results = null;
    emitTraceEvent(trace, "start");
    assert.deepEqual(page.chatHistory, []);
  });

  test("follows a replaced history (New chat) and ignores run ends and other spans", () => {
    const { trace, page } = setUp();
    emitTraceEvent(trace, "start");
    page.chatHistory = [];
    emitTraceEvent(trace, "end");
    emitTraceEvent(trace, "start", "tool");
    assert.deepEqual(page.chatHistory, []);
    emitTraceEvent(trace, "start");
    assert.equal(resultsEntries(page.chatHistory).length, 1);
  });

  test("never removes a visitor message that merely looks like the page data", () => {
    const { trace, page } = setUp();
    const lookalike = { role: "user", content: `${RESULTS_CONTEXT_PREFIX}{}` };
    page.chatHistory.push(lookalike);
    emitTraceEvent(trace, "start");
    emitTraceEvent(trace, "start");
    assert.equal(page.chatHistory[0], lookalike);
    assert.equal(page.chatHistory.length, 2);
  });

  test("a failure reading the results is logged, the old entry is still removed and the turn goes ahead", (t) => {
    const trace = new EventTarget();
    const chatHistory = /** @type {Array<{ role: string, content: unknown }>} */ ([]);
    let failReading = false;
    keepCurrentResultsInChatContext({
      trace,
      readChatHistory: () => chatHistory,
      readResultsForChatContext: () => {
        if (failReading) throw new Error("store unavailable");
        return RESULTS_FOR_CHAT;
      },
    });
    const consoleError = t.mock.method(console, "error", () => {});
    emitTraceEvent(trace, "start");
    failReading = true;
    assert.doesNotThrow(() => emitTraceEvent(trace, "start"));
    assert.deepEqual(chatHistory, []);
    assert.equal(consoleError.mock.callCount(), 1);
    assert.match(String(consoleError.mock.calls[0].arguments[0]), /could not add the current results/);
  });

  test("stop() ends the watching", () => {
    const { trace, page, stop } = setUp();
    stop();
    emitTraceEvent(trace, "start");
    assert.deepEqual(page.chatHistory, []);
  });
});
