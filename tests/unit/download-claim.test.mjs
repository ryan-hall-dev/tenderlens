// @ts-check
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { claimsFileDownload, watchChatTurnsForFalseDownloadClaims } from "../../sites/tenderlens/js/agent/download-claim.js";

/** The false reply seen with the real model: copied from an earlier turn, no export_files call. */
const OBSERVED_FALSE_REPLY =
  "Your download of check-record-2026-12-08-TL-8395-EAF2-17D1.json has started; you'll find it in your Downloads folder. To get the clarification request or the report too, use the “Download clarification request” or “Save report (PDF)” button on the Evidence report & clarification screen.";

describe("claimsFileDownload", () => {
  test("catches the observed false reply and its older wording", () => {
    assert.equal(claimsFileDownload(OBSERVED_FALSE_REPLY), true);
    assert.equal(claimsFileDownload('The clarification request file has started downloading as "clarification-request.txt" and is available in your Downloads folder.'), true);
  });

  test("catches downloaded, exported, saved and started variants", () => {
    const claims = [
      "I've downloaded the check record for you.",
      "The check record has been downloaded.",
      "Both files were exported.",
      "I exported check-record.json.",
      "I've saved check-record.json to your device.",
      "The file has been saved to your computer.",
      "Download started: clarification-request.txt.",
      "The download has begun.",
      "Your file is downloading now.",
      "The check record is being downloaded.",
      "Done! You'll find the check record in your Downloads folder.",
      "Sure. I started the download of the check record.",
      "THE CHECK RECORD HAS BEEN DOWNLOADED.",
    ];
    for (const claim of claims) assert.equal(claimsFileDownload(claim), true, claim);
  });

  test("does not fire on negations, refusals, cancellations or pointers to the report screen buttons", () => {
    const notClaims = [
      "No file was downloaded.",
      "Nothing was downloaded or saved.",
      "The download was cancelled, so no file was saved.",
      "You cancelled the download; nothing was exported.",
      "I couldn't download the file: there is no finished, up-to-date check to export yet.",
      "The download didn't start.",
      "Export finished with status cancelled.",
      "There is no clarification request draft yet. Draft it first.",
      "Choose one file per download: export each file with its own call, so the browser doesn't block the second download.",
      'The system only allows one file to be downloaded per request. Please choose either "clarification-request.txt" or "check-record.json" to download.',
      "To get the clarification request or the report too, use the “Download clarification request” or “Save report (PDF)” button on the Evidence report & clarification screen.",
      "Use the Download check record button on the Evidence report & clarification screen, then check your Downloads folder.",
      "Ask me to download the check record and I'll start it after you approve.",
    ];
    for (const notClaim of notClaims) assert.equal(claimsFileDownload(notClaim), false, notClaim);
  });

  test("does not fire on ordinary results and draft answers", () => {
    const answers = [
      "Line 1 is significantly above the fair range because the bidder's unit price of R412.00 exceeds the top of the fair range (R54.91), with a 650% increase above the top.",
      "The results are on the page.",
      "The draft clarification request is on the page for review.",
      "The draft was saved.",
      "The draft has been saved on the page for the committee to review.",
      "Market suppliers started replying within seconds.",
    ];
    for (const answer of answers) assert.equal(claimsFileDownload(answer), false, answer);
  });

  test("is false for empty or non-text replies", () => {
    assert.equal(claimsFileDownload(""), false);
    assert.equal(claimsFileDownload(null), false);
    assert.equal(claimsFileDownload(undefined), false);
    assert.equal(claimsFileDownload(42), false);
  });
});

/**
 * A fake trace and notice, plus a chat-download count and reply the test sets.
 */
function createGuardHarness() {
  const trace = new EventTarget();
  const harness = {
    downloadsStarted: 0,
    replyText: "",
    noticeEvents: /** @type {string[]} */ ([]),
    /** @param {Record<string, unknown>} detail */
    emit(detail) {
      trace.dispatchEvent(new CustomEvent("event", { detail }));
    },
    /**
     * Runs one turn: start, what happens during it, end.
     * @param {{ runSpanId: string, reply: string, downloadDuringTurn?: boolean, status?: string }} turn
     */
    runTurn({ runSpanId, reply, downloadDuringTurn = false, status = "ok" }) {
      harness.emit({ kind: "run", phase: "start", id: runSpanId, input: "Export the files" });
      harness.emit({ kind: "tool", phase: "start", id: `${runSpanId}-tool`, parent: runSpanId });
      if (downloadDuringTurn) harness.downloadsStarted += 1;
      harness.replyText = reply;
      harness.emit({ kind: "run", phase: "end", id: runSpanId, status });
    },
  };
  const stopWatching = watchChatTurnsForFalseDownloadClaims({
    trace,
    countChatDownloadsStarted: () => harness.downloadsStarted,
    readFinishedTurnReplyText: () => harness.replyText,
    notice: { show: () => harness.noticeEvents.push("show"), clear: () => harness.noticeEvents.push("clear") },
  });
  return { harness, stopWatching };
}

describe("watchChatTurnsForFalseDownloadClaims", () => {
  test("shows the notice when the reply claims a download and no download started in the turn", () => {
    const { harness } = createGuardHarness();
    harness.runTurn({ runSpanId: "s1", reply: OBSERVED_FALSE_REPLY });
    assert.deepEqual(harness.noticeEvents, ["clear", "show"]);
  });

  test("no notice when export_files started a download in the same turn", () => {
    const { harness } = createGuardHarness();
    harness.runTurn({ runSpanId: "s1", reply: OBSERVED_FALSE_REPLY, downloadDuringTurn: true });
    assert.deepEqual(harness.noticeEvents, ["clear"]);
  });

  test("a download from an earlier turn does not cover a later copied claim", () => {
    const { harness } = createGuardHarness();
    harness.runTurn({ runSpanId: "s1", reply: OBSERVED_FALSE_REPLY, downloadDuringTurn: true });
    harness.runTurn({ runSpanId: "s2", reply: OBSERVED_FALSE_REPLY });
    harness.runTurn({ runSpanId: "s3", reply: "No file was downloaded." });
    assert.deepEqual(harness.noticeEvents, ["clear", "clear", "show", "clear"]);
  });

  test("no notice for a cancelled export, a results answer or a failed turn", () => {
    const { harness } = createGuardHarness();
    harness.runTurn({ runSpanId: "s1", reply: "No file was downloaded." });
    harness.runTurn({ runSpanId: "s2", reply: "Line 1 is above the fair range." });
    harness.runTurn({ runSpanId: "s3", reply: OBSERVED_FALSE_REPLY, status: "error" });
    assert.deepEqual(harness.noticeEvents, ["clear", "clear", "clear"]);
  });

  test("ignores a run end it did not see start, and stops when asked", () => {
    const { harness, stopWatching } = createGuardHarness();
    harness.replyText = OBSERVED_FALSE_REPLY;
    harness.emit({ kind: "run", phase: "end", id: "unknown", status: "ok" });
    assert.deepEqual(harness.noticeEvents, []);
    stopWatching();
    harness.runTurn({ runSpanId: "s1", reply: OBSERVED_FALSE_REPLY });
    assert.deepEqual(harness.noticeEvents, []);
  });
});
