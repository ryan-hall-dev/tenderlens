// @ts-check
// What each beat of the demo video says and shows, from docs/submission/video-script.md
// (Beats table). Each beat is held on screen about as long as its line takes to say, so the
// user's voiceover fits without editing the video.

const WORDS_SPOKEN_PER_SECOND = 2.5;
const BREATH_SECONDS_PER_BEAT = 0.6;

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

export const BEATS = {
  opening: defineBeat(
    "opening",
    null,
    null,
    "Overpaying on public tenders costs South Africa billions. Municipalities ran up 40 billion rand of irregular spending in a single year.",
  ),
  home: defineBeat(
    "home",
    null,
    null,
    "Bid committees see every price, but have no quick way to test it against the market. TenderLens does that, before the contract is signed.",
  ),
  sampleBid: defineBeat("sample-bid", "Load a bid", 1, "Here's a fictional 400 thousand rand bid. I'll follow one line: a ten-litre bucket, bid at 412 rand."),
  permissionCards: defineBeat(
    "permission-cards",
    "You see exactly what is shared",
    2,
    "Its agent asks four market supplier websites for prices. Before each one, I see exactly what is sent: the bucket's description, quantity and town. Never the bidder, the prices or the tender number.",
  ),
  supplierAgents: defineBeat(
    "supplier-agents",
    "Each supplier's own agent quotes",
    3,
    "Each market supplier's own agent matches the bucket from its own website and quotes, in my browser.",
  ),
  results: defineBeat(
    "results",
    "Fixed rules rate every line",
    4,
    "Fixed rules, not the AI, rate every line. Three are significantly above, two above: 129 thousand rand over the fair range, 32 percent of the bid.",
  ),
  evidence: defineBeat(
    "evidence",
    "Evidence behind every flag",
    5,
    "Four suppliers matched the bucket, delivered from 38 rand 70 to 51 rand 08. The median plus allowances puts the top of the fair range at 54 rand 91. The bid is 650 percent above: 42 thousand rand over, for 120 buckets.",
  ),
  report: defineBeat(
    "report",
    "Report and neutral draft — you approve",
    6,
    "I get an evidence report for the file, and the agent drafts a neutral request that lists the bucket. Nothing downloads until I approve, and nothing goes to the bidder.",
  ),
  verify: defineBeat("verify", "Anyone can verify", 7, "And anyone can verify what the report was based on."),
  conformance: defineBeat(
    "conformance",
    "9 of 9 conformance checks",
    8,
    "Five independent agentic websites, and a public conformance check: nine of nine pass. TenderLens flags prices, not people. The committee decides.",
  ),
};

/** The on-screen caption of a beat as the cue sheet shows it, e.g. "3 · Each supplier's own agent quotes". */
export function cueSheetCaptions() {
  return new Map(
    Object.values(BEATS).map((beat) => [beat.beatId, beat.captionText === null ? "" : `${beat.captionNumber} · ${beat.captionText}`]),
  );
}

/** The figures the narration quotes (docs/submission/video-script.md), to compare with the run. */
export const FIGURES_IN_THE_SCRIPT = {
  summaryCardCounts: { "Significantly above": "3", "Above range": "2", "Within range": "14", "Not checked": "1" },
  amountAboveFairRange: "R129,474.80",
  percentOfBidTotal: "32%",
  lineOneDeliveredPricesLowestFirst: ["R38.70", "R44.99", "R50.51", "R51.08"],
  lineOneMedian: "R47.75",
  lineOneTopOfRange: "R54.91",
  lineOneBidPrice: "R412.00",
  lineOnePercentAboveTop: "+650%",
  lineOneAmountAboveAcrossAllUnits: "R42,850.80",
};
