// Starts an agent turn from a page button through the runtime's own chat input, and
// detects completion from the trace's "run" span (TraceBus in runtime/trace.js).

/** The runtime renders data-turn-active="false" when idle and "true" during a turn. */
export function isAgentTurnActive() {
  return document.querySelector(".ns-inputbar")?.getAttribute("data-turn-active") === "true";
}

/**
 * @param {{trace: EventTarget, turnText: string, watchdogMilliseconds: number}} options
 * @returns {Promise<{status: string, error?: string, runSpanId: string, durationMilliseconds: number}>}
 */
export function startTurnThroughChat({ trace, turnText, watchdogMilliseconds }) {
  const inputBar = document.querySelector(".ns-inputbar");
  const chatInput = /** @type {HTMLInputElement | null} */ (document.querySelector("#ns-input"));
  const sendButton = /** @type {HTMLButtonElement | null} */ (document.querySelector("#ns-send"));
  if (!inputBar || !chatInput || !sendButton) {
    throw new Error("The runtime chat (#ns-input, #ns-send, .ns-inputbar) is not mounted.");
  }
  if (isAgentTurnActive()) {
    throw new Error("An agent turn is already running; wait for it to finish.");
  }
  const trimmedTurnText = turnText.trim();
  return new Promise((resolve, reject) => {
    let runSpanId = null;
    let runStartedAt = 0;
    const stopListening = () => {
      trace.removeEventListener("event", onTraceEvent);
      clearTimeout(watchdogTimer);
    };
    const onTraceEvent = (/** @type {CustomEvent} */ event) => {
      const traceEvent = event.detail;
      if (traceEvent.kind !== "run") return;
      if (traceEvent.phase === "start" && runSpanId === null && traceEvent.input === trimmedTurnText) {
        runSpanId = traceEvent.id;
        runStartedAt = traceEvent.t;
      } else if (traceEvent.phase === "end" && traceEvent.id === runSpanId) {
        stopListening();
        resolve({ status: traceEvent.status, error: traceEvent.error, runSpanId, durationMilliseconds: traceEvent.t - runStartedAt });
      }
    };
    const watchdogTimer = setTimeout(() => {
      stopListening();
      reject(new Error(`The agent turn did not finish within ${watchdogMilliseconds} ms.`));
    }, watchdogMilliseconds);
    trace.addEventListener("event", onTraceEvent);
    chatInput.value = trimmedTurnText;
    sendButton.click();
  });
}
