// ADR 0001 receipt tap: wraps engine.actions.execute (ActionRegistry.prototype.execute
// in runtime/actions.js) to capture raw quote_items receipts. Wraps, never patches.
import { REQUEST_FORMAT_HEADER } from "./request-format.js";

const MATCH_KINDS = new Set(["exact", "close", "none"]);
const CENTS_FIELDS = ["unitPriceExclVatCents", "deliveryCents", "deliveryPerUnitCents", "deliveredInclVatCents"];

/** @param {unknown} value */
function isNonNegativeInteger(value) {
  return Number.isInteger(value) && /** @type {number} */ (value) >= 0;
}

/**
 * Schema check for a quote_items result (plan: Interface contracts, Receipt).
 * @param {any} result
 * @param {any} args
 * @returns {string} "" when valid, else the reason
 */
export function quoteReceiptProblem(result, args) {
  if (!result || typeof result !== "object") return "result is not an object";
  if (result.format !== REQUEST_FORMAT_HEADER) return "wrong format";
  if (typeof result.supplierId !== "string" || !result.supplierId) return "missing supplierId";
  if (typeof result.town !== "string") return "missing town";
  if (result.request_text !== args?.request_text) return "result.request_text differs from the sent request_text";
  if (!Array.isArray(result.items) || result.items.length === 0) return "no items";
  for (const item of result.items) {
    if (!Number.isInteger(item?.line) || !MATCH_KINDS.has(item.match)) return `item line ${item?.line} has a bad line or match`;
    if (CENTS_FIELDS.some((field) => !isNonNegativeInteger(item[field]))) return `item line ${item.line} has a non-integer cents field`;
  }
  return "";
}

export class ReceiptTap {
  /**
   * @param {{execute: Function}} actionRegistry engine.actions
   * @param {{actionName: string}} options
   */
  constructor(actionRegistry, { actionName }) {
    this.actionRegistry = actionRegistry;
    this.actionName = actionName;
    this.isInstalled = false;
    /** @type {null | {runId: string, includedOrigins: Set<string>, receiptsByOrigin: Map<string, any>, rejections: any[]}} */
    this.activeRun = null;
    /** Rejections seen while no run was active (kept for diagnostics). */
    this.rejectionsOutsideRuns = [];
  }

  install() {
    if (this.isInstalled) throw new Error("Receipt tap is already installed.");
    const originalExecute = this.actionRegistry.execute.bind(this.actionRegistry);
    this.actionRegistry.execute = async (plan, confirm, invocationId) => {
      const receipts = await originalExecute(plan, confirm, invocationId);
      this.inspectExecution(plan, receipts);
      return receipts;
    };
    this.isInstalled = true;
  }

  /** @param {string} runId @param {string[]} includedOrigins */
  beginRun(runId, includedOrigins) {
    this.activeRun = { runId, includedOrigins: new Set(includedOrigins), receiptsByOrigin: new Map(), rejections: [] };
  }

  endRun() {
    const finishedRun = this.activeRun;
    this.activeRun = null;
    return finishedRun;
  }

  /** @param {Array<{entry: any, args: any}>} plan @param {any[] | null} receipts */
  inspectExecution(plan, receipts) {
    // receipts is null when the visitor declined the confirmation: nothing ran.
    for (const [index, receipt] of (receipts ?? []).entries()) {
      const planStep = plan[index];
      if (!planStep) continue;
      if (planStep.entry.name !== this.actionName) continue;
      this.considerReceipt({ origin: new URL(planStep.entry.base).origin, actionName: planStep.entry.name, args: planStep.args, receipt });
    }
  }

  /**
   * @param {{origin: string, actionName: string, args: any, receipt: any}} candidate
   * @returns {{accepted: boolean, reason: string}}
   */
  considerReceipt({ origin, actionName, args, receipt }) {
    const reason = this.rejectionReason({ origin, actionName, args, receipt });
    const run = this.activeRun;
    if (reason) {
      const rejection = { origin, reason, runId: run?.runId ?? null };
      console.warn("Receipt tap rejected a receipt:", rejection);
      (run ? run.rejections : this.rejectionsOutsideRuns).push(rejection);
      return { accepted: false, reason };
    }
    run?.receiptsByOrigin.set(origin, { origin, args, result: receipt.result, requestId: receipt.requestId });
    return { accepted: true, reason: "" };
  }

  /** @param {{origin: string, actionName: string, args: any, receipt: any}} candidate */
  rejectionReason({ origin, actionName, args, receipt }) {
    const run = this.activeRun;
    if (!run) return "no price-check run is active";
    if (actionName !== this.actionName) return `not ${this.actionName}`;
    if (receipt?.status !== "succeeded") return `status is ${receipt?.status}`;
    if (!run.includedOrigins.has(origin)) return `origin ${origin} is not an included supplier`;
    if (run.receiptsByOrigin.has(origin)) return `a receipt from ${origin} was already captured in this run`;
    return quoteReceiptProblem(receipt.result, args);
  }
}
