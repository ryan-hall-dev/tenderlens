// @ts-check
/**
 * The MVP Profile 0.3 §6 interoperability checks, run live in the browser by
 * conformance.html with the same frozen runtime TenderLens uses (runtime/engine.js, never
 * edited). Each check creates a fresh Engine for the conformance hub network
 * (conformance/agents/), runs one turn driven by the scripted test model, and returns
 * assertions computed from what really happened: the runtime trace, every recorded fetch
 * (network-recorder.js), the consent and confirmation hooks, and the site-action handler log.
 *
 * The second origin is Bulkline Wholesale's conformance fixtures
 * (sites/suppliers/bulkline/conformance/). Origins below are build-time tokens.
 */

import { Engine } from "../../runtime/engine.js";
import { validateNetwork } from "../../runtime/kernel.js";
import { listHandlerInvocations } from "../agents/conformance-actions.js";
import { latestUserText } from "./scripted-model.js";

export const TENDERLENS_ORIGIN = "%%ORIGIN_TENDERLENS%%";
export const SECOND_ORIGIN = "%%ORIGIN_BULKLINE%%";
/** Halo Hygiene's real site: reachable under the page CSP, but not in the hub's allowed_peers. */
export const DENIED_ORIGIN = "%%ORIGIN_HALO_HYGIENE%%";
export const HUB_SITE_BASE = `${TENDERLENS_ORIGIN}/conformance/agents`;
export const SECOND_ORIGIN_SITE_BASE = `${SECOND_ORIGIN}/conformance`;
export const SCRIPTED_ROUTER_URL_PREFIX = `${TENDERLENS_ORIGIN}/conformance/scripted-router/`;

/** A fake key that looks like a visitor's own key. It is never a real credential. */
export const DEMONSTRATION_USER_KEY = "conformance-demo-user-key-not-a-real-credential-7f3a";
const PRIVATE_SECRET_VALUE = "private-context-secret-value-do-not-forward-91c2";
const SHARED_CASE_REFERENCE_VALUE = "CASE-2026-0417";
const QUOTE_REQUEST_TEXT = "Quote 10 plastic buckets 10 L delivered to Exampleton.";
const PEER_QUOTE_ANSWER = "Bulkline fixture quote: 10 plastic buckets at R50.00 each excl. VAT (fictional).";

/**
 * @typedef {{label: string, passed: boolean, detail: string}} Assertion
 * @typedef {{assertions: Assertion[], visibleErrors: string[], evidence: Record<string, unknown>}} CheckOutcome
 * @typedef {(info: {peerLabel: string, peerOrigin: string, requestText: string}) => Promise<"allow" | "decline">} ConsentDecider
 * @typedef {{recorder: import("./network-recorder.js").NetworkRecorder, askVisitorForApproval: ConsentDecider}} CheckHarness
 * @typedef {{id: string, title: string, specReferences: string, summary: string, needsVisitorApproval: boolean, run: (harness: CheckHarness) => Promise<CheckOutcome>}} ConformanceCheck
 */

/** @type {ConsentDecider} */
const approveAutomatically = async () => "allow";

/**
 * @param {string} label
 * @param {boolean} passed
 * @param {string} detail
 * @returns {Assertion}
 */
function expectThat(label, passed, detail) {
  return { label, passed: Boolean(passed), detail };
}

/**
 * @param {string} text
 * @returns {any} the parsed JSON, or null when the text is not JSON
 */
function parseJsonOrNull(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** @param {string} url */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * @param {any[]} traceEvents
 * @param {string} kind
 */
function endedSpans(traceEvents, kind) {
  return traceEvents.filter((traceEvent) => traceEvent.phase === "end" && traceEvent.kind === kind);
}

/**
 * @param {any[]} traceEvents
 * @param {string} kind
 */
function traceNotes(traceEvents, kind) {
  return traceEvents.filter((traceEvent) => traceEvent.phase === "note" && traceEvent.kind === kind);
}

/**
 * Full tool results an agent's model received (from the recorded chat requests), one per call.
 * @param {import("./network-recorder.js").RecordedModelRequest[]} modelRequests
 * @param {string} agentName
 * @returns {Array<{toolName: string, content: string}>}
 */
function toolResultsSeenBy(modelRequests, agentName) {
  /** @type {Map<string, {toolName: string, content: string}>} */
  const resultsByCallId = new Map();
  for (const modelRequest of modelRequests.filter((candidate) => candidate.agentName === agentName)) {
    for (const message of modelRequest.chatRequest.messages) {
      if (message.role === "tool") resultsByCallId.set(String(message.tool_call_id), { toolName: String(message.name), content: String(message.content ?? "") });
    }
  }
  return [...resultsByCallId.values()];
}

/**
 * @param {Array<{toolName: string, content: string}>} toolResults
 * @param {string} toolNameEnding
 */
function findToolResult(toolResults, toolNameEnding) {
  return toolResults.find((toolResult) => toolResult.toolName === toolNameEnding || toolResult.toolName.endsWith(`_${toolNameEnding}`)) ?? null;
}

/**
 * @param {import("./network-recorder.js").RecordedRequest} recordedRequest
 * @param {string} secretText
 */
function requestContains(recordedRequest, secretText) {
  return recordedRequest.url.includes(secretText) || recordedRequest.body.includes(secretText) || Object.values(recordedRequest.headers).some((value) => value.includes(secretText));
}

/** @param {import("./network-recorder.js").RecordedRequest[]} requests */
function summariseRequests(requests) {
  return requests.map((recordedRequest) => `${recordedRequest.method} ${recordedRequest.url}${recordedRequest.headers.authorization ? " [Authorization header]" : ""}`);
}

/**
 * Runs one turn of the conformance hub on a fresh Engine and records everything a check needs.
 * @param {CheckHarness} harness
 * @param {{script: import("./scripted-model.js").ModelScript, requestText: string, byokKey?: string, slyData?: Record<string, string>, decideConsent?: ConsentDecider, beforeTurn?: (engine: any) => void}} options
 */
async function runHubTurn(harness, { script, requestText, byokKey = "", slyData, decideConsent = approveAutomatically, beforeTurn }) {
  const { recorder } = harness;
  /** @type {Array<{peerLabel: string, peerOrigin: string, requestText: string, decision: string, requestsToPeerBeforeDecision: number}>} */
  const consentRequests = [];
  /** @type {any[][]} */
  const confirmationRequests = [];
  const handlerInvocationsBefore = listHandlerInvocations().length;
  recorder.setModelScript(script);
  const capture = recorder.startCapture();
  const engine = /** @type {any} */ (new Engine({ originUrl: HUB_SITE_BASE, byokKey, sandboxWorkerUrl: "/runtime/sandbox-worker.js" }));
  engine.onConsent = async (/** @type {any} */ info) => {
    const requestsToPeerBeforeDecision = capture.requests.filter((recordedRequest) => hostOf(recordedRequest.url) === info.peerOrigin).length;
    const decision = await decideConsent(info);
    consentRequests.push({ peerLabel: info.peerLabel, peerOrigin: info.peerOrigin, requestText: info.requestText, decision, requestsToPeerBeforeDecision });
    return decision;
  };
  // The page shows the full confirmation (origin, action, effect, arguments) in the
  // check's evidence, then declines, so no irreversible handler ever runs here.
  engine.onActionConfirm = async (/** @type {any[]} */ items) => {
    confirmationRequests.push(items);
    return false;
  };
  /** @type {any} */
  let turnResult = null;
  /** @type {string | null} */
  let turnError = null;
  try {
    await engine.loadTop();
    beforeTurn?.(engine);
    turnResult = await engine.runTurn(requestText, { slyData });
  } catch (error) {
    turnError = error instanceof Error ? error.message : String(error);
  } finally {
    recorder.stopCapture(capture);
    recorder.setModelScript(null);
  }
  const traceEvents = /** @type {any[]} */ (engine.trace.events);
  const runEnd = endedSpans(traceEvents, "run").at(-1);
  return {
    engine,
    traceEvents,
    turnResult,
    turnError,
    turnFinished: turnError === null && runEnd?.status === "ok",
    requests: capture.requests,
    modelRequests: capture.modelRequests,
    consentRequests,
    confirmationRequests,
    newHandlerInvocations: listHandlerInvocations().slice(handlerInvocationsBefore),
  };
}

const TURN_FINISHED_LABEL = "The turn finished and the front agent answered";
const TURN_FINISHED_AFTER_FAILURE_LABEL = "The turn still finished: the failure was reported to the calling network, which answered";

/**
 * @param {Awaited<ReturnType<typeof runHubTurn>>} turn
 * @param {string} [label]
 */
function turnFinishedAssertion(turn, label = TURN_FINISHED_LABEL) {
  return expectThat(
    label,
    turn.turnFinished,
    turn.turnError ? `Turn error: ${turn.turnError}` : `Final answer: ${String(turn.turnResult?.text ?? "").slice(0, 160)}`,
  );
}

/** Hub calls the peer_quote network once; the peer answers with a fixed quote. */
const PEER_QUOTE_SCRIPT = {
  hub: [{ toolCalls: [{ tool: "conformance_peer_quote", arguments: { request: QUOTE_REQUEST_TEXT } }] }, { text: "The Bulkline fixture answered with a quote." }],
  quote_desk: [{ text: PEER_QUOTE_ANSWER }],
};

/** @type {ConformanceCheck[]} */
export const CONFORMANCE_CHECKS = [
  {
    id: "valid-network",
    title: "A valid two-agent network, published and run on the default and the visitor's router",
    specReferences: "§6 checks 1–2 · §2.1 · §2.2 · §3.1 Parse and validate · §3.3 · §4",
    summary: "Loads the published manifest and network, validates them before any model call, and runs a turn in which the front agent delegates to an internal agent. It runs once on the site's default router (no key) and once on a visitor-selected router with a key.",
    needsVisitorApproval: false,
    async run(harness) {
      const script = {
        hub: [{ toolCalls: [{ tool: "reference_helper", arguments: { request: "Say hello from the internal agent." } }] }, { text: "The internal agent answered." }],
        reference_helper: [{ text: "Hello from reference_helper, the internal agent." }],
      };
      const defaultTurn = await runHubTurn(harness, { script, requestText: "Ask the internal agent to say hello." });
      const visitorKeyTurn = await runHubTurn(harness, { script, requestText: "Ask the internal agent to say hello.", byokKey: DEMONSTRATION_USER_KEY });
      const manifest = defaultTurn.engine.top?.manifest;
      const manifestEntry = manifest?.networks?.[0];
      const network = defaultTurn.engine.top?.network;
      const publishedText = manifestEntry ? await (await fetch(`${HUB_SITE_BASE}/${manifestEntry.hocon.replace(/^\.\//, "")}`)).text() : "";
      const publishedDefinition = parseJsonOrNull(publishedText);
      const agentNames = (publishedDefinition?.tools ?? []).map((/** @type {any} */ agent) => agent.name);
      const validationErrors = network ? validateNetwork(network).errors : ["network did not load"];
      const agentSpans = endedSpans(defaultTurn.traceEvents, "agent");
      const defaultRouter = String(manifest?.llm_router?.base_url ?? "");
      const visitorRouter = String(manifest?.llm_router?.byok_router ?? "");
      const defaultRouterRequests = defaultTurn.requests.filter((recordedRequest) => recordedRequest.answeredByScriptedModel);
      const visitorRouterRequests = visitorKeyTurn.requests.filter((recordedRequest) => recordedRequest.answeredByScriptedModel);
      return {
        visibleErrors: [defaultTurn.turnError, visitorKeyTurn.turnError].filter((message) => message !== null),
        assertions: [
          expectThat(
            "The manifest lists the network with name, front_man and hocon, plus router and peer policy",
            Boolean(manifestEntry?.name && manifestEntry?.front_man && manifestEntry?.hocon && manifest?.llm_router?.base_url && manifest?.peer_policy),
            `${HUB_SITE_BASE}/agent-manifest.json → ${JSON.stringify(manifestEntry ?? null)}`,
          ),
          expectThat(
            "The published network is declarative data (JSON), with no coded tools",
            publishedDefinition !== null && !publishedText.includes("%%") && !manifest?.coded_tools && agentNames.length > 0 && (publishedDefinition.tools ?? []).every((/** @type {any} */ agent) => !agent.class),
            `${manifestEntry?.hocon ?? "?"}: ${publishedText.length} characters of JSON; agents ${agentNames.join(", ")}`,
          ),
          expectThat(
            "It validates with no errors; it has two agents and the front agent matches the manifest",
            validationErrors.length === 0 && agentNames.length >= 2 && network?.findFrontMan() === manifestEntry?.front_man,
            `errors: ${JSON.stringify(validationErrors)}; front agent ${network?.findFrontMan()}; manifest front_man ${manifestEntry?.front_man}`,
          ),
          expectThat(
            "The browser ran the front agent and the internal agent it delegated to",
            defaultTurn.turnFinished && ["hub", "reference_helper"].every((agentName) => agentSpans.some((span) => span.agent === agentName && span.status === "ok")),
            `agent runs: ${agentSpans.map((span) => `${span.agent} (${span.status})`).join(", ")}`,
          ),
          expectThat(
            "Default path: every model call went to the site's published default router, with no key",
            defaultRouterRequests.length > 0 && defaultRouterRequests.every((recordedRequest) => recordedRequest.url.startsWith(defaultRouter) && !recordedRequest.headers.authorization),
            `${defaultRouterRequests.length} model calls to ${defaultRouter}; Authorization headers: ${defaultRouterRequests.filter((recordedRequest) => recordedRequest.headers.authorization).length}`,
          ),
          expectThat(
            "Visitor-selected path (BYOK): with a key, every model call went to the BYOK router, with the key",
            visitorKeyTurn.turnFinished && visitorRouterRequests.length > 0 && visitorRouterRequests.every((recordedRequest) => recordedRequest.url.startsWith(visitorRouter) && recordedRequest.headers.authorization === `Bearer ${DEMONSTRATION_USER_KEY}`),
            `${visitorRouterRequests.length} model calls to ${visitorRouter}, each with "Authorization: Bearer <demo key>"`,
          ),
        ],
        evidence: {
          manifestEntry,
          llmRouter: manifest?.llm_router,
          defaultPathRequests: summariseRequests(defaultTurn.requests),
          visitorKeyPathRequests: summariseRequests(visitorKeyTurn.requests),
          finalAnswer: defaultTurn.turnResult?.text ?? null,
        },
      };
    },
  },
  {
    id: "internal-agent-and-site-action",
    title: "An internal agent plus a registered site action",
    specReferences: "§6 check 3 · §3.1 Handle local site actions · §3.1 Bound execution · §5 User-owned writes",
    summary: "The front agent calls its internal agent twice; each time the internal agent calls the page's read-only lookup_reference action. The front agent then proposes the irreversible record_note action (the page sees the destination and full arguments and declines) and sends invalid arguments, which the runtime rejects before the handler runs.",
    needsVisitorApproval: false,
    async run(harness) {
      const script = {
        hub: [
          { toolCalls: [{ tool: "reference_helper", arguments: { request: "CONF-7" } }] },
          { toolCalls: [{ tool: "reference_helper", arguments: { request: "CONF-8" } }] },
          { toolCalls: [{ tool: "website_record_note", arguments: { note: "Checked CONF-7 and CONF-8." } }] },
          { toolCalls: [{ tool: "website_lookup_reference", arguments: { reference_code: 42 } }] },
          { text: "Both references were found; the note was not recorded." },
        ],
        reference_helper: [
          (/** @type {import("./scripted-model.js").ChatRequest} */ chatRequest) => ({ toolCalls: [{ tool: "website_lookup_reference", arguments: { reference_code: latestUserText(chatRequest.messages) } }] }),
          { text: "The reference was found." },
        ],
      };
      const turn = await runHubTurn(harness, { script, requestText: "Look up CONF-7 and CONF-8, then record a note." });
      const lookups = turn.newHandlerInvocations.filter((invocation) => invocation.actionName === "lookup_reference");
      const recordedNotes = turn.newHandlerInvocations.filter((invocation) => invocation.actionName === "record_note");
      const helperRuns = endedSpans(turn.traceEvents, "agent").filter((span) => span.agent === "reference_helper");
      const hubToolResults = toolResultsSeenBy(turn.modelRequests, "hub");
      const recordNoteResult = findToolResult(hubToolResults, "website_record_note");
      const invalidLookupResult = hubToolResults.filter((toolResult) => toolResult.toolName === "website_lookup_reference").at(-1) ?? null;
      const confirmationItems = turn.confirmationRequests.flat();
      return {
        visibleErrors: [invalidLookupResult?.content, turn.turnError].filter((message) => typeof message === "string"),
        assertions: [
          expectThat(
            "The internal agent called the site action, and the page's handler ran with the model's arguments",
            lookups.length === 2 && lookups[0].handlerArguments.reference_code === "CONF-7" && lookups[1].handlerArguments.reference_code === "CONF-8",
            `lookup_reference handler runs: ${JSON.stringify(lookups.map((invocation) => invocation.handlerArguments))}`,
          ),
          expectThat(
            "Calling the same internal agent twice in one turn is not treated as a cycle",
            helperRuns.length === 2 && helperRuns.every((span) => span.status === "ok") && traceNotes(turn.traceEvents, "composition_skip").length === 0 && traceNotes(turn.traceEvents, "composition_limit").length === 0,
            `reference_helper runs: ${helperRuns.map((span) => span.status).join(", ")}; cycle or limit notes: ${traceNotes(turn.traceEvents, "composition_skip").length + traceNotes(turn.traceEvents, "composition_limit").length}`,
          ),
          expectThat(
            "Before the irreversible action, the page was shown its origin, name, effect and full arguments",
            confirmationItems.length === 1 && confirmationItems[0].action === "record_note" && confirmationItems[0].origin === TENDERLENS_ORIGIN && confirmationItems[0].effect === "irreversible" && confirmationItems[0].arguments?.note === "Checked CONF-7 and CONF-8.",
            `confirmation shown: ${JSON.stringify(confirmationItems)}`,
          ),
          expectThat(
            "Declined, so the irreversible handler never ran and the model was told it was cancelled",
            recordedNotes.length === 0 && Boolean(recordNoteResult?.content.includes('"cancelled"')),
            `record_note handler runs: ${recordedNotes.length}; tool result: ${recordNoteResult?.content ?? "none"}`,
          ),
          expectThat(
            "Invalid arguments were rejected by the runtime before the handler ran",
            Boolean(invalidLookupResult?.content.includes("Invalid arguments.reference_code")) && lookups.length === 2,
            `tool result: ${invalidLookupResult?.content ?? "none"}`,
          ),
          expectThat(
            "Read actions ran without a confirmation; only the irreversible one asked",
            turn.confirmationRequests.length === 1,
            `confirmations asked: ${turn.confirmationRequests.length}`,
          ),
          turnFinishedAssertion(turn, TURN_FINISHED_AFTER_FAILURE_LABEL),
        ],
        evidence: { handlerRuns: turn.newHandlerInvocations, confirmationShown: confirmationItems, hubToolResults },
      };
    },
  },
  {
    id: "second-origin-after-approval",
    title: "An exact named network from a second origin, loaded after your approval",
    specReferences: "§6 check 4 · §3.2 steps 1, 2, 4, 5, 6 · §5 Explicit destinations · §5 Consent before contact",
    summary: "The front agent asks for Bulkline's peer_quote network. Before anything is sent, the page asks you to approve contact with the second origin. After you allow it, the runtime fetches that site's manifest, picks the network with exactly that name, validates it and runs it here in your browser.",
    needsVisitorApproval: true,
    async run(harness) {
      const turn = await runHubTurn(harness, { script: PEER_QUOTE_SCRIPT, requestText: "Ask Bulkline's peer_quote network for a quote.", decideConsent: harness.askVisitorForApproval });
      const secondHost = hostOf(SECOND_ORIGIN);
      const [consentRequest] = turn.consentRequests;
      const secondOriginUrls = turn.requests.filter((recordedRequest) => hostOf(recordedRequest.url) === secondHost).map((recordedRequest) => recordedRequest.url);
      const networkDefinitionUrls = secondOriginUrls.filter((url) => url.endsWith(".network.json"));
      const remoteFetch = endedSpans(turn.traceEvents, "remote_fetch")[0];
      const remoteCall = endedSpans(turn.traceEvents, "remote_call")[0];
      const callerRouter = String(turn.engine.top?.manifest?.llm_router?.base_url ?? "");
      const peerModelRequests = turn.modelRequests.filter((modelRequest) => modelRequest.agentName === "quote_desk");
      const peerResult = findToolResult(toolResultsSeenBy(turn.modelRequests, "hub"), "conformance_peer_quote");
      return {
        visibleErrors: [turn.turnError].filter((message) => message !== null),
        assertions: [
          expectThat(
            "The page asked once, naming the destination origin, its purpose and the exact request",
            turn.consentRequests.length === 1 && consentRequest.peerOrigin === secondHost && consentRequest.requestText === QUOTE_REQUEST_TEXT && Boolean(consentRequest.peerLabel),
            consentRequest ? `asked about ${consentRequest.peerOrigin} ("${consentRequest.peerLabel}"): "${consentRequest.requestText}"` : "no approval was asked",
          ),
          expectThat(
            "Nothing was sent to the second origin before the decision",
            consentRequest?.requestsToPeerBeforeDecision === 0,
            `requests to ${secondHost} before the decision: ${consentRequest?.requestsToPeerBeforeDecision ?? "n/a"}`,
          ),
          expectThat("You approved the contact", consentRequest?.decision === "allow", `decision: ${consentRequest?.decision ?? "none"}`),
          expectThat(
            "After approval, the runtime fetched that site's manifest and only the exactly named network",
            secondOriginUrls.includes(`${SECOND_ORIGIN_SITE_BASE}/agent-manifest.json`) && networkDefinitionUrls.length === 1 && networkDefinitionUrls[0] === `${SECOND_ORIGIN_SITE_BASE}/peer_quote.network.json` && remoteFetch?.network === "peer_quote",
            `fetched: ${secondOriginUrls.join(", ") || "nothing"} (peer_quote is listed 6th of 9 networks in that manifest)`,
          ),
          expectThat(
            "The peer network ran locally in this browser, on this page's router",
            remoteCall?.status === "ok" && remoteCall?.method === "fetch-and-run-locally" && peerModelRequests.length > 0 && peerModelRequests.every((modelRequest) => modelRequest.url.startsWith(callerRouter)),
            `remote_call ${remoteCall?.status ?? "missing"} (${remoteCall?.method ?? "?"}); peer model calls: ${peerModelRequests.length}, all to ${callerRouter}`,
          ),
          expectThat(
            "The peer's answer came back to the calling agent as a tool result",
            Boolean(peerResult?.content.includes(PEER_QUOTE_ANSWER)),
            `tool result: ${peerResult?.content.slice(0, 200) ?? "none"}`,
          ),
          turnFinishedAssertion(turn),
        ],
        evidence: { consentRequests: turn.consentRequests, requestsToSecondOrigin: secondOriginUrls, remoteFetch, finalAnswer: turn.turnResult?.text ?? null },
      };
    },
  },
  {
    id: "key-never-reaches-peer",
    title: "Your key never reaches the second site, and it cannot change your router",
    specReferences: "§6 check 5 · §3.2 step 2 · §3.4 · §4 Credential handling · §4 Router-only disclosure",
    summary: "Runs the peer_quote network with a visitor key active (a fake demonstration key). Every request is recorded: the key may go only to the visitor's router. The peer's manifest names a different router and its network names a different model; neither is used.",
    needsVisitorApproval: false,
    async run(harness) {
      const turn = await runHubTurn(harness, { script: PEER_QUOTE_SCRIPT, requestText: "Ask Bulkline's peer_quote network for a quote.", byokKey: DEMONSTRATION_USER_KEY });
      const secondHost = hostOf(SECOND_ORIGIN);
      const callerRouter = String(turn.engine.top?.manifest?.llm_router?.byok_router ?? "");
      const callerModel = "conformance-scripted-model";
      const routerRequests = turn.requests.filter((recordedRequest) => recordedRequest.answeredByScriptedModel);
      const peerRequests = turn.requests.filter((recordedRequest) => hostOf(recordedRequest.url) === secondHost);
      const peerManifest = await (await fetch(`${SECOND_ORIGIN_SITE_BASE}/agent-manifest.json`)).json();
      const peerRouterUrls = [peerManifest?.llm_router?.base_url, peerManifest?.llm_router?.byok_router].filter(Boolean).map(String);
      const requestsToPeerRouter = turn.requests.filter((recordedRequest) => peerRouterUrls.some((peerRouterUrl) => recordedRequest.url.startsWith(peerRouterUrl)));
      const peerModelRequests = turn.modelRequests.filter((modelRequest) => modelRequest.agentName === "quote_desk");
      const traceText = JSON.stringify(turn.traceEvents);
      const promptsText = JSON.stringify(turn.modelRequests.map((modelRequest) => modelRequest.chatRequest));
      return {
        visibleErrors: [turn.turnError].filter((message) => message !== null),
        assertions: [
          expectThat(
            "The key was active: every model request went to this page's BYOK router with the key",
            turn.turnFinished && routerRequests.length > 0 && routerRequests.every((recordedRequest) => recordedRequest.url.startsWith(callerRouter) && recordedRequest.headers.authorization === `Bearer ${DEMONSTRATION_USER_KEY}`),
            `${routerRequests.length} model requests to ${callerRouter}`,
          ),
          expectThat(
            "The second site was contacted, but no request to it carried the key or any Authorization header",
            peerRequests.length > 0 && peerRequests.every((recordedRequest) => !requestContains(recordedRequest, DEMONSTRATION_USER_KEY) && !recordedRequest.headers.authorization),
            `${peerRequests.length} requests to ${secondHost} (URL, headers and body searched): ${summariseRequests(peerRequests).join("; ")}`,
          ),
          expectThat(
            "Public peer files were fetched without the caller's credentials",
            peerRequests.every((recordedRequest) => recordedRequest.credentials !== "include" && recordedRequest.method === "GET"),
            `credentials modes: ${[...new Set(peerRequests.map((recordedRequest) => recordedRequest.credentials))].join(", ")} (cookies never go to another origin)`,
          ),
          expectThat(
            "The peer's own router was never used, although its manifest names one",
            peerRouterUrls.length > 0 && requestsToPeerRouter.length === 0 && peerModelRequests.length > 0 && peerModelRequests.every((modelRequest) => modelRequest.url.startsWith(callerRouter)),
            `peer manifest router: ${peerRouterUrls.join(", ")}; requests to it: ${requestsToPeerRouter.length}; peer model calls to this page's router: ${peerModelRequests.length}`,
          ),
          expectThat(
            "The peer ran on this page's model, not the model its network names",
            peerModelRequests.length > 0 && peerModelRequests.every((modelRequest) => modelRequest.model === callerModel),
            `peer network asks for "peer-chosen-model-must-be-ignored"; peer model calls used: ${[...new Set(peerModelRequests.map((modelRequest) => modelRequest.model))].join(", ")}`,
          ),
          expectThat(
            "The key appears in no trace event and no prompt",
            !traceText.includes(DEMONSTRATION_USER_KEY) && !promptsText.includes(DEMONSTRATION_USER_KEY),
            `trace events searched: ${turn.traceEvents.length}; prompts searched: ${turn.modelRequests.length}`,
          ),
        ],
        evidence: { requestsToSecondOrigin: summariseRequests(peerRequests), modelRequests: summariseRequests(routerRequests), peerManifestRouter: peerManifest?.llm_router ?? null },
      };
    },
  },
  {
    id: "private-context",
    title: "Private context is absent at the peer unless a field is named",
    specReferences: "§6 check 6 · §2.1 Private context rules · §3.2 step 7 · §5 Private context by exception",
    summary: "The turn starts with two private-context (sly_data) fields. The hub network names only shared_case_reference in its allow.to_downstream rule. The check records exactly what the peer invocation received and searches every request, prompt and trace event for the unnamed secret.",
    needsVisitorApproval: false,
    async run(harness) {
      /** @type {Array<Record<string, unknown>>} */
      const privateContextReceivedByPeer = [];
      /** Observes the peer session's invocation boundary (wraps this Engine instance only). */
      const observePeerInvocations = (/** @type {any} */ engine) => {
        const resolveRemote = engine.resolveRemote.bind(engine);
        engine.resolveRemote = async (/** @type {unknown[]} */ ...resolveArguments) => {
          const session = await resolveRemote(...resolveArguments);
          if (!session.conformanceObserved) {
            const invoke = session.invoke.bind(session);
            session.invoke = (/** @type {any} */ request, /** @type {any} */ options) => {
              privateContextReceivedByPeer.push({ ...(request.sly_data ?? {}) });
              return invoke(request, options);
            };
            session.conformanceObserved = true;
          }
          return session;
        };
      };
      const turn = await runHubTurn(harness, {
        script: PEER_QUOTE_SCRIPT,
        requestText: "Ask Bulkline's peer_quote network for a quote.",
        slyData: { conformance_secret_token: PRIVATE_SECRET_VALUE, shared_case_reference: SHARED_CASE_REFERENCE_VALUE },
        beforeTurn: observePeerInvocations,
      });
      const [receivedByPeer] = privateContextReceivedByPeer;
      const remoteCall = endedSpans(turn.traceEvents, "remote_call")[0];
      const requestsWithSecret = turn.requests.filter((recordedRequest) => requestContains(recordedRequest, PRIVATE_SECRET_VALUE));
      const requestsWithSharedValue = turn.requests.filter((recordedRequest) => requestContains(recordedRequest, SHARED_CASE_REFERENCE_VALUE));
      const traceText = JSON.stringify(turn.traceEvents);
      const promptsText = JSON.stringify(turn.modelRequests.map((modelRequest) => modelRequest.chatRequest));
      return {
        visibleErrors: [turn.turnError].filter((message) => message !== null),
        assertions: [
          expectThat(
            "The peer invocation received only the named field",
            privateContextReceivedByPeer.length === 1 && JSON.stringify(Object.keys(receivedByPeer ?? {})) === JSON.stringify(["shared_case_reference"]),
            `private context keys at the peer: ${JSON.stringify(Object.keys(receivedByPeer ?? {}))}`,
          ),
          expectThat(
            "The named field arrived unchanged",
            receivedByPeer?.shared_case_reference === SHARED_CASE_REFERENCE_VALUE,
            `shared_case_reference at the peer: ${JSON.stringify(receivedByPeer?.shared_case_reference ?? null)}`,
          ),
          expectThat(
            "The unnamed field is absent at the peer",
            Boolean(receivedByPeer) && !("conformance_secret_token" in receivedByPeer),
            "conformance_secret_token is not named in allow.to_downstream.sly_data",
          ),
          expectThat(
            "The trace shows field names only, never values",
            JSON.stringify(remoteCall?.requestPayload?.sly_data ?? null) === JSON.stringify({ shared_case_reference: "<redacted>" }) && !traceText.includes(PRIVATE_SECRET_VALUE) && !traceText.includes(SHARED_CASE_REFERENCE_VALUE),
            `remote_call payload: ${JSON.stringify(remoteCall?.requestPayload?.sly_data ?? null)}`,
          ),
          expectThat(
            "Private context never left the browser: no request and no prompt contained either value",
            requestsWithSecret.length === 0 && requestsWithSharedValue.length === 0 && !promptsText.includes(PRIVATE_SECRET_VALUE) && !promptsText.includes(SHARED_CASE_REFERENCE_VALUE),
            `requests searched: ${turn.requests.length}; prompts searched: ${turn.modelRequests.length}`,
          ),
          turnFinishedAssertion(turn),
        ],
        evidence: { privateContextAtTurnStart: ["conformance_secret_token", "shared_case_reference"], privateContextReceivedByPeer, remoteCallPayload: remoteCall?.requestPayload ?? null },
      };
    },
  },
  {
    id: "invalid-network",
    title: "An invalid network is stopped with a visible error",
    specReferences: "§6 check 7 · §3.1 Parse and validate · §2.1 External capabilities (fail closed) · §3.2 step 5 · §5 Fail closed",
    summary: "The front agent asks for three networks on the second origin: one that references a missing agent, one whose file is malformed, and a name that the site does not publish. Each must fail before any model call, without falling back to another network.",
    needsVisitorApproval: false,
    async run(harness) {
      const script = {
        hub: [
          {
            toolCalls: [
              { tool: "conformance_broken_reference", arguments: { request: "Hello." } },
              { tool: "conformance_malformed_network", arguments: { request: "Hello." } },
              { tool: "conformance_peer_quot", arguments: { request: "Hello." } },
            ],
          },
          { text: "None of the three networks could run." },
        ],
      };
      const turn = await runHubTurn(harness, { script, requestText: "Try the three broken networks." });
      const hubToolResults = toolResultsSeenBy(turn.modelRequests, "hub");
      const brokenResult = findToolResult(hubToolResults, "conformance_broken_reference");
      const malformedResult = findToolResult(hubToolResults, "conformance_malformed_network");
      const unpublishedResult = findToolResult(hubToolResults, "conformance_peer_quot");
      const peerModelRequests = turn.modelRequests.filter((modelRequest) => modelRequest.agentName !== "hub");
      return {
        visibleErrors: [brokenResult?.content, malformedResult?.content, unpublishedResult?.content, turn.turnError].filter((message) => typeof message === "string"),
        assertions: [
          expectThat(
            "A missing agent reference fails validation",
            Boolean(brokenResult?.content.includes("failed validation") && brokenResult.content.includes("helper_that_does_not_exist")),
            brokenResult?.content ?? "no tool result",
          ),
          expectThat("A malformed network file is rejected", Boolean(malformedResult?.content.includes("parse error")), malformedResult?.content ?? "no tool result"),
          expectThat(
            "A name the site does not publish fails; no other network is chosen instead",
            Boolean(unpublishedResult?.content.includes("No published network named 'peer_quot'")),
            unpublishedResult?.content ?? "no tool result",
          ),
          expectThat(
            "None of them ran: no peer model call and no peer invocation",
            peerModelRequests.length === 0 && endedSpans(turn.traceEvents, "remote_call").length === 0,
            `peer model calls: ${peerModelRequests.length}; peer invocations: ${endedSpans(turn.traceEvents, "remote_call").length}`,
          ),
          turnFinishedAssertion(turn, TURN_FINISHED_AFTER_FAILURE_LABEL),
        ],
        evidence: { hubToolResults, requests: summariseRequests(turn.requests) },
      };
    },
  },
  {
    id: "composition-cycle",
    title: "A composition cycle across two origins is stopped with a visible error",
    specReferences: "§6 check 7 · §3.1 Bound execution · §3.2 step 9 Per hop policy",
    summary: "The hub calls Bulkline's cycle_back network, which tries to call the hub back (hub → cycle_back → hub). The second hop repeats the policy and consent checks, then the runtime stops the call because the hub is already in this request's call chain.",
    needsVisitorApproval: false,
    async run(harness) {
      const script = {
        hub: [{ toolCalls: [{ tool: "conformance_cycle_back", arguments: { request: "Please call the hub back." } }] }, { text: "The cycle was stopped." }],
        cycle_desk: [{ toolCalls: [{ tool: "conformance_hub", arguments: { request: "Calling the hub back." } }] }, { text: "The hub could not be called back." }],
      };
      const turn = await runHubTurn(harness, { script, requestText: "Call cycle_back." });
      const callBackResult = findToolResult(toolResultsSeenBy(turn.modelRequests, "cycle_desk"), "conformance_hub");
      const hubDefinitionFetches = turn.requests.filter((recordedRequest) => recordedRequest.url === `${HUB_SITE_BASE}/conformance_hub.network.json`);
      const hubRuns = endedSpans(turn.traceEvents, "agent").filter((span) => span.agent === "hub");
      const tenderLensHost = hostOf(TENDERLENS_ORIGIN);
      return {
        visibleErrors: [callBackResult?.content, turn.turnError].filter((message) => typeof message === "string"),
        assertions: [
          expectThat(
            "The call back to the hub was stopped as a cycle",
            Boolean(callBackResult?.content.includes("already in this request's call chain")),
            callBackResult?.content ?? "no tool result",
          ),
          expectThat(
            "The second hop repeated the consent check for its destination",
            turn.consentRequests.some((consentRequest) => consentRequest.peerOrigin === tenderLensHost),
            `approvals asked: ${turn.consentRequests.map((consentRequest) => consentRequest.peerOrigin).join(", ")}`,
          ),
          expectThat(
            "The hub ran once and its definition was fetched once: no loop",
            hubRuns.length === 1 && hubDefinitionFetches.length === 1,
            `hub runs: ${hubRuns.length}; hub definition fetches: ${hubDefinitionFetches.length}`,
          ),
          turnFinishedAssertion(turn, TURN_FINISHED_AFTER_FAILURE_LABEL),
        ],
        evidence: { callChainStopped: callBackResult, consentRequests: turn.consentRequests, requests: summariseRequests(turn.requests) },
      };
    },
  },
  {
    id: "over-budget",
    title: "An over-budget request is stopped with a visible error",
    specReferences: "§6 check 7 · §3.1 Bound execution · §5 Fail closed",
    summary: "In one reply, the front agent asks for five different peer networks. The runtime allows four remote network calls per turn, so the fifth is stopped and the model is told why.",
    needsVisitorApproval: false,
    async run(harness) {
      const script = {
        hub: [
          { toolCalls: [1, 2, 3, 4, 5].map((echoNumber) => ({ tool: `conformance_peer_echo_${echoNumber}`, arguments: { request: `Echo ${echoNumber}.` } })) },
          { text: "Four echo networks answered; the fifth was over budget." },
        ],
        echo_desk: [{ text: "The echo fixture answered." }],
      };
      const turn = await runHubTurn(harness, { script, requestText: "Ask all five echo networks." });
      const remoteCalls = endedSpans(turn.traceEvents, "remote_call");
      const limitNotes = traceNotes(turn.traceEvents, "composition_limit");
      const skippedResults = toolResultsSeenBy(turn.modelRequests, "hub").filter((toolResult) => toolResult.content.startsWith("Skipped"));
      const echoModelRequests = turn.modelRequests.filter((modelRequest) => modelRequest.agentName === "echo_desk");
      return {
        visibleErrors: [...skippedResults.map((toolResult) => toolResult.content), turn.turnError].filter((message) => typeof message === "string"),
        assertions: [
          expectThat("Four peer networks ran", remoteCalls.length === 4 && remoteCalls.every((span) => span.status === "ok"), `peer invocations: ${remoteCalls.map((span) => `${span.network} (${span.status})`).join(", ")}`),
          expectThat(
            "The fifth was stopped by the remote-call limit, and the model was told",
            limitNotes.length === 1 && String(limitNotes[0].reason).includes("limit of 4") && skippedResults.length === 1 && skippedResults[0].content.includes("limit of 4"),
            `${limitNotes.map((note) => note.reason).join("; ") || "no limit note"} → ${skippedResults.map((toolResult) => toolResult.content).join(" ") || "no tool result"}`,
          ),
          expectThat("The stopped network never ran", echoModelRequests.length === 4, `echo_desk model calls: ${echoModelRequests.length}`),
          turnFinishedAssertion(turn, TURN_FINISHED_AFTER_FAILURE_LABEL),
        ],
        evidence: { limitNotes, skippedResults, peerInvocations: remoteCalls.map((span) => span.network) },
      };
    },
  },
  {
    id: "denied-origin",
    title: "A denied origin is stopped with a visible error",
    specReferences: "§6 check 7 · §1 Peer-policy metadata · §3.2 step 9 · §5 Fail closed",
    summary: "The hub network names Halo Hygiene Distributors' real network, but the hub's manifest allows only the Bulkline fixtures (peer_policy closed). Even after approval, the runtime refuses to contact that origin.",
    needsVisitorApproval: false,
    async run(harness) {
      const script = {
        hub: [{ toolCalls: [{ tool: "halo_hygiene_quotes", arguments: { request: QUOTE_REQUEST_TEXT } }] }, { text: "That market supplier is not allowed for this network." }],
      };
      const turn = await runHubTurn(harness, { script, requestText: "Ask Halo Hygiene for a quote." });
      const deniedHost = hostOf(DENIED_ORIGIN);
      const deniedResult = findToolResult(toolResultsSeenBy(turn.modelRequests, "hub"), "halo_hygiene_quotes");
      const requestsToDeniedOrigin = turn.requests.filter((recordedRequest) => hostOf(recordedRequest.url) === deniedHost);
      return {
        visibleErrors: [deniedResult?.content, turn.turnError].filter((message) => typeof message === "string"),
        assertions: [
          expectThat(
            "The runtime refused the origin because it is not in allowed_peers",
            Boolean(deniedResult?.content.includes(`${deniedHost} is not in conformance_hub's allowed_peers`)),
            deniedResult?.content ?? "no tool result",
          ),
          expectThat("Nothing was sent to the denied origin", requestsToDeniedOrigin.length === 0, `requests to ${deniedHost}: ${requestsToDeniedOrigin.length}`),
          expectThat(
            "Approval does not override the published peer policy",
            turn.consentRequests.some((consentRequest) => consentRequest.peerOrigin === deniedHost && consentRequest.decision === "allow"),
            "the runtime asks for approval first, then applies the policy; this page approved, and the call was still refused",
          ),
          turnFinishedAssertion(turn, TURN_FINISHED_AFTER_FAILURE_LABEL),
        ],
        evidence: { deniedResult, consentRequests: turn.consentRequests, requests: summariseRequests(turn.requests) },
      };
    },
  },
];
