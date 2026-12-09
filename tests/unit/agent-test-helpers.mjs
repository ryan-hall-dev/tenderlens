// @ts-check
// Shared fixtures for the agent-layer unit tests (turns.js, consent.js): a store loaded with
// Bid B, a fake runtime chat (document + trace) and the fixture supplier receipts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parsePricingSchedule } from "../../sites/tenderlens/js/csv.js";
import { sha256Hex } from "../../sites/tenderlens/js/fingerprint.js";
import { createStore } from "../../sites/tenderlens/js/state.js";

// turns.js imports the generated copy of shared/request-format.js; create it when a fresh
// checkout runs the unit tests before any build.
const generatedRequestFormatUrl = new URL("../../sites/tenderlens/shared/request-format.js", import.meta.url);
if (!existsSync(generatedRequestFormatUrl)) {
  execFileSync(process.execPath, ["scripts/copy-assets.mjs", "local"], { cwd: fileURLToPath(new URL("../../", import.meta.url)), stdio: "ignore" });
}

export const receiptsFixture = JSON.parse(readFileSync(new URL("../fixtures/receipts-bid-b.json", import.meta.url), "utf8"));

/** Fixture suppliers with the agent names site.js gives them. */
export const FIXTURE_SUPPLIERS = receiptsFixture.suppliers.map(
  /** @param {{ id: string, name: string, origin: string }} supplier */
  (supplier) => ({ ...supplier, agentName: `${supplier.id.replaceAll("-", "_")}_quotes` }),
);

/** @returns {Promise<ReturnType<typeof createStore>>} a store with Bid B loaded and the four fixture suppliers */
export async function createStoreWithBidB() {
  const bidFileName = "bid_B_goldline.csv";
  const bidFileBytes = new Uint8Array(readFileSync(new URL(`../../data/bids/${bidFileName}`, import.meta.url)));
  const parsedSchedule = parsePricingSchedule(bidFileBytes, { fileName: bidFileName });
  if (!parsedSchedule.ok) throw new Error("Bid B did not parse.");
  let runCounter = 0;
  const store = createStore({ suppliers: FIXTURE_SUPPLIERS, createRunId: () => `run-${++runCounter}` });
  store.setTender(parsedSchedule.tender);
  store.setSchedule({ fileName: bidFileName, fileSha256: await sha256Hex(bidFileBytes), lines: parsedSchedule.lines });
  return store;
}

/** The host the runtime puts on TenderLens's own trace spans (run, agent), like runtime/engine.js. */
export const TENDERLENS_TRACE_ORIGIN = "localhost:8080";

/**
 * A fake runtime chat: `#ns-input`, `#ns-send` and `.ns-inputbar[data-turn-active]`, plus the
 * trace. Pressing Send calls `onSend(turnText)`; the test then emits trace events.
 */
export function createFakeRuntimeChat() {
  const trace = new EventTarget();
  let traceSequence = 0;
  const chat = {
    trace,
    turnIsActive: false,
    chatInput: { value: "" },
    /** @type {(turnText: string) => void} */
    onSend: () => {},
    /** @param {Record<string, unknown>} detail */
    emit(detail) {
      trace.dispatchEvent(new CustomEvent("event", { detail: { seq: ++traceSequence, ...detail } }));
    },
    /** Emits a run span start for the text and returns a function that ends it. */
    startRun(/** @type {string} */ turnText) {
      const runSpanId = `run-span-${++traceSequence}`;
      chat.turnIsActive = true;
      chat.emit({ kind: "run", phase: "start", id: runSpanId, origin: TENDERLENS_TRACE_ORIGIN, input: turnText });
      return (/** @type {'ok' | 'error'} */ status = "ok") => {
        chat.turnIsActive = false;
        chat.emit({ kind: "run", phase: "end", id: runSpanId, status });
      };
    },
    documentRef: {
      /** @param {string} selector */
      querySelector(selector) {
        if (selector === ".ns-inputbar") return {};
        if (selector === '.ns-inputbar[data-turn-active="true"]') return chat.turnIsActive ? {} : null;
        if (selector === "#ns-input") return chat.chatInput;
        if (selector === "#ns-send") {
          return {
            click() {
              const turnText = chat.chatInput.value;
              chat.chatInput.value = "";
              chat.onSend(turnText);
            },
          };
        }
        return null;
      },
    },
  };
  return chat;
}

/** A receipt tap stand-in: the orchestrator only begins and ends runs on it. */
export function createFakeReceiptTap() {
  return {
    /** @type {string | null} */
    activeRunId: null,
    beginRun(/** @type {{ runId: string }} */ { runId }) {
      this.activeRunId = runId;
    },
    endRun() {
      const runId = this.activeRunId;
      this.activeRunId = null;
      return runId === null ? null : { runId, recordedOrigins: [], requestTextMismatchOrigins: [], failedOrigins: [], rejections: [] };
    },
  };
}
