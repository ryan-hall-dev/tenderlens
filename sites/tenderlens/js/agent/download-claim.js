// @ts-check
/**
 * Download claim guard: the AI model can reply that a download started when it never called
 * export_files (spikes/model-runs/RESULTS.md, "Chat export": it copied an earlier reply from
 * the conversation history). After every chat turn, code compares the reply with what really
 * happened and, when the reply claims a download that never started, the page adds a notice
 * under the reply. The reply and the runtime's history are left as they are.
 *
 * - Turn boundaries: the trace's `run` span start and end (runtime/engine.js runTurn).
 * - "A download started": site-actions.js counts export_files executions that started one
 *   (ok true). Cancelled, refused and schema-rejected calls never reach that count.
 * - "The reply claims a download": claimsFileDownload, a small text rule.
 *
 * Usage (site.js, after boot):
 *   watchChatTurnsForFalseDownloadClaims({
 *     trace, countChatDownloadsStarted, readFinishedTurnReplyText,
 *     notice: createFalseDownloadClaimNotice({ documentRef: document }),
 *   });
 */

export const FALSE_DOWNLOAD_CLAIM_NOTICE_TEXT = "No file was downloaded. Use the download buttons on the Evidence report & clarification screen.";

/** A sentence that says something did not happen, failed or was refused never counts as a claim. */
const NEGATION_PATTERN = /\b(?:no|not|nothing|never|none|cannot|unable|cancel+ed|declined|failed|refused)\b|n['’]t\b/i;

/**
 * Phrases that say a file download started or a file was downloaded, exported or saved.
 * Button names ("Download check record", "Save report (PDF)") and requests ("to be
 * downloaded", "download it with the button") match none of them.
 */
const DOWNLOAD_CLAIM_PATTERNS = [
  // "Your download of x.json has started", "Download started: x.json", "the download has begun"
  /\bdownload(?:s|ing)?\b.*\b(?:started|begun|began|underway|in progress)\b/i,
  // "has started downloading", "I started the download"
  /\b(?:started|starting|began|begun)\s+(?:the\s+|your\s+|a\s+)?download/i,
  // "the file is downloading", "it is being downloaded"
  /\b(?:is|are)\s+(?:now\s+)?(?:being\s+)?downloading\b|\b(?:is|are)\s+(?:now\s+)?being\s+(?:downloaded|exported|saved)\b/i,
  // "has been downloaded", "was exported", "I downloaded"
  /\b(?:has|have|had|was|were|been|i|i['’]ve|we['’]ve)\s+(?:(?:been|now|just|already|successfully)\s+)*(?:downloaded|exported)\b/i,
  // "you'll find it in your Downloads folder", "saved to your Downloads folder"
  /\b(?:in|to|into)\s+your\s+downloads\s+folder\b/i,
];

/**
 * "Saved" is a claim only about a file ("I've saved check-record.json to your device"):
 * "the draft was saved" (build_report keeps the draft on the page) is true and no download.
 */
const SAVED_CLAIM_PATTERN = /\b(?:has|have|had|was|were|been|i|i['’]ve|we['’]ve)\s+(?:(?:been|now|just|already|successfully)\s+)*saved\b/i;
const FILE_MENTION_PATTERN = /\bfiles?\b|\.(?:json|txt|pdf)\b|\b(?:device|computer|downloads)\b/i;

/** @param {string} sentence */
function sentenceClaimsFileDownload(sentence) {
  if (NEGATION_PATTERN.test(sentence)) return false;
  if (DOWNLOAD_CLAIM_PATTERNS.some((claimPattern) => claimPattern.test(sentence))) return true;
  return SAVED_CLAIM_PATTERN.test(sentence) && FILE_MENTION_PATTERN.test(sentence);
}

/** Sentence ends; a dot inside a file name ("check-record.json") is not followed by a space. */
const SENTENCE_END_PATTERN = /[.!?;:](?:\s+|$)|\n+/;

/**
 * True when the reply tells the visitor that a file download started or a file was
 * downloaded, exported or saved. Sentences with a negation ("No file was downloaded.",
 * "The download was cancelled.") never count.
 * @param {unknown} replyText
 * @returns {boolean}
 */
export function claimsFileDownload(replyText) {
  if (typeof replyText !== "string") return false;
  return replyText.split(SENTENCE_END_PATTERN).some(sentenceClaimsFileDownload);
}

/**
 * @typedef {object} FalseDownloadClaimNotice
 * @property {() => void} show adds the notice under the turn's reply
 * @property {() => void} clear removes it (and any notice still waiting to be shown)
 */

/**
 * Watches every chat turn. At a turn's start the notice is cleared; at its successful end,
 * if the reply claims a download but no chat download started during the turn, it is shown.
 * @param {object} options
 * @param {EventTarget} options.trace `boot().trace`
 * @param {() => number} options.countChatDownloadsStarted site-actions.js countChatDownloadsStarted
 * @param {() => string} options.readFinishedTurnReplyText the reply text of the turn that just ended
 * @param {FalseDownloadClaimNotice} options.notice
 * @returns {() => void} stops watching
 */
export function watchChatTurnsForFalseDownloadClaims({ trace, countChatDownloadsStarted, readFinishedTurnReplyText, notice }) {
  /** @type {{ runSpanId: string, downloadsStartedBefore: number } | null} */
  let watchedTurn = null;
  const onTraceEvent = (/** @type {Event} */ event) => {
    const traceEvent = /** @type {CustomEvent} */ (event).detail;
    if (traceEvent?.kind !== "run") return;
    if (traceEvent.phase === "start") {
      notice.clear();
      watchedTurn = { runSpanId: traceEvent.id, downloadsStartedBefore: countChatDownloadsStarted() };
      return;
    }
    if (traceEvent.phase !== "end" || watchedTurn === null || traceEvent.id !== watchedTurn.runSpanId) return;
    const downloadStartedThisTurn = countChatDownloadsStarted() > watchedTurn.downloadsStartedBefore;
    watchedTurn = null;
    if (traceEvent.status === "ok" && !downloadStartedThisTurn && claimsFileDownload(readFinishedTurnReplyText())) notice.show();
  };
  trace.addEventListener("event", onTraceEvent);
  return () => trace.removeEventListener("event", onTraceEvent);
}

/**
 * The notice in the runtime's chat message list (`#ns-msgs`), right after the reply. The run
 * span ends before the runtime renders the reply, so a notice for a turn that is still
 * marked active (`.ns-inputbar[data-turn-active="true"]`) waits until the runtime marks it
 * idle, which it does after the reply is on the page. "New chat" removes the notice with
 * the other messages. role="alert" makes screen readers announce it when it appears.
 * @param {{ documentRef: Document }} options
 * @returns {FalseDownloadClaimNotice}
 * @throws {Error} when the runtime chat is not mounted
 */
export function createFalseDownloadClaimNotice({ documentRef }) {
  const mountedMessageList = documentRef.querySelector("#ns-msgs");
  const mountedInputBar = documentRef.querySelector(".ns-inputbar");
  if (!(mountedMessageList instanceof HTMLElement) || !(mountedInputBar instanceof HTMLElement)) {
    throw new Error("The runtime chat (#ns-msgs, .ns-inputbar) is not mounted.");
  }
  const messageList = mountedMessageList;
  const inputBar = mountedInputBar;
  /** @type {HTMLElement | null} */
  let noticeElement = null;
  /** @type {MutationObserver | null} */
  let waitForTurnToGoIdle = null;

  const appendNotice = () => {
    noticeElement = documentRef.createElement("p");
    noticeElement.className = "notice notice--amber chat-download-notice";
    noticeElement.setAttribute("role", "alert");
    noticeElement.textContent = FALSE_DOWNLOAD_CLAIM_NOTICE_TEXT;
    messageList.append(noticeElement);
    messageList.scrollTop = messageList.scrollHeight;
  };
  const turnIsActive = () => inputBar.dataset.turnActive === "true";

  function clear() {
    waitForTurnToGoIdle?.disconnect();
    waitForTurnToGoIdle = null;
    noticeElement?.remove();
    noticeElement = null;
  }

  function show() {
    clear();
    if (!turnIsActive()) {
      appendNotice();
      return;
    }
    const observer = new MutationObserver(() => {
      if (turnIsActive()) return;
      observer.disconnect();
      waitForTurnToGoIdle = null;
      appendNotice();
    });
    observer.observe(inputBar, { attributes: true, attributeFilter: ["data-turn-active"] });
    waitForTurnToGoIdle = observer;
  }

  return { show, clear };
}
