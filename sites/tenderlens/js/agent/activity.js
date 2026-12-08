// @ts-check
/**
 * Session activity log built from the runtime trace (`boot().trace`, runtime/trace.js).
 * Our wording says "Market supplier calls" (runtime-internal labels may differ).
 *
 * Entries never include request payloads, prices, keys or model text: only what happened,
 * with whom, and how it ended.
 */

/**
 * @typedef {object} TraceEvent
 * @property {'start' | 'update' | 'end' | 'note'} phase
 * @property {string} kind
 * @property {string} [status]
 * @property {string} [origin] host of the site whose agent emitted the event
 * @property {string} [peerOrigin] a host such as "localhost:8081"
 * @property {string} [brand]
 * @property {string} [network]
 * @property {string} [tool]
 * @property {string} [decision]
 * @property {string} [input]
 * @property {number} [durationMs]
 * @property {{ total_tokens?: number } | null} [usage]
 */

/**
 * @param {TraceEvent} traceEvent
 * @param {(peerHost: string) => string | null} nameForPeerHost market supplier name for a host
 */
function peerLabel(traceEvent, nameForPeerHost) {
  const peerHost = traceEvent.peerOrigin ?? "";
  return nameForPeerHost(peerHost) ?? traceEvent.brand ?? (peerHost || "a market supplier");
}

/**
 * @param {number | undefined} durationMilliseconds
 */
function secondsText(durationMilliseconds) {
  return typeof durationMilliseconds === "number" && Number.isFinite(durationMilliseconds)
    ? ` in ${(durationMilliseconds / 1000).toFixed(1)} s`
    : "";
}

/**
 * One activity-log line for a trace event, or null when the event isn't worth a line.
 * @param {TraceEvent} traceEvent
 * @param {(peerHost: string) => string | null} [nameForPeerHost]
 * @returns {string | null}
 */
export function describeTraceEventForActivityLog(traceEvent, nameForPeerHost = () => null) {
  if (!traceEvent || typeof traceEvent !== "object") return null;
  const failed = traceEvent.status !== undefined && traceEvent.status !== "ok";
  switch (traceEvent.kind) {
    case "run":
      if (traceEvent.phase === "start") return `Agent turn started: ${traceEvent.input ?? ""}`.trim();
      if (traceEvent.phase === "end") return failed ? "Agent turn stopped with an error." : `Agent turn finished${secondsText(traceEvent.durationMs)}.`;
      return null;
    case "remote_call":
      if (traceEvent.phase === "start") return `Market supplier calls: asked ${peerLabel(traceEvent, nameForPeerHost)}.`;
      if (traceEvent.phase === "end") {
        return failed
          ? `Market supplier calls: ${peerLabel(traceEvent, nameForPeerHost)} did not answer.`
          : `Market supplier calls: ${peerLabel(traceEvent, nameForPeerHost)} replied${secondsText(traceEvent.durationMs)}.`;
      }
      return null;
    case "consent":
      // The runtime's note may carry its own `phase` field ("call", "discover"), so only the decision is checked.
      if (traceEvent.decision === "declined") {
        return `Market supplier calls: ${peerLabel(traceEvent, nameForPeerHost)} not contacted (declined).`;
      }
      return null;
    case "tool":
      if (traceEvent.phase === "end" && typeof traceEvent.tool === "string" && traceEvent.tool.startsWith("website_")) {
        const actionName = traceEvent.tool.slice("website_".length);
        // A supplier's own action (its agent runs in this browser) carries the supplier's host.
        const supplierName = traceEvent.origin ? nameForPeerHost(traceEvent.origin) : null;
        if (supplierName !== null) {
          return failed ? `Market supplier calls: ${supplierName}'s ${actionName} failed.` : `Market supplier calls: ${supplierName} ran ${actionName}.`;
        }
        return failed ? `Site action ${actionName} failed.` : `Site action ${actionName} ran.`;
      }
      return null;
    case "model_call":
      if (traceEvent.phase !== "end") return null;
      if (failed) return "AI model call failed.";
      return typeof traceEvent.usage?.total_tokens === "number" ? `AI model call (${traceEvent.usage.total_tokens} tokens).` : "AI model call.";
    default:
      return null;
  }
}

/** The log keeps only the newest lines, so a long session can't grow the page without bound. */
export const MAXIMUM_ACTIVITY_LOG_ENTRIES = 300;

/**
 * Appends a line to `#activity-log` for each trace event worth logging, dropping the oldest
 * lines beyond MAXIMUM_ACTIVITY_LOG_ENTRIES.
 * @param {object} options
 * @param {EventTarget} options.trace
 * @param {HTMLElement} options.listElement `#activity-log` (an `<ol>`)
 * @param {(peerHost: string) => string | null} [options.nameForPeerHost]
 * @returns {() => void} stops logging
 */
export function mountActivityLog({ trace, listElement, nameForPeerHost }) {
  if (!listElement) throw new Error("mountActivityLog needs the #activity-log element.");
  const onTraceEvent = (/** @type {Event} */ event) => {
    const line = describeTraceEventForActivityLog(/** @type {CustomEvent<TraceEvent>} */ (event).detail, nameForPeerHost);
    if (line === null) return;
    const item = document.createElement("li");
    const time = document.createElement("time");
    const now = new Date();
    time.dateTime = now.toISOString();
    time.textContent = now.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    item.append(time, ` ${line}`);
    listElement.append(item);
    while (listElement.childElementCount > MAXIMUM_ACTIVITY_LOG_ENTRIES) listElement.firstElementChild?.remove();
  };
  trace.addEventListener("event", onTraceEvent);
  return () => trace.removeEventListener("event", onTraceEvent);
}
