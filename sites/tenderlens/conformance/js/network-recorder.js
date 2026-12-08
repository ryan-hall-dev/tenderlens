// @ts-check
/**
 * Records every fetch the page makes while a conformance check runs, and answers model
 * requests to the scripted router path with the scripted test model (scripted-model.js).
 *
 * It wraps `window.fetch` once for conformance.html only (the runtime files are never
 * edited). Every other request goes to the real network unchanged, so peer manifests and
 * network definitions really come from the second origin under the page's CSP. The
 * recording (URL, method, headers, body, credentials mode) is the evidence for "the key
 * never reaches the peer" and "private context never leaves the browser".
 */

import { buildChatCompletionStream, chooseScriptedReply, identifyScriptedAgent } from "./scripted-model.js";

/**
 * @typedef {object} RecordedRequest
 * @property {string} url
 * @property {string} method
 * @property {Record<string, string>} headers lower-case names
 * @property {string} body "" when none; "[not text]" for a non-string body
 * @property {string} credentials the fetch credentials mode ("same-origin" when not set)
 * @property {boolean} answeredByScriptedModel
 *
 * @typedef {object} RecordedModelRequest
 * @property {string} url
 * @property {string | null} agentName from the CONFORMANCE-AGENT marker
 * @property {string} model
 * @property {import("./scripted-model.js").ChatRequest} chatRequest
 *
 * @typedef {{requests: RecordedRequest[], modelRequests: RecordedModelRequest[]}} NetworkCapture
 */

const NOT_TEXT_BODY = "[not text]";

/**
 * @param {RequestInfo | URL} input
 * @param {RequestInit | undefined} init
 * @returns {RecordedRequest}
 */
function describeRequest(input, init) {
  const isRequestObject = typeof Request !== "undefined" && input instanceof Request;
  // Recorded as the browser resolves it ("/a/./b.json" is requested as "/a/b.json").
  const url = isRequestObject ? input.url : new URL(String(input), location.href).href;
  const headers = new Headers(init?.headers ?? (isRequestObject ? input.headers : undefined));
  /** @type {Record<string, string>} */
  const headerValues = {};
  headers.forEach((value, name) => {
    headerValues[name.toLowerCase()] = value;
  });
  const rawBody = init?.body;
  return {
    url,
    method: (init?.method ?? (isRequestObject ? input.method : "GET")).toUpperCase(),
    headers: headerValues,
    body: rawBody === undefined || rawBody === null ? "" : typeof rawBody === "string" ? rawBody : NOT_TEXT_BODY,
    credentials: init?.credentials ?? (isRequestObject ? input.credentials : "same-origin"),
    answeredByScriptedModel: false,
  };
}

/** @param {string} message */
function plainTextError(message) {
  return new Response(message, { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export class NetworkRecorder {
  /**
   * @param {{scriptedRouterUrlPrefix: string}} options model requests whose URL starts with
   *   this prefix are answered by the scripted test model and never sent to the network.
   */
  constructor({ scriptedRouterUrlPrefix }) {
    if (!scriptedRouterUrlPrefix) throw new Error("NetworkRecorder: scriptedRouterUrlPrefix is required.");
    this.scriptedRouterUrlPrefix = scriptedRouterUrlPrefix;
    /** @type {Set<NetworkCapture>} */
    this.activeCaptures = new Set();
    /** @type {import("./scripted-model.js").ModelScript | null} */
    this.modelScript = null;
    this.modelRequestCount = 0;
    /** @type {typeof fetch | null} */
    this.networkFetch = null;
  }

  /** Wraps `window.fetch`. Call once, before the runtime makes any request. */
  install() {
    if (this.networkFetch) throw new Error("NetworkRecorder: already installed.");
    const networkFetch = window.fetch.bind(window);
    this.networkFetch = networkFetch;
    window.fetch = async (input, init) => {
      const recordedRequest = describeRequest(input, init);
      for (const capture of this.activeCaptures) capture.requests.push(recordedRequest);
      if (!recordedRequest.url.startsWith(this.scriptedRouterUrlPrefix)) return networkFetch(input, init);
      recordedRequest.answeredByScriptedModel = true;
      return this.answerModelRequest(recordedRequest);
    };
  }

  /** @param {import("./scripted-model.js").ModelScript | null} modelScript */
  setModelScript(modelScript) {
    this.modelScript = modelScript;
  }

  /** @returns {NetworkCapture} a capture that collects every request until stopCapture */
  startCapture() {
    /** @type {NetworkCapture} */
    const capture = { requests: [], modelRequests: [] };
    this.activeCaptures.add(capture);
    return capture;
  }

  /** @param {NetworkCapture} capture */
  stopCapture(capture) {
    this.activeCaptures.delete(capture);
  }

  /**
   * @param {RecordedRequest} recordedRequest
   * @returns {Promise<Response>}
   */
  async answerModelRequest(recordedRequest) {
    if (!recordedRequest.url.endsWith("/chat/completions")) return plainTextError(`Scripted router: unsupported path ${recordedRequest.url}.`);
    if (!this.modelScript) return plainTextError("Scripted router: no check is running, so there is no script.");
    try {
      /** @type {import("./scripted-model.js").ChatRequest} */
      const chatRequest = JSON.parse(recordedRequest.body);
      for (const capture of this.activeCaptures) {
        capture.modelRequests.push({ url: recordedRequest.url, agentName: identifyScriptedAgent(chatRequest.messages), model: String(chatRequest.model ?? ""), chatRequest });
      }
      const reply = chooseScriptedReply(this.modelScript, chatRequest);
      this.modelRequestCount += 1;
      return new Response(buildChatCompletionStream(reply, `call_${this.modelRequestCount}`), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    } catch (error) {
      return plainTextError(error instanceof Error ? error.message : String(error));
    }
  }
}
