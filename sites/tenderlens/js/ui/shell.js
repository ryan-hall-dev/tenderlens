// @ts-check
/**
 * TenderLens UI shell: mounts the views into index.html, switches views and hosts the
 * agent panel. The agent layer (site.js, task 3.2) creates the store, boots the runtime on
 * `#agent-app` and calls `mountTenderLensUi({ store })`.
 *
 * DOM contract (index.html, frozen):
 * - `#agent-app` is the runtime boot root. It holds `[data-ns-slot="header"]`,
 *   `[data-ns-slot="chat"]` and `[data-ns-slot="agents"]` (agent panel) and
 *   `[data-ns-slot="settings"]` (inside `#view-settings`).
 * - `#view-first-visit`, `#view-ready`, `#view-progress`, `#view-results`, `#view-report`,
 *   `#view-settings`: one container per view; only the active one is visible. `<body>`
 *   carries `data-active-view` so the CSS can lay out a view edge to edge.
 * - `#run-status-message` (visible bar for problems and actions) and `#run-status-announcer`
 *   (visually hidden live region for progress news): see mountRunStatusMessage.
 * - `#app-logo-link` (top bar) returns to the check flow: the view that fits the check.
 * - `#consent-root`: permission card mount (see consent-card.js).
 * - `#activity-log`: an `<ol>` the agent layer appends `<li>` entries to.
 *
 * Events, all dispatched on `document` as CustomEvents:
 * - `tl:start-check` (UI → agent layer), detail `{}`. Fired by "Check prices" only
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

import { mountFirstVisitView } from "./first-visit.js";
import { mountProgressView } from "./progress.js";
import { mountReadyView } from "./ready-view.js";
import { findDefaultSelectedLine, mountResultsView } from "./results.js";

/** @typedef {import("../state.js").TenderLensStore} TenderLensStore */
/** @typedef {import("../state.js").TenderLensState} TenderLensState */
/** @typedef {import("../state.js").SettingField} SettingField */
/** @typedef {import("../csv.js").ScheduleError} ScheduleError */
/** @typedef {import("../csv.js").RequiredTenderFieldName} RequiredTenderFieldName */

/** @typedef {'first-visit'|'ready'|'progress'|'results'|'report'|'settings'} ViewName */
/** @typedef {'all'|'needs_explanation'|'significantly_above'|'above_range'|'within_range'|'not_checked'} ResultsFilter */

/**
 * @typedef {object} TenderDraft
 * @property {string} tenderNumber
 * @property {string} municipality
 * @property {string} tenderDescription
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
 * @property {Array<{code: string, message: string}>} [issues] problems the user should know about (e.g. a declined supplier)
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
 * @property {RequiredTenderFieldName[]} missingTenderFields tender details the loaded file left out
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

export const VIEW_NAMES = /** @type {const} */ (["first-visit", "ready", "progress", "results", "report", "settings"]);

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
  ready: "Ready to check · TenderLens",
  progress: "Asking market suppliers · TenderLens",
  results: "Check results · TenderLens",
  report: "Evidence report · TenderLens",
  settings: "AI model settings · TenderLens",
};

/** Views that show the agent panel (runtime chat) next to the content; on the others the header's "Ask the agent" opens it. */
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
  dropArrow: { style: "stroke", strokeWidth: "2.4", shapes: [["path", { d: "M12 3v14" }], ["path", { d: "M5.5 11l6.5 6.5 6.5-6.5" }], ["path", { d: "M4 21h16" }]] },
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
    missingTenderFields: [],
    tenderDraft: { tenderNumber: "", municipality: "", tenderDescription: "", deliveryTown: "", bidderName: "" },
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
  const askAgentButton = mountAskAgentButton(agentPanelElement);
  for (const selector of ["#agent-app", "#consent-root", "#activity-log", '[data-ns-slot="settings"]', '[data-ns-slot="chat"]']) {
    requireElement(selector);
  }
  isMounted = true;

  const initialState = store.getState();
  const ui = createUiStateStore({
    ...blankCheckUiState(),
    activeView: takeInitialViewFromLocationHash() ?? (initialState.schedule ? "ready" : "first-visit"),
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
    askAgentButton.showAgentPanelForView(viewName);
    document.title = VIEW_DOCUMENT_TITLES[viewName];
    markActiveViewInPage(viewName);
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
    showView("first-visit");
  }

  /** @type {UiContext} */
  const context = { store, ui, showView, requestRecalculation, startNewCheck };

  /** @type {ViewUpdater[]} */
  const viewUpdaters = [
    mountFirstVisitView(viewContainers["first-visit"], context),
    mountReadyView(viewContainers.ready, context),
    mountProgressView(viewContainers.progress, context),
    mountResultsView(viewContainers.results, context),
    mountAgentPanel(agentPanelElement),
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
 * The static pages link to `./#settings` from the top bar's "AI model".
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

/**
 * Marks the active view on `<body>` (for view-specific layout in the CSS) and on the AI model button.
 * @param {ViewName} activeView
 */
function markActiveViewInPage(activeView) {
  document.body.dataset.activeView = activeView;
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
    else if (state.schedule !== null) showView("ready");
    else showView("first-visit");
  };
  requireElement("#app-logo-link").addEventListener("click", goToCheckFlow);
  requireElement("#ai-model-button").addEventListener("click", () => showView("settings"));
}

/**
 * The header's "Ask the agent" (#ask-agent-button): the chat is reachable on every view, a first
 * visit included. On progress and results the panel is part of the view, so the button moves
 * focus to the chat box. On the other views the button opens the panel as a drawer over the
 * page and closes it again, as do the panel's Close button and Escape; opening moves focus to
 * the chat box, closing returns it to the button.
 * @param {HTMLElement} agentPanelElement
 * @returns {{showAgentPanelForView: (viewName: ViewName) => void}}
 */
function mountAskAgentButton(agentPanelElement) {
  const askAgentButton = requireElement("#ask-agent-button");
  const closeButton = requireElement("#agent-panel-close-button", agentPanelElement);
  /** @type {ViewName | null} */
  let activeViewName = null;
  let drawerIsOpenedByVisitor = false;

  function renderAgentPanel() {
    const panelIsPartOfView = activeViewName !== null && AGENT_PANEL_VIEWS.has(activeViewName);
    agentPanelElement.hidden = !panelIsPartOfView && !drawerIsOpenedByVisitor;
    agentPanelElement.classList.toggle("agent-panel--drawer", !panelIsPartOfView);
    closeButton.hidden = panelIsPartOfView;
    askAgentButton.setAttribute("aria-expanded", String(!agentPanelElement.hidden));
  }

  /** The runtime draws #ns-input when it boots; until then focus goes to the panel itself. */
  function focusChatBox() {
    const chatBox = agentPanelElement.querySelector("#ns-input");
    const focusTarget = chatBox instanceof HTMLElement ? chatBox : agentPanelElement;
    if (focusTarget === agentPanelElement && !agentPanelElement.hasAttribute("tabindex")) agentPanelElement.setAttribute("tabindex", "-1");
    focusTarget.focus();
    focusTarget.scrollIntoView({ block: "nearest" });
  }

  /** @param {boolean} drawerShouldBeOpen */
  function setDrawerOpen(drawerShouldBeOpen) {
    drawerIsOpenedByVisitor = drawerShouldBeOpen;
    renderAgentPanel();
    if (drawerShouldBeOpen) focusChatBox();
    else askAgentButton.focus();
  }

  askAgentButton.addEventListener("click", () => {
    if (activeViewName !== null && AGENT_PANEL_VIEWS.has(activeViewName)) focusChatBox();
    else setDrawerOpen(!drawerIsOpenedByVisitor);
  });
  closeButton.addEventListener("click", () => setDrawerOpen(false));
  agentPanelElement.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !agentPanelElement.classList.contains("agent-panel--drawer")) return;
    event.preventDefault();
    setDrawerOpen(false);
  });

  return {
    showAgentPanelForView(viewName) {
      activeViewName = viewName;
      // The panel is part of progress and results; a drawer opened before stays closed after them.
      if (AGENT_PANEL_VIEWS.has(viewName)) drawerIsOpenedByVisitor = false;
      renderAgentPanel();
    },
  };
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

/** Run states that are progress news, not a problem: the screen itself already shows them. */
const INFORMATIONAL_RUN_STATUSES = new Set(["awaiting_consent", "running", "done"]);

/**
 * "Say it once": plain progress news ("Results are ready…", "Check what will be sent…", "The
 * draft … is ready") repeats what the results strip, permission card or report already show,
 * so only messages that explain a problem or offer an action are shown.
 * @param {RunStatusDetail | null} runStatus
 * @returns {boolean}
 */
export function runStatusNeedsAttention(runStatus) {
  if (!runStatus) return false;
  if (runStatus.recoveryAction) return true;
  if ((runStatus.issues ?? []).length > 0) return true;
  return !INFORMATIONAL_RUN_STATUSES.has(runStatus.status ?? "");
}

/**
 * Shows the agent layer's latest `tl:run-status` message in the page-level live region when it
 * needs the user's attention (runStatusNeedsAttention), and its recovery action as a button
 * right after it (outside the live region, so only the message is announced). The message text
 * is always kept up to date; informational messages are hidden from sight and go to the visually
 * hidden `#run-status-announcer` live region instead, so they are announced once, never twice.
 * The region sits above every view, failed-run progress included.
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
  const announcerElement = requireElement("#run-status-announcer");

  return (_state, uiState) => {
    const text = uiState.lastRunStatus?.message ?? uiState.lastRunStatus?.error ?? "";
    if (messageElement.textContent !== text) messageElement.textContent = text;
    const isShown = text !== "" && runStatusNeedsAttention(uiState.lastRunStatus);
    messageElement.hidden = !isShown;
    const announcedText = isShown ? "" : text;
    if (announcerElement.textContent !== announcedText) announcerElement.textContent = announcedText;
    messageElement.dataset.status = uiState.lastRunStatus?.status ?? "";
    const recoveryAction = uiState.lastRunStatus?.recoveryAction;
    actions.hidden = !isShown || !recoveryAction;
    if (recoveryAction) actionButton.textContent = recoveryAction.label || (recoveryAction.kind === "retry" ? "Try again" : "Open AI model settings");
  };
}

/**
 * Agent panel around the runtime slots: a header with the agent's status. Say it once: the
 * progress list shows each market supplier, and the results band holds "Draft clarification
 * request", so the panel's actions area stays empty. The runtime's model badge and chat
 * status line are reworded for visitors (rewordRuntimeTextForVisitors).
 * @param {HTMLElement} panelElement
 * @returns {ViewUpdater}
 */
function mountAgentPanel(panelElement) {
  const statusText = requireElement("#agent-panel-status", panelElement);
  const statusDot = requireElement("#agent-panel-status-dot", panelElement);
  const subtitle = requireElement("#agent-panel-subtitle", panelElement);
  const actionsElement = requireElement("#agent-panel-actions", panelElement);
  actionsElement.replaceChildren();
  actionsElement.hidden = true;

  /** @type {TenderLensState['suppliers']} */
  let latestSuppliers = [];
  new MutationObserver(() => rewordRuntimeTextForVisitors(panelElement, latestSuppliers)).observe(panelElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  return (state) => {
    latestSuppliers = state.suppliers;
    const runIsActive = state.run.status === "awaiting_consent" || state.run.status === "running";
    statusText.textContent = runIsActive ? "Working" : "Ready";
    statusDot.dataset.tone = runIsActive ? "amber" : "green";
    subtitle.textContent = describeAgentPanelSubtitle(state.suppliers.length);
  };
}

/**
 * The runtime (runtime/ui.js, vendored, not ours to edit) writes its model badge and chat status
 * line from code names: "● real LLM (alibaba/qwen3-…)", "Website Get Supplier Request finished;
 * reviewing the result…". This puts visitor wording in their place. Only runtime wording is
 * rewritten, so the observer's own change never triggers another rewrite.
 * @param {HTMLElement} panelElement
 * @param {TenderLensState['suppliers']} suppliers
 */
function rewordRuntimeTextForVisitors(panelElement, suppliers) {
  const modelBadge = panelElement.querySelector(".ns-llmbadge.real");
  if (modelBadge) {
    const visitorText = describeModelBadgeForVisitor(modelBadge.textContent ?? "");
    if (visitorText !== modelBadge.textContent) modelBadge.textContent = visitorText;
  }
  const statusLine = panelElement.querySelector(".ns-turn-status-text");
  if (statusLine) {
    const visitorText = describeChatStatusForVisitor(statusLine.textContent ?? "", suppliers);
    if (visitorText !== statusLine.textContent) statusLine.textContent = visitorText;
  }
}

/**
 * "● real LLM (alibaba/qwen3-30b-a3b-instruct-2507)" → "AI model: qwen3-30b-a3b"; and
 * "LLM active (requested: x)" → "AI model: x". Any other badge text (errors, mock) is kept.
 * @param {string} runtimeBadgeText
 * @returns {string}
 */
export function describeModelBadgeForVisitor(runtimeBadgeText) {
  const modelId = /real LLM \((.+)\)\s*$/.exec(runtimeBadgeText)?.[1] ?? /^LLM active \(requested: (.+)\)\s*$/.exec(runtimeBadgeText)?.[1];
  if (!modelId) return runtimeBadgeText;
  const modelName = modelId.slice(modelId.lastIndexOf("/") + 1).replace(/-instruct\b.*$/i, "");
  return `AI model: ${modelName || modelId}`;
}

/** What each website tool does, for the chat status line (site-actions.js tool names, humanized by the runtime). */
const WEBSITE_TOOL_STATUS_TEXTS = /** @type {Record<string, {working: string, done: string}>} */ ({
  "website load schedule": { working: "Reading the bid…", done: "Bid read" },
  "website get supplier request": { working: "Preparing the supplier request…", done: "Supplier request ready" },
  "website compute fair range": { working: "Working out the fair ranges…", done: "Fair ranges worked out" },
  "website get results": { working: "Reading the results…", done: "Results read" },
  "website build report": { working: "Building the report…", done: "Report built" },
  "website export files": { working: "Preparing the files…", done: "Files ready" },
});

/** TenderLens's own agents (tender_lens.hocon), as the runtime humanizes them. */
const AGENT_NAMES_FOR_VISITORS = /** @type {Record<string, string>} */ ({ "bid checker": "The bid checker", "report writer": "The report writer" });

/**
 * Rewords the runtime's chat status line (runtime/turn-status.js statusTextForEvent) for
 * visitors, e.g. "Ask Bulkline finished; reviewing the result…" → "Bulkline Wholesale replied".
 * Unknown wording is returned unchanged.
 * @param {string} runtimeStatusText
 * @param {Array<{name: string, agentName: string}>} suppliers
 * @returns {string}
 */
export function describeChatStatusForVisitor(runtimeStatusText, suppliers) {
  const patterns = /** @type {Array<[RegExp, 'working' | 'done' | 'failed']>} */ ([
    [/^(?:Asking|Contacting|Checking|Running) (.+)…$/, "working"],
    [/^(.+) (?:is working|is still working)…$/, "working"],
    [/^(.+) finished; (?:reviewing the result|bringing the answer together)…$/, "done"],
    [/^(.+) could not complete; continuing with available results…$/, "failed"],
  ]);
  for (const [pattern, phase] of patterns) {
    const runtimeName = pattern.exec(runtimeStatusText)?.[1];
    if (!runtimeName) continue;
    const lowerCaseName = runtimeName.toLowerCase();
    // Askers are "ask_<x>" agents; market supplier tools end in "<x>_quotes" (state.js Supplier.agentName).
    const supplier = suppliers.find((candidate) => {
      const supplierKey = candidate.agentName.replace(/_quotes$/, "").replace(/_/g, " ").toLowerCase();
      return lowerCaseName === `ask ${supplierKey}` || lowerCaseName.endsWith(`${supplierKey} quotes`);
    });
    if (supplier) {
      return { working: `Asking ${supplier.name}…`, done: `${supplier.name} replied`, failed: `${supplier.name} did not reply` }[phase];
    }
    const websiteTool = WEBSITE_TOOL_STATUS_TEXTS[lowerCaseName];
    if (websiteTool) return phase === "failed" ? "A step could not complete; carrying on…" : websiteTool[phase];
    const agentName = AGENT_NAMES_FOR_VISITORS[lowerCaseName];
    if (agentName) return { working: `${agentName} is working…`, done: `${agentName} is writing the answer…`, failed: `${agentName} could not finish; carrying on…` }[phase];
    return runtimeStatusText;
  }
  return runtimeStatusText;
}

/**
 * True when the clarification request can be drafted for the current results.
 * @param {TenderLensState} state
 */
export function canDraftRequest(state) {
  return state.results !== null && !state.resultsAreStale && state.run.status === "done";
}

