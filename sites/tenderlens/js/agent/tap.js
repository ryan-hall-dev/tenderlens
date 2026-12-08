// @ts-check
/**
 * ADR 0001 receipt tap: wraps the runtime's `engine.actions.execute` (ActionRegistry in
 * runtime/actions.js) once, after boot, to capture the raw `quote_items` results that market
 * supplier bridges return. Prices therefore reach the fair-range rules exactly as the
 * supplier's code produced them, never retyped by the AI model. Wraps, never patches.
 *
 * Runtime receipts carry neither the origin nor the arguments, so both come from the plan:
 * origin = `new URL(plan[i].entry.base).origin`, arguments = `plan[i].args`.
 *
 * The tap records only while a price-check run is active (keyed by run id), only
 * `status: "succeeded"` replies, at most one per origin per run, and only through the
 * store's `recordReceipt`, which accepts included market suppliers only and validates the
 * receipt (an invalid one becomes "couldn't read reply"). Later chat turns can never change
 * results after the fingerprint is computed.
 */

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */

/**
 * @typedef {object} PlanStep
 * @property {{ name: string, base: string }} entry
 * @property {any} args
 */

/**
 * @typedef {object} TapRejection
 * @property {string} origin
 * @property {string} reason
 */

/**
 * What the tap saw during one run, beyond the receipts it handed to the store.
 * @typedef {object} TapRunReport
 * @property {string} runId
 * @property {string[]} recordedOrigins replies handed to the store (valid or not)
 * @property {string[]} requestTextMismatchOrigins the model sent other text than the page built
 * @property {Array<{origin: string, status: string}>} failedOrigins replies with a status other than "succeeded"
 * @property {TapRejection[]} rejections replies the tap did not hand to the store, with why
 */

const SUCCEEDED_STATUS = "succeeded";

export class ReceiptTap {
  /**
   * @param {object} options
   * @param {{ execute: Function }} options.actionRegistry `engine.actions`
   * @param {Pick<TenderLensStore, "recordReceipt">} options.store
   * @param {string} [options.actionName]
   */
  constructor({ actionRegistry, store, actionName = "quote_items" }) {
    if (!actionRegistry || typeof actionRegistry.execute !== "function") {
      throw new Error("ReceiptTap needs engine.actions (an ActionRegistry with execute); install it after boot() resolves.");
    }
    if (!store || typeof store.recordReceipt !== "function") throw new Error("ReceiptTap needs the TenderLens store.");
    this.actionRegistry = actionRegistry;
    this.store = store;
    this.actionName = actionName;
    this.isInstalled = false;
    /** @type {null | (TapRunReport & { expectedRequestText: string })} */
    this.activeRun = null;
  }

  /** Wraps `execute` once. Receipts go back to the runtime unchanged. */
  install() {
    if (this.isInstalled) throw new Error("The receipt tap is already installed.");
    const originalExecute = this.actionRegistry.execute.bind(this.actionRegistry);
    this.actionRegistry.execute = async (/** @type {PlanStep[]} */ plan, /** @type {unknown} */ confirm, /** @type {unknown} */ invocationId) => {
      const receipts = await originalExecute(plan, confirm, invocationId);
      try {
        this.inspectExecution(plan, receipts);
      } catch (error) {
        // Never break the runtime's own result flow; a missed receipt shows as "no reply".
        console.error("TenderLens receipt tap failed to inspect an action result.", error);
      }
      return receipts;
    };
    this.isInstalled = true;
  }

  /**
   * Starts capturing for a price-check run. Replaces any earlier run.
   * @param {{ runId: string, expectedRequestText: string }} run
   */
  beginRun({ runId, expectedRequestText }) {
    if (typeof runId !== "string" || runId === "") throw new Error("beginRun needs the run id.");
    if (typeof expectedRequestText !== "string" || expectedRequestText === "") throw new Error("beginRun needs the expected request text.");
    this.activeRun = { runId, expectedRequestText, recordedOrigins: [], requestTextMismatchOrigins: [], failedOrigins: [], rejections: [] };
  }

  /**
   * Stops capturing and returns what the tap saw.
   * @returns {TapRunReport | null} null when no run was active
   */
  endRun() {
    const finishedRun = this.activeRun;
    this.activeRun = null;
    if (finishedRun === null) return null;
    return {
      runId: finishedRun.runId,
      recordedOrigins: finishedRun.recordedOrigins,
      requestTextMismatchOrigins: finishedRun.requestTextMismatchOrigins,
      failedOrigins: finishedRun.failedOrigins,
      rejections: finishedRun.rejections,
    };
  }

  /**
   * @param {PlanStep[]} plan
   * @param {Array<{ status?: string, result?: unknown }> | null} receipts null when the visitor declined a confirmation
   */
  inspectExecution(plan, receipts) {
    if (!Array.isArray(plan) || !Array.isArray(receipts)) return;
    receipts.forEach((receipt, stepIndex) => {
      const planStep = plan[stepIndex];
      if (planStep?.entry?.name !== this.actionName) return;
      this.considerReceipt({ origin: originOfEntryBase(planStep.entry.base), args: planStep.args, receipt });
    });
  }

  /**
   * @param {{ origin: string, args: any, receipt: { status?: string, result?: unknown } }} candidate
   * @returns {{ handedToStore: boolean, reason: string }}
   */
  considerReceipt({ origin, args, receipt }) {
    const run = this.activeRun;
    if (run === null) return { handedToStore: false, reason: "no price-check run is active" };
    const reject = (/** @type {string} */ reason) => {
      run.rejections.push({ origin, reason });
      return { handedToStore: false, reason };
    };
    if (origin === "") return reject("the action has no valid origin");
    if (receipt?.status !== SUCCEEDED_STATUS) {
      run.failedOrigins.push({ origin, status: String(receipt?.status) });
      return reject(`the reply status is ${String(receipt?.status)}`);
    }
    if (run.recordedOrigins.includes(origin)) return reject("a reply from this origin was already captured in this run");
    if (args?.request_text !== run.expectedRequestText && !run.requestTextMismatchOrigins.includes(origin)) {
      // Still recorded: computeFairRange then marks the reply "couldn't read reply" because
      // it answers a different request; this list lets the page say why.
      run.requestTextMismatchOrigins.push(origin);
    }
    const outcome = this.store.recordReceipt(run.runId, origin, receipt.result);
    if (!outcome.applied && outcome.reason !== "invalid_receipt") return reject(outcome.reason);
    run.recordedOrigins.push(origin);
    return { handedToStore: true, reason: outcome.applied ? "" : outcome.reason };
  }
}

/**
 * @param {unknown} entryBase
 * @returns {string} the origin, or "" when the base is not an http(s) URL
 */
function originOfEntryBase(entryBase) {
  try {
    const url = new URL(String(entryBase));
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : "";
  } catch {
    return "";
  }
}
