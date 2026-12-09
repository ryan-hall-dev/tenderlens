// @ts-check
/**
 * TenderLens UI shell: mounts screens 0–3 into index.html, switches views and hosts the
 * agent panel. The agent layer (site.js, task 3.2) creates the store, boots the runtime on
 * `#agent-app` and calls `mountTenderLensUi({ store })`.
 *
 * DOM contract (index.html, frozen):
 * - `#agent-app` is the runtime boot root. It holds `[data-ns-slot="header"]`,
 *   `[data-ns-slot="chat"]` and `[data-ns-slot="agents"]` (agent panel) and
 *   `[data-ns-slot="settings"]` (inside `#view-settings`).
 * - `#view-first-visit`, `#view-check`, `#view-progress`, `#view-results`, `#view-report`,
 *   `#view-settings`: one container per view; only the active one is visible.
 * - `#consent-root`: permission card mount (see consent-card.js).
 * - `#activity-log`: an `<ol>` the agent layer appends `<li>` entries to.
 *
 * Events, all dispatched on `document` as CustomEvents:
 * - `tl:start-check` (UI → agent layer), detail `{}`. Fired by "Start price check" only
 *   when every start requirement is met, so tender, schedule, settings (with reasons) and
 *   market suppliers (with exclusion reasons) are already committed to the store.
 * - `tl:draft-request` (UI → agent layer), detail `{ runId: string }`: the run whose fresh
 *   results the clarification request is for.
 * - `tl:recalculate-results` (UI → agent layer), detail `{ runId: string, reason:
 *   'excluded_match' | 'setting' | 'market_supplier' }`: a result input changed after
 *   results existed (the store has flagged them stale); recompute the fair range for that
 *   run from the stored receipts and call `store.setResults(runId, results)`.
 * - `tl:run-status` (agent layer → UI), detail `{ turn: 'price-check' | 'draft-request',
 *   status: string, message?: string, error?: string, runId?: string, recoveryAction?: … }`.
 *   `message` (or `error`) is shown as-is in a polite live region, so it must be user-safe.
 *   `recoveryAction` adds a button after it: `{kind:'open_settings', label, view:'settings'}`
 *   opens the settings view; `{kind:'retry', label?, eventName}` dispatches `eventName` again
 *   (`tl:start-check` with `{}`, any other event with `{ runId }`). Views otherwise follow the
 *   store: a run in `awaiting_consent`/`running` shows progress, new results show results.
 *
 * Everything is built with DOM APIs (no HTML strings) so the page runs under
 * `require-trusted-types-for 'script'`.
 */

import { mountCheckView } from "./check.js";
import { mountFirstVisitView } from "./first-visit.js";
import { describeMarketSupplierStatus, mountProgressView } from "./progress.js";
import { findDefaultSelectedLine, mountResultsView } from "./results.js";

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").SettingField} SettingField */
/** @typedef {import("../csv.js").ScheduleError} ScheduleError */

/** @typedef {'first-visit'|'check'|'progress'|'results'|'report'|'settings'} ViewName */
/** @typedef {'all'|'needs_explanation'|'within_range'|'not_checked'} ResultsFilter */

/**
 * @typedef {object} TenderDraft
 * @property {string} tenderNumber
 * @property {string} municipality
 * @property {string} deliveryTown
 * @property {string} bidderName
 */

/**
 * What the user can do about a failed or blocked run (js/agent/turns.js RecoveryAction).
 * @typedef {{ kind: 'open_settings', label: string, view: 'settings' } | { kind: 'retry', label?: string, eventName: string }} RecoveryAction
 */

/**
 * `tl:run-status` detail as the agent layer sends it (js/agent/turns.js RunStatusDetail).
 * @typedef {object} RunStatusDetail
 * @property {string} [turn]
 * @property {string} [status]
 * @property {string} [message]
 * @property {string} [error]
 * @property {string | null} [runId]
 * @property {RecoveryAction} [recoveryAction]
 */

/**
 * UI-only state: what the user is typing or looking at, never part of the check record.
 * @typedef {object} UiLocalState
 * @property {ViewName} activeView
 * @property {null | 'sample' | 'upload'} scheduleSource
 * @property {string | null} selectedSampleId
 * @property {boolean} signedScheduleConfirmed
 * @property {ScheduleError[]} scheduleFileErrors parsePricingSchedule errors of the last file tried
 * @property {string | null} scheduleFileName last file tried (shown with its errors)
 * @property {TenderDraft} tenderDraft
 * @property {Partial<Record<SettingField, {text: string, reason: string}>>} settingDrafts
 * @property {Record<string, {included: boolean, reason: string}>} supplierDrafts by supplier id
 * @property {ResultsFilter} resultsFilter
 * @property {number | null} selectedLine
 * @property {string | null} resultsCheckedAtText
 * @property {RunStatusDetail | null} lastRunStatus
 * @property {string | null} openPermissionCardOrigin
 */

/**
 * @typedef {object} UiStateStore
 * @property {() => UiLocalState} get
 * @property {(changes: Partial<UiLocalState>) => void} update
 * @property {(listener: (ui: UiLocalState) => void) => () => void} subscribe
 */

/**
 * Passed to every view module.
 * @typedef {object} UiContext
 * @property {TenderLensStore} store
 * @property {UiStateStore} ui
 * @property {(viewName: ViewName, options?: {moveFocus?: boolean}) => void} showView
 * @property {(reason: 'excluded_match' | 'setting' | 'market_supplier') => void} requestRecalculation
 * @property {() => void} startNewCheck
 */

/** @typedef {(state: TenderLensState, ui: UiLocalState) => void} ViewUpdater */

export const VIEW_NAMES = /** @type {const} */ (["first-visit", "check", "progress", "results", "report", "settings"]);

export const UI_EVENT_NAMES = Object.freeze({
  startCheck: "tl:start-check",
  draftRequest: "tl:draft-request",
  recalculateResults: "tl:recalculate-results",
  runStatus: "tl:run-status",
  /** Internal to the UI: consent-card.js reports which permission card is open. */
  permissionCard: "tl:permission-card",
});

/** @type {Record<ViewName, string>} */
const VIEW_DOCUMENT_TITLES = {
  "first-visit": "Check a bid · TenderLens",
  check: "Check a bid · TenderLens",
  progress: "Asking market suppliers · TenderLens",
  results: "Check results · TenderLens",
  report: "Evidence report · TenderLens",
  settings: "AI model settings · TenderLens",
};

/** Views that belong to "Check a bid" in the header navigation. */
const CHECK_A_BID_VIEWS = new Set(["first-visit", "check", "progress", "results", "report"]);
/** Views that show the agent panel (runtime chat) next to the content. */
const AGENT_PANEL_VIEWS = new Set(["progress", "results"]);

// ---------------------------------------------------------------------------
// DOM helpers shared by the view modules
// ---------------------------------------------------------------------------

/**
 * @typedef {object} ElementOptions
 * @property {string} [className]
 * @property {string} [text] textContent (never parsed as HTML)
 * @property {Record<string, string | number | boolean | null | undefined>} [attributes]
 *   `true` sets an empty attribute; `false`, null and undefined skip it.
 * @property {Record<string, (event: any) => void>} [listeners]
 */

/**
 * Creates an element with DOM APIs only (Trusted Types safe).
 * @param {string} tagName
 * @param {ElementOptions} [options]
 * @param {Array<Node | string | null | undefined | false>} [children]
 * @returns {any} The element; callers cast it when they need a specific type.
 */
export function createElement(tagName, options = {}, children = []) {
  const element = document.createElement(tagName);
  if (options.className) element.className = options.className;
  if (options.text !== undefined) element.textContent = options.text;
  for (const [attributeName, attributeValue] of Object.entries(options.attributes ?? {})) {
    if (attributeValue === false || attributeValue === null || attributeValue === undefined) continue;
    element.setAttribute(attributeName, attributeValue === true ? "" : String(attributeValue));
  }
  for (const [eventName, listener] of Object.entries(options.listeners ?? {})) {
    element.addEventListener(eventName, listener);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child);
  }
  return element;
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** @type {Record<string, {style: 'stroke' | 'fill', strokeWidth?: string, shapes: Array<[string, Record<string, string>]>}>} */
const ICON_SHAPES = {
  upload: { style: "stroke", strokeWidth: "1.8", shapes: [["path", { d: "M12 16V4M7 9l5-5 5 5" }], ["path", { d: "M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" }]] },
  octagon: { style: "fill", shapes: [["path", { d: "M8 2h8l6 6v8l-6 6H8l-6-6V8z" }]] },
  triangle: { style: "fill", shapes: [["path", { d: "M12 2l11 20H1z" }]] },
  tick: { style: "stroke", strokeWidth: "3", shapes: [["path", { d: "M4 12l5 5L20 6" }]] },
  minusCircle: { style: "stroke", strokeWidth: "2.5", shapes: [["circle", { cx: "12", cy: "12", r: "9" }], ["path", { d: "M8 12h8" }]] },
  shield: { style: "stroke", strokeWidth: "2", shapes: [["path", { d: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" }], ["path", { d: "M9 12l2 2 4-4" }]] },
};

/**
 * A decorative SVG icon (aria-hidden) drawn in `currentColor`.
 * @param {keyof typeof ICON_SHAPES} iconName
 * @param {number} [sizePixels]
 * @returns {SVGSVGElement}
 */
export function createIcon(iconName, sizePixels = 16) {
  const icon = ICON_SHAPES[iconName];
  if (!icon) throw new Error(`createIcon: unknown icon "${iconName}".`);
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("width", String(sizePixels));
  svg.setAttribute("height", String(sizePixels));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (icon.style === "fill") {
    svg.setAttribute("fill", "currentColor");
  } else {
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", icon.strokeWidth ?? "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
  }
  for (const [shapeName, shapeAttributes] of icon.shapes) {
    const shape = document.createElementNS(SVG_NAMESPACE, shapeName);
    for (const [attributeName, attributeValue] of Object.entries(shapeAttributes)) shape.setAttribute(attributeName, attributeValue);
    svg.append(shape);
  }
  return svg;
}

/**
 * Integer cents as Rand, e.g. 40035500 → "R400,355.00".
 * @param {number} cents
 * @returns {string}
 */
export function formatRandFromCents(cents) {
  if (!Number.isSafeInteger(cents)) throw new Error(`formatRandFromCents needs whole cents, got ${cents}.`);
  const sign = cents < 0 ? "-" : "";
  const absoluteCents = Math.abs(cents);
  const wholeRands = String(Math.floor(absoluteCents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const remainingCents = String(absoluteCents % 100).padStart(2, "0");
  return `${sign}R${wholeRands}.${remainingCents}`;
}

/**
 * Basis points as a percentage number without the sign, e.g. 1000 → "10", 1250 → "12.5".
 * @param {number} basisPoints
 * @returns {string}
 */
export function formatPercentFromBasisPoints(basisPoints) {
  const wholePercent = Math.floor(basisPoints / 100);
  const fraction = String(basisPoints % 100).padStart(2, "0").replace(/0+$/, "");
  return fraction === "" ? String(wholePercent) : `${wholePercent}.${fraction}`;
}

/**
 * Finds a required element or fails with the DOM contract it breaks.
 * @param {string} selector
 * @param {ParentNode} [scope]
 * @returns {HTMLElement}
 */
export function requireElement(selector, scope = document) {
  const element = scope.querySelector(selector);
  if (!(element instanceof HTMLElement)) {
    throw new Error(`TenderLens UI: ${selector} is missing from the page (see the DOM contract in js/ui/shell.js).`);
  }
  return element;
}

/**
 * Dispatches a TenderLens CustomEvent on `document`.
 * @param {string} eventName
 * @param {object} detail
 */
export function dispatchUiEvent(eventName, detail) {
  document.dispatchEvent(new CustomEvent(eventName, { detail }));
}

const NEW_TAB_NOTE_CLASS_NAME = "new-tab-note";

/**
 * Makes a link open in a new tab (with a visually hidden "(opens in a new tab)" for screen
 * readers), or back into a normal link.
 * @param {HTMLAnchorElement} link
 * @param {boolean} opensInNewTab
 */
export function setLinkOpensInNewTab(link, opensInNewTab) {
  const existingNote = link.querySelector(`.${NEW_TAB_NOTE_CLASS_NAME}`);
  if (opensInNewTab) {
    link.target = "_blank";
    link.rel = "noopener";
    if (!existingNote) link.append(createElement("span", { className: `visually-hidden ${NEW_TAB_NOTE_CLASS_NAME}`, text: " (opens in a new tab)" }));
  } else {
    link.removeAttribute("target");
    link.removeAttribute("rel");
    existingNote?.remove();
  }
}

/**
 * Display label for the bid: sample bids say "(fictional)" on first mention.
 * @param {TenderLensState} state
 * @param {UiLocalState} ui
 * @returns {string}
 */
export function describeBidForHeading(state, ui) {
  const bidderName = state.tender?.bidderName ?? "Bidder not named";
  if (ui.scheduleSource !== "sample") return bidderName;
  const sampleLabel = ui.selectedSampleId === "bid-a" ? "Bid A" : "Bid B";
  return `${sampleLabel} — ${bidderName} (fictional)`;
}

// ---------------------------------------------------------------------------
// UI-local state
// ---------------------------------------------------------------------------

/**
 * @param {UiLocalState} initialState
 * @returns {UiStateStore}
 */
function createUiStateStore(initialState) {
  let uiState = initialState;
  /** @type {Set<(ui: UiLocalState) => void>} */
  const listeners = new Set();
  return {
    get: () => uiState,
    update(changes) {
      uiState = { ...uiState, ...changes };
      for (const listener of [...listeners]) listener(uiState);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** @returns {Omit<UiLocalState, 'activeView' | 'lastRunStatus' | 'openPermissionCardOrigin'>} */
function blankCheckUiState() {
  return {
    scheduleSource: null,
    selectedSampleId: null,
    signedScheduleConfirmed: false,
    scheduleFileErrors: [],
    scheduleFileName: null,
    tenderDraft: { tenderNumber: "", municipality: "", deliveryTown: "", bidderName: "" },
    settingDrafts: {},
    supplierDrafts: {},
    resultsFilter: "all",
    selectedLine: null,
    resultsCheckedAtText: null,
  };
}

// ---------------------------------------------------------------------------
// Mount
// ---------------------------------------------------------------------------

let isMounted = false;

/** bid_checker and report_writer; tender_lens.hocon adds one asker agent per market supplier. */
const AGENTS_BESIDES_SUPPLIER_ASKERS = 2;

/**
 * The agent panel's subtitle, with TenderLens's agent count (checked against the built
 * network in sites/tenderlens/tests/agentified.test.mjs).
 * @param {number} marketSupplierCount
 * @returns {string}
 */
export function describeAgentPanelSubtitle(marketSupplierCount) {
  return `Runs in your browser · ${AGENTS_BESIDES_SUPPLIER_ASKERS + marketSupplierCount} agents · ${marketSupplierCount} market supplier sites`;
}

/**
 * Mounts the TenderLens UI. Call once, after the store exists (the runtime may boot before
 * or after; the slots are static markup).
 * @param {{ store: TenderLensStore }} options
 * @returns {{ showView: (viewName: ViewName) => void, getActiveView: () => ViewName }}
 */
export function mountTenderLensUi({ store }) {
  if (isMounted) throw new Error("mountTenderLensUi: the UI is already mounted.");
  if (!store || typeof store.getState !== "function" || typeof store.subscribe !== "function") {
    throw new Error("mountTenderLensUi: pass the TenderLens store from createStore().");
  }
  /** @type {Record<ViewName, HTMLElement>} */
  const viewContainers = /** @type {Record<ViewName, HTMLElement>} */ (
    Object.fromEntries(VIEW_NAMES.map((viewName) => [viewName, requireElement(`#view-${viewName}`)]))
  );
  const agentPanelElement = requireElement("#agent-panel");
  for (const selector of ["#agent-app", "#consent-root", "#activity-log", '[data-ns-slot="settings"]', '[data-ns-slot="chat"]']) {
    requireElement(selector);
  }
  isMounted = true;

  const initialState = store.getState();
  const ui = createUiStateStore({
    ...blankCheckUiState(),
    activeView: takeInitialViewFromLocationHash() ?? (initialState.schedule ? "check" : "first-visit"),
    lastRunStatus: null,
    openPermissionCardOrigin: null,
  });

  /**
   * @param {ViewName} viewName
   * @param {{moveFocus?: boolean}} [options]
   */
  function showView(viewName, { moveFocus = true } = {}) {
    if (!VIEW_NAMES.includes(viewName)) throw new Error(`showView: unknown view "${viewName}".`);
    for (const name of VIEW_NAMES) viewContainers[name].hidden = name !== viewName;
    agentPanelElement.hidden = !AGENT_PANEL_VIEWS.has(viewName);
    document.title = VIEW_DOCUMENT_TITLES[viewName];
    updateHeaderNavigation(viewName);
    if (ui.get().activeView !== viewName) ui.update({ activeView: viewName });
    if (moveFocus) focusViewHeading(viewContainers[viewName]);
  }

  /** @param {'excluded_match' | 'setting' | 'market_supplier'} reason */
  function requestRecalculation(reason) {
    const state = store.getState();
    if (state.results === null || state.run.id === null) return;
    dispatchUiEvent(UI_EVENT_NAMES.recalculateResults, { runId: state.run.id, reason });
  }

  function startNewCheck() {
    store.resetForNewCheck();
    ui.update({ ...blankCheckUiState(), lastRunStatus: null });
    showView("check");
  }

  /** @type {UiContext} */
  const context = { store, ui, showView, requestRecalculation, startNewCheck };

  /** @type {ViewUpdater[]} */
  const viewUpdaters = [
    mountFirstVisitView(viewContainers["first-visit"], context),
    mountCheckView(viewContainers.check, context),
    mountProgressView(viewContainers.progress, context),
    mountResultsView(viewContainers.results, context),
    mountAgentPanel(agentPanelElement, context),
    mountRunStatusMessage(requireElement("#run-status-message"), context),
    mountLeavingPageLinks(),
  ];
  wireHeader(context);

  let previousState = initialState;
  const renderAll = () => {
    const state = store.getState();
    const uiState = ui.get();
    for (const updateView of viewUpdaters) updateView(state, uiState);
  };
  store.subscribe((state) => {
    followRunIntoViews(previousState, state, context);
    previousState = state;
    renderAll();
  });
  ui.subscribe(renderAll);
  document.addEventListener(UI_EVENT_NAMES.runStatus, (event) => {
    const detail = /** @type {CustomEvent<RunStatusDetail>} */ (event).detail ?? {};
    ui.update({ lastRunStatus: detail });
  });
  document.addEventListener(UI_EVENT_NAMES.permissionCard, (event) => {
    const detail = /** @type {CustomEvent<{origin: string, open: boolean}>} */ (event).detail;
    ui.update({ openPermissionCardOrigin: detail.open ? detail.origin : null });
  });

  requireElement("#app-loading").remove();
  showView(ui.get().activeView, { moveFocus: false });
  renderAll();
  return { showView, getActiveView: () => ui.get().activeView };
}

/**
 * The static pages (how it works, verify) link to `./#settings` for "AI model settings".
 * Returns "settings" for that hash and removes it from the address bar, so a reload later
 * doesn't jump back to settings; null for any other hash.
 * @returns {ViewName | null}
 */
function takeInitialViewFromLocationHash() {
  if (location.hash !== "#settings") return null;
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  return "settings";
}

/**
 * Moves views along with the run: permission cards and progress while it runs, results
 * when they arrive.
 * @param {TenderLensState} previousState
 * @param {TenderLensState} state
 * @param {UiContext} context
 */
function followRunIntoViews(previousState, state, context) {
  const runIsActive = state.run.status === "awaiting_consent" || state.run.status === "running";
  if (runIsActive && (state.run.id !== previousState.run.id || state.run.status !== previousState.run.status)) {
    if (context.ui.get().activeView !== "progress") context.showView("progress");
  }
  if (state.results !== null && previousState.results === null) {
    context.ui.update({
      resultsCheckedAtText: new Date().toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" }),
      resultsFilter: "all",
      selectedLine: findDefaultSelectedLine(state.results),
    });
    context.showView("results");
  }
}

/** @param {HTMLElement} viewContainer */
function focusViewHeading(viewContainer) {
  const heading = viewContainer.querySelector("h1") ?? viewContainer;
  if (!(heading instanceof HTMLElement)) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus();
}

/** @param {ViewName} activeView */
function updateHeaderNavigation(activeView) {
  const checkABidLink = requireElement("#nav-check-a-bid");
  if (CHECK_A_BID_VIEWS.has(activeView)) checkABidLink.setAttribute("aria-current", "page");
  else checkABidLink.removeAttribute("aria-current");
  const aiModelButton = requireElement("#ai-model-button");
  aiModelButton.classList.toggle("is-active", activeView === "settings");
}

/** @param {UiContext} context */
function wireHeader({ store, showView }) {
  const goToCheckFlow = (/** @type {Event} */ event) => {
    event.preventDefault();
    const state = store.getState();
    if (state.run.status === "awaiting_consent" || state.run.status === "running") showView("progress");
    else if (state.results !== null) showView("results");
    else if (state.schedule !== null) showView("check");
    else showView("first-visit");
  };
  requireElement("#nav-check-a-bid").addEventListener("click", goToCheckFlow);
  requireElement("#app-logo-link").addEventListener("click", goToCheckFlow);
  requireElement("#ai-model-button").addEventListener("click", () => showView("settings"));
}

/**
 * The header's "Verify a report" and "How it works" open in a new tab while a check is
 * running or its results exist, so following them never loses the check (nothing is
 * persisted); otherwise they are normal links.
 * @returns {ViewUpdater}
 */
function mountLeavingPageLinks() {
  const leavingPageLinks = ["verify.html", "how-it-works.html"].map(
    (href) => /** @type {HTMLAnchorElement} */ (requireElement(`.app-header__nav a[href="${href}"]`)),
  );
  return (state) => {
    const checkIsOnScreen = state.results !== null || state.run.status === "awaiting_consent" || state.run.status === "running";
    for (const link of leavingPageLinks) setLinkOpensInNewTab(link, checkIsOnScreen);
  };
}

/**
 * Shows the agent layer's latest `tl:run-status` message in the page-level live region, and
 * its recovery action as a button right after it (outside the live region, so only the
 * message is announced). The region sits above every view, failed-run progress included.
 * @param {HTMLElement} messageElement
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
function mountRunStatusMessage(messageElement, { store, ui, showView }) {
  const actionButton = createElement("button", {
    className: "button button--secondary",
    attributes: { type: "button", id: "run-status-action", "aria-describedby": messageElement.id },
    listeners: {
      click: () => {
        const runStatus = ui.get().lastRunStatus;
        const recoveryAction = runStatus?.recoveryAction;
        if (!recoveryAction) return;
        if (recoveryAction.kind === "open_settings") {
          showView("settings", { moveFocus: true });
          return;
        }
        // One retry per failure: the agent layer publishes a fresh status for the new attempt.
        ui.update({ lastRunStatus: { ...runStatus, recoveryAction: undefined } });
        const runId = runStatus.runId ?? store.getState().run.id;
        dispatchUiEvent(recoveryAction.eventName, recoveryAction.eventName === UI_EVENT_NAMES.startCheck ? {} : { runId });
      },
    },
  });
  const actions = createElement("div", { className: "run-status__actions" }, [actionButton]);
  messageElement.after(actions);

  return (_state, uiState) => {
    const text = uiState.lastRunStatus?.message ?? uiState.lastRunStatus?.error ?? "";
    if (messageElement.textContent !== text) messageElement.textContent = text;
    messageElement.hidden = text === "";
    messageElement.dataset.status = uiState.lastRunStatus?.status ?? "";
    const recoveryAction = uiState.lastRunStatus?.recoveryAction;
    actions.hidden = text === "" || !recoveryAction;
    if (recoveryAction) actionButton.textContent = recoveryAction.label || (recoveryAction.kind === "retry" ? "Try again" : "Open AI model settings");
  };
}

/**
 * Agent panel around the runtime slots: header with status, market supplier replies and the
 * "Draft clarification request" action. The slots themselves stay as the runtime filled them.
 * @param {HTMLElement} panelElement
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
function mountAgentPanel(panelElement, { showView }) {
  const statusText = requireElement("#agent-panel-status", panelElement);
  const statusDot = requireElement("#agent-panel-status-dot", panelElement);
  const subtitle = requireElement("#agent-panel-subtitle", panelElement);
  const actionsElement = requireElement("#agent-panel-actions", panelElement);

  const marketSupplierList = createElement("ul", { className: "partner-list", attributes: { "aria-label": "Market supplier replies" } });
  // Secondary: the results band's "Draft clarification request" is the one primary next step.
  const draftButton = createElement("button", {
    className: "button button--secondary",
    text: "Draft clarification request",
    attributes: { type: "button", "aria-describedby": "draft-request-note" },
  });
  const draftNote = createElement("p", { className: "field-help", attributes: { id: "draft-request-note" } });
  actionsElement.replaceChildren(marketSupplierList, createElement("div", { className: "agent-panel__buttons" }, [draftButton]), draftNote);

  /** @type {TenderLensState | null} */
  let latestState = null;
  draftButton.addEventListener("click", () => {
    const state = latestState;
    if (!state || !canDraftRequest(state) || state.run.id === null) return;
    dispatchUiEvent(UI_EVENT_NAMES.draftRequest, { runId: state.run.id });
    showView("report");
  });

  return (state) => {
    latestState = state;
    const runIsActive = state.run.status === "awaiting_consent" || state.run.status === "running";
    statusText.textContent = runIsActive ? "Working" : "Ready";
    statusDot.dataset.tone = runIsActive ? "amber" : "green";
    subtitle.textContent = describeAgentPanelSubtitle(state.suppliers.length);
    marketSupplierList.replaceChildren(
      ...state.suppliers.map((supplier) => {
        const { tone, text } = describeMarketSupplierStatus(supplier, state, null);
        return createElement("li", { className: "partner-list__item" }, [
          createElement("span", { className: "status-dot", attributes: { "data-tone": tone, "aria-hidden": "true" } }),
          createElement("span", { className: "partner-list__name", text: supplier.name }),
          createElement("span", { className: "partner-list__status", text }),
        ]);
      }),
    );
    const draftAllowed = canDraftRequest(state);
    draftButton.disabled = !draftAllowed;
    draftNote.textContent = draftAllowed
      ? "The agent drafts a neutral request for the lines above the fair range. You approve it before anything is downloaded."
      : state.resultsAreStale
        ? "Waiting for the fair ranges to be recalculated."
        : "Available once the price check has finished.";
  };
}

/**
 * True when the clarification request can be drafted for the current results.
 * @param {TenderLensState} state
 */
export function canDraftRequest(state) {
  return state.results !== null && !state.resultsAreStale && state.run.status === "done";
}

