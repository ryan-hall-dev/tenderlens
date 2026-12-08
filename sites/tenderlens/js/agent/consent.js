// @ts-check
/**
 * Consent and confirmation for the TenderLens agent layer (plan "Consent before the turn",
 * spike findings (c) and (h)).
 *
 * - Pre-collected consent: before Turn 1 the page shows one permission card per included
 *   market supplier with the exact request text, so reading time doesn't count against the
 *   runtime's 90-second turn deadline. Answers go into the store (`recordConsent`).
 * - Consent gate: replaces `engine.onConsent` after `boot()` resolves (mountApp sets the
 *   runtime's own hook during boot). It answers from the store only when the peer host and
 *   the exact request text match an approved card, and only ever returns an explicit
 *   "allow" or "decline": a falsy answer means allow in the runtime, and "always" would make
 *   the runtime skip this gate (and its exact-text check) for that host forever.
 * - "Always allow this site" lives in TenderLens state only. It skips the card in later
 *   checks; the gate still requires the request to be exactly the text the page built.
 * - Export confirmation: a custom `engine.onActionConfirm` that shows origin, action and the
 *   full arguments for TenderLens's own irreversible actions.
 */

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").Supplier} Supplier */
/** @typedef {import("../state.js").ConsentChoice} ConsentChoice */

/**
 * What the runtime passes to `engine.onConsent` (runtime/engine.js requestConsent).
 * `peerOrigin` is a host such as "localhost:8081", not an origin.
 * @typedef {object} RuntimeConsentInfo
 * @property {string} kind "network" for a partner network call
 * @property {string} [peerLabel]
 * @property {string} peerOrigin
 * @property {string} [requestText]
 */

/**
 * @typedef {(request: { supplier: Supplier, requestText: string, position?: { index: number, count: number } }) => Promise<ConsentChoice>} AskForConsent
 *   Shows a permission card and resolves with the visitor's choice.
 */

/**
 * @typedef {object} StoredConsentDecision
 * @property {'allow' | 'decline' | 'ask'} decision 'ask' = show a live card
 * @property {Supplier | null} supplier the market supplier at that host, if any
 * @property {string} why short reason, for diagnostics only (never shown with request text)
 */

/**
 * What the running turn tells the gate (turns.js consentTurnContext).
 * @typedef {object} ConsentTurnContext
 * @property {string[]} originsToAskThisTurn market suppliers the price-check turn may ask
 * @property {boolean} declineAllNetworkCalls true after the watchdog gave up on a turn that is
 *   still running: its late calls are declined without a card
 */

/** @type {ConsentTurnContext} */
export const NO_TURN_CONTEXT = Object.freeze({ originsToAskThisTurn: [], declineAllNetworkCalls: false });

/**
 * @param {readonly Supplier[]} suppliers
 * @param {string} peerHost
 * @returns {Supplier | null}
 */
export function findSupplierByHost(suppliers, peerHost) {
  return suppliers.find((supplier) => new URL(supplier.origin).host === peerHost) ?? null;
}

/**
 * Decides a runtime consent request from stored answers alone. Fails closed: anything that
 * is not a network call to a known, included market supplier is declined.
 * - After the watchdog gave up on a still-running turn, every network call is declined.
 * - While the price-check run is running, a stored "decline" declines whatever the text, and
 *   a supplier that isn't to be asked in this turn is declined (no card).
 * - A one-time "allow" counts only while the price-check run is running, so a later chat
 *   turn can't reuse it silently.
 * - "always" and "decline" count whenever the request text matches exactly.
 * @param {{ info: RuntimeConsentInfo, state: TenderLensState, turnContext?: ConsentTurnContext }} input
 * @returns {StoredConsentDecision}
 */
export function decideStoredConsent({ info, state, turnContext = NO_TURN_CONTEXT }) {
  if (info?.kind !== "network") return { decision: "decline", supplier: null, why: "not a partner network call" };
  if (turnContext.declineAllNetworkCalls) return { decision: "decline", supplier: null, why: "the page stopped waiting for this turn" };
  const supplier = findSupplierByHost(state.suppliers, String(info.peerOrigin ?? ""));
  if (supplier === null) return { decision: "decline", supplier: null, why: "not a market supplier" };
  if (!supplier.included) return { decision: "decline", supplier, why: "market supplier excluded" };
  const approval = state.consent.approvals[supplier.origin];
  if (state.run.status === "running") {
    if (approval?.choice === "decline") return { decision: "decline", supplier, why: "declined for this run" };
    if (!turnContext.originsToAskThisTurn.includes(supplier.origin)) return { decision: "decline", supplier, why: "not to be asked in this turn" };
  }
  if (approval === undefined || approval.requestText !== info.requestText) {
    return { decision: "ask", supplier, why: approval === undefined ? "no stored answer" : "request text differs from the approved card" };
  }
  if (approval.choice === "decline") return { decision: "decline", supplier, why: "declined on the card" };
  if (approval.choice === "always") return { decision: "allow", supplier, why: "always allowed" };
  if (state.run.status === "running") return { decision: "allow", supplier, why: "allowed for this run" };
  return { decision: "ask", supplier, why: "one-time approval is for a finished run" };
}

/**
 * Replaces `engine.onConsent`. Call after `boot()` resolves.
 * A live card's "always" is stored (for that exact text) and returned to the runtime as
 * "allow". A live "decline" during the running price check is stored as that supplier's
 * decline (so results show it as declined, and its later requests in this run are declined),
 * unless the supplier already replied: a stray request never turns a supplier that replied
 * into a declined one. Outside a run a live "decline" is returned but not stored.
 * @param {object} options
 * @param {{ onConsent: unknown }} options.engine
 * @param {TenderLensStore} options.store
 * @param {AskForConsent} options.askForConsent
 * @param {() => ConsentTurnContext} [options.turnContext] the running turn's context
 */
export function installConsentGate({ engine, store, askForConsent, turnContext = () => NO_TURN_CONTEXT }) {
  if (typeof engine.onConsent !== "function") {
    throw new Error("engine.onConsent is not set; install the consent gate after boot() resolves.");
  }
  engine.onConsent = async (/** @type {RuntimeConsentInfo} */ info) => {
    const stateBeforeCard = store.getState();
    const { decision, supplier } = decideStoredConsent({ info, state: stateBeforeCard, turnContext: turnContext() });
    if (decision !== "ask" || supplier === null) return decision;
    const requestText = String(info.requestText ?? "");
    const liveChoice = await askForConsent({ supplier, requestText });
    if (liveChoice === "always") {
      store.recordConsent({ peerOrigin: supplier.origin, requestText, choice: "always" });
      return "allow";
    }
    if (liveChoice === "allow") return "allow";
    recordLiveDeclineForRunningCheck({ store, supplier, runIdWhenAsked: stateBeforeCard.run.id, requestText });
    return "decline";
  };
}

/**
 * @param {{ store: TenderLensStore, supplier: Supplier, runIdWhenAsked: string | null, requestText: string }} options
 */
function recordLiveDeclineForRunningCheck({ store, supplier, runIdWhenAsked, requestText }) {
  const state = store.getState();
  if (state.run.status !== "running" || state.run.id !== runIdWhenAsked) return;
  if (Object.hasOwn(state.receipts, supplier.origin) || Object.hasOwn(state.receiptProblems, supplier.origin)) return;
  const recordedRequestText = state.consent.approvals[supplier.origin]?.requestText || requestText;
  if (recordedRequestText === "") return;
  store.recordConsent({ peerOrigin: supplier.origin, requestText: recordedRequestText, choice: "decline" });
}

/**
 * Shows a permission card for each included market supplier, in order, before Turn 1 and
 * records each answer for this exact request text. Suppliers marked "always" get no card;
 * their approval is renewed for this request text. Excluded suppliers get no card (the
 * gate declines them). Stops early if another run replaces this one.
 * @param {object} options
 * @param {TenderLensStore} options.store
 * @param {string} options.runId
 * @param {string} options.requestText exactly what will be sent
 * @param {AskForConsent} options.askForConsent
 * @returns {Promise<{ completed: boolean, allowedOrigins: string[], declinedOrigins: string[] }>}
 */
export async function collectConsentBeforeRun({ store, runId, requestText, askForConsent }) {
  const includedSuppliers = store.getState().suppliers.filter((supplier) => supplier.included);
  /** @type {string[]} */
  const allowedOrigins = [];
  /** @type {string[]} */
  const declinedOrigins = [];
  for (const [supplierIndex, supplier] of includedSuppliers.entries()) {
    const stateBeforeCard = store.getState();
    if (stateBeforeCard.run.id !== runId || stateBeforeCard.run.status !== "awaiting_consent") {
      return { completed: false, allowedOrigins, declinedOrigins };
    }
    const alwaysAllowed = stateBeforeCard.consent.approvals[supplier.origin]?.choice === "always";
    const choice = alwaysAllowed
      ? "always"
      : await askForConsent({ supplier, requestText, position: { index: supplierIndex + 1, count: includedSuppliers.length } });
    if (store.getState().run.id !== runId) return { completed: false, allowedOrigins, declinedOrigins };
    const recordedChoice = choice === "always" || choice === "allow" ? choice : "decline";
    store.recordConsent({ peerOrigin: supplier.origin, requestText, choice: recordedChoice });
    (recordedChoice === "decline" ? declinedOrigins : allowedOrigins).push(supplier.origin);
  }
  return { completed: true, allowedOrigins, declinedOrigins };
}

/**
 * "Forget always-allow choices": clears them in TenderLens state and anything the runtime
 * may have remembered per host (`engine.consent`, a Map of host → "always").
 * @param {{ store: TenderLensStore, engine: { consent?: { clear: () => void } } | null }} options
 */
export function forgetAlwaysAllowChoices({ store, engine }) {
  store.forgetAlwaysAllowChoices();
  engine?.consent?.clear();
}

/**
 * @typedef {object} ActionConfirmItem
 * @property {string} action
 * @property {string} [description]
 * @property {string} origin
 * @property {string} effect
 * @property {unknown} arguments
 */

/**
 * Builds the custom `engine.onActionConfirm`: a modal dialog listing, per action, the origin,
 * the action name and its full arguments as JSON. Built with DOM APIs only (Trusted Types
 * safe). Actions from any other origin go to the runtime's own dialog. When the site would
 * refuse the call anyway (`findRefusal` returns a reason), no dialog opens and the call goes
 * ahead to be refused by the action itself, so nothing irreversible happens.
 * @param {object} options
 * @param {string} options.ownOrigin this page's origin (the runtime passes each action's origin)
 * @param {(items: ActionConfirmItem[]) => Promise<boolean>} options.runtimeConfirm the runtime's own dialog
 * @param {(item: ActionConfirmItem) => string | null} options.findRefusal
 * @returns {(items: ActionConfirmItem[]) => Promise<boolean>}
 */
export function createActionConfirm({ ownOrigin, runtimeConfirm, findRefusal }) {
  return async (items) => {
    if (!Array.isArray(items) || items.length === 0) return false;
    if (items.some((item) => item.origin !== ownOrigin)) return runtimeConfirm(items);
    if (items.every((item) => findRefusal(item) !== null)) return true;
    return showActionConfirmDialog(items);
  };
}

/**
 * @param {ActionConfirmItem[]} items
 * @returns {Promise<boolean>}
 */
function showActionConfirmDialog(items) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "action-confirm";
    dialog.id = "action-confirm";
    dialog.setAttribute("aria-labelledby", "action-confirm-title");
    const heading = document.createElement("h2");
    heading.id = "action-confirm-title";
    heading.className = "action-confirm__title";
    heading.textContent = "Approve this download?";
    heading.tabIndex = -1;
    const explanation = document.createElement("p");
    explanation.textContent = "The files contain bid prices. They are saved to this device only; TenderLens sends nothing to the bidder.";
    dialog.append(heading, explanation);
    for (const item of items) {
      const summary = document.createElement("p");
      summary.className = "action-confirm__summary";
      summary.textContent = `${item.action} on ${item.origin} (${item.effect})`;
      const argumentsBlock = document.createElement("pre");
      argumentsBlock.className = "action-confirm__arguments num";
      argumentsBlock.textContent = JSON.stringify(item.arguments, null, 2);
      dialog.append(summary, argumentsBlock);
    }
    const approveButton = document.createElement("button");
    approveButton.type = "button";
    approveButton.id = "action-confirm-approve";
    approveButton.className = "button button--primary";
    approveButton.textContent = "Approve & download";
    approveButton.addEventListener("click", () => dialog.close("approve"));
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.id = "action-confirm-cancel";
    cancelButton.className = "button button--secondary";
    cancelButton.textContent = "Cancel";
    cancelButton.addEventListener("click", () => dialog.close("cancel"));
    // Escape closes as "cancel" (returnValue stays empty).
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "approve");
    });
    dialog.append(approveButton, cancelButton);
    document.body.append(dialog);
    dialog.showModal();
    heading.focus();
  });
}
