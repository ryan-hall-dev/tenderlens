// @ts-check
// What each beat of the demo video says and shows, from docs/submission/video-script.md
// (Beats table). Each beat is held on screen about as long as its line takes to say, so Ryan's
// own voiceover fits without editing the video. The video runs in chapters: 01 the problem
// (the opening), 02 how it works (agent diagram), 03 check a bid, 04 evidence and report,
// 05 verify, then a recap. A caption's number is its chapter's number.

const WORDS_SPOKEN_PER_SECOND = 2.5;
const BREATH_SECONDS_PER_BEAT = 0.6;
/** A chapter title card stays up at least this long, however short its line. */
const CHAPTER_CARD_MINIMUM_SECONDS = 1.5;

/** @typedef {{beatId: string, narration: string, captionText: string | null, captionNumber: number | null, holdSeconds: number}} Beat */

/**
 * @param {string} narration
 */
export function holdSecondsForNarration(narration) {
  const wordCount = narration.trim().split(/\s+/).length;
  return wordCount / WORDS_SPOKEN_PER_SECOND + BREATH_SECONDS_PER_BEAT;
}

/**
 * @param {string} beatId
 * @param {string | null} captionText
 * @param {number | null} captionNumber
 * @param {string} narration
 * @returns {Beat}
 */
function defineBeat(beatId, captionText, captionNumber, narration) {
  return { beatId, narration, captionText, captionNumber, holdSeconds: holdSecondsForNarration(narration) };
}

/**
 * A chapter title card (docs/submission/video-chapters, scene `chapter-<…>`): no caption; the
 * line is the chapter's title, which Ryan may read or leave silent.
 * @param {string} sceneId
 * @param {string} narration
 * @returns {Beat}
 */
function defineChapterCard(sceneId, narration) {
  return { beatId: sceneId, narration, captionText: null, captionNumber: null, holdSeconds: Math.max(CHAPTER_CARD_MINIMUM_SECONDS, holdSecondsForNarration(narration)) };
}

export const BEATS = {
  opening: defineBeat(
    "opening",
    null,
    null,
    "Overpaying on public tenders costs South Africa billions. Municipalities ran up 40 billion rand of irregular spending in a single year.",
  ),
  home: defineBeat(
    "home",
    "Your bid file: CSV or Excel",
    1,
    "Bid committees see every price, but can't test it against the market. TenderLens can. Drop in the price list, Excel or CSV.",
  ),
  chapterHowItWorks: defineChapterCard("chapter-how-it-works", "How it works"),
  agentDiagram: defineBeat(
    "agent-diagram",
    null,
    null,
    "TenderLens runs in your browser. Its agent asks four market supplier websites, each with its own agent. You approve every request. Fixed rules, not the AI, set the fair range.",
  ),
  chapterCheckABid: defineChapterCard("chapter-check-a-bid", "Check a bid"),
  sampleBid: defineBeat("sample-bid", "Load a bid", 3, "Here's a fictional bid. I'll follow one line: a ten-litre bucket, bid at 412 rand."),
  permissionCards: defineBeat(
    "permission-cards",
    "You see exactly what is shared",
    3,
    "Before each supplier is asked, I see exactly what is sent: the bucket, its quantity and the town. Never the bidder, the prices or the tender number.",
  ),
  supplierAgents: defineBeat("supplier-agents", "Each supplier's own agent quotes", 3, "Each supplier's own agent matches the items and quotes, in my browser."),
  results: defineBeat(
    "results",
    "Fixed rules rate every line",
    3,
    "Fixed rules rate every line. Three are significantly above, two above: 129 thousand rand over the fair range, 32 percent of the bid.",
  ),
  chapterEvidence: defineChapterCard("chapter-evidence", "Evidence and report"),
  evidence: defineBeat(
    "evidence",
    "Evidence behind every flag",
    4,
    "Four suppliers matched the bucket, from 38 rand 70 to 51 rand 08 delivered. The fair range tops out at 54 rand 91. The bid is 650 percent above.",
  ),
  report: defineBeat(
    "report",
    "Neutral draft · you approve",
    4,
    "The agent drafts a neutral clarification request listing the bucket. Nothing is exported until I approve.",
  ),
  chapterVerify: defineChapterCard("chapter-verify", "Verify"),
  verify: defineBeat("verify", "Anyone can verify", 5, "Anyone can check what the report was based on."),
  conformance: defineBeat("conformance", "9 of 9 conformance checks", 5, "And a public conformance check: nine of nine pass."),
  recap: defineBeat(
    "recap",
    null,
    null,
    "Five agentic websites, and your approval at every step. TenderLens flags prices, not people. The committee decides.",
  ),
};

/** The on-screen caption of a beat as the cue sheet shows it, e.g. "3 · Each supplier's own agent quotes". */
export function cueSheetCaptions() {
  return new Map(
    Object.values(BEATS).map((beat) => [beat.beatId, beat.captionText === null ? "" : `${beat.captionNumber} · ${beat.captionText}`]),
  );
}

/**
 * The figures the narration and the agent diagram quote (docs/submission/video-script.md,
 * docs/submission/video-chapters/index.html), to compare with the run.
 */
export const FIGURES_IN_THE_SCRIPT = {
  ratingCounts: { "Significantly above": "3", "Above range": "2", "Within range": "14", "Not checked": "1" },
  amountAboveFairRange: "R129,474.80",
  percentOfBidTotal: "32%",
  lineOneDeliveredPricesLowestFirst: ["R38.70", "R44.99", "R50.51", "R51.08"],
  lineOneMedian: "R47.75",
  lineOneTopOfRange: "R54.91",
  lineOneBidPrice: "R412.00",
  lineOnePercentAboveTop: "+650%",
  lineOneAmountAboveAcrossAllUnits: "R42,850.80",
};
