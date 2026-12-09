// @ts-check
/**
 * Clarification request letter (plan "Letter and wording", docs/design/screens/Report.dc.html).
 *
 * Code renders everything factual: the addressee (bidder name), the tender number, the list
 * of lines above the fair range with their bid prices, the reply-by and sign-off lines.
 * The AI model writes only two neutral prose paragraphs (`reportDraft.letterProseParagraphs`:
 * opening, closing). It never sees the bidder name or tender number and never types a price.
 * Every prose paragraph passes the banned-words filter (wording.js) again when rendered, so
 * a draft that slipped past an earlier check still can't reach the page or a download.
 *
 * Pure ES module (imports only wording.js), so it runs in the browser and under node --test.
 */

import { checkModelWording, requireNeutralWording } from "./wording.js";

/** @typedef {import("../fair-range.js").FairRangeResult} FairRangeResult */
/** @typedef {import("../fair-range.js").RatedLine} RatedLine */
/** @typedef {import("../fingerprint.js").Tender} Tender */
/** @typedef {import("../state.js").ReportDraft} ReportDraft */

export const LETTER_SALUTATION = "Dear Bidder,";
/** Placeholders the committee fills in before sending (TenderLens never sends anything). */
export const REPLY_BY_SENTENCE = "Please reply by [DATE].";
export const LETTER_SIGN_OFF_LINES = Object.freeze(["Kind regards,", "[NAME]", "Bid Evaluation Committee"]);
export const MAXIMUM_PROSE_PARAGRAPH_CHARACTERS = 1200;
export const LETTER_PROSE_PARAGRAPH_COUNT = 2;

/** Lines that need an explanation, most serious first (as in the design's letter). */
const RATINGS_NEEDING_EXPLANATION = Object.freeze(["significantly_above", "above_range"]);
// A rand amount such as "R412", "R 1,180.00" or "ZAR 96": prices come from code only.
const RAND_AMOUNT_PATTERN = /\b(?:ZAR|R)\s?\d/;

/**
 * Integer cents as rand, e.g. 118000 → "R1,180.00".
 * @param {number} cents
 * @returns {string}
 */
export function formatRandFromCents(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`formatRandFromCents needs whole, non-negative cents; got ${cents}.`);
  const wholeRands = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `R${wholeRands}.${String(cents % 100).padStart(2, "0")}`;
}

/**
 * The rated lines the letter lists: every line above the fair range, significantly above
 * first, then above range, each group in line order.
 * @param {Pick<FairRangeResult, "lines">} results
 * @returns {RatedLine[]}
 */
export function selectLinesNeedingExplanation(results) {
  if (!results || !Array.isArray(results.lines)) throw new Error("selectLinesNeedingExplanation needs fair-range results with lines.");
  return RATINGS_NEEDING_EXPLANATION.flatMap((rating) =>
    results.lines.filter((ratedLine) => ratedLine.rating === rating).sort((first, second) => first.line - second.line),
  );
}

/**
 * @typedef {{ ok: true, paragraph: string } | { ok: false, reason: string }} ProseParagraphCheck
 */

/**
 * Checks one model-written prose paragraph: plain text, not empty, not too long, a single
 * paragraph, no rand amounts (code lists the prices) and no banned words.
 * @param {unknown} paragraph
 * @param {string} paragraphLabel e.g. "opening_paragraph", used in the reason
 * @returns {ProseParagraphCheck} the trimmed paragraph when it passes
 */
export function checkLetterProseParagraph(paragraph, paragraphLabel) {
  if (typeof paragraph !== "string" || paragraph.trim() === "") {
    return { ok: false, reason: `${paragraphLabel} must be a non-empty paragraph of plain text.` };
  }
  const trimmedParagraph = paragraph.trim();
  if (trimmedParagraph.length > MAXIMUM_PROSE_PARAGRAPH_CHARACTERS) {
    return { ok: false, reason: `${paragraphLabel} is longer than ${MAXIMUM_PROSE_PARAGRAPH_CHARACTERS} characters; keep it short.` };
  }
  if (/\n\s*\n/.test(trimmedParagraph)) {
    return { ok: false, reason: `${paragraphLabel} must be one paragraph.` };
  }
  if (RAND_AMOUNT_PATTERN.test(trimmedParagraph)) {
    return { ok: false, reason: `${paragraphLabel} contains a price. Leave prices out: TenderLens lists each line and its bid price itself.` };
  }
  const wordingCheck = checkModelWording(trimmedParagraph);
  if (!wordingCheck.ok) return { ok: false, reason: `${paragraphLabel}: ${wordingCheck.reason}` };
  return { ok: true, paragraph: trimmedParagraph };
}

/**
 * @typedef {object} LetterLineItem
 * @property {number} line
 * @property {string} description
 * @property {number} bidUnitCents
 * @property {RatedLine["rating"]} rating
 * @property {string} text e.g. "Line 1 — Bucket, plastic, 10 L, with handle (R412.00 per unit, incl. VAT, delivered)"
 */

/**
 * @typedef {object} ClarificationLetter
 * @property {string} addresseeLine "To: <bidder name>" (inserted by code only)
 * @property {string} referenceLine "Re: Tender <tender number>" (inserted by code only)
 * @property {string} salutation
 * @property {string} openingParagraph model-written, wording-checked
 * @property {LetterLineItem[]} lineItems code-rendered
 * @property {string} closingParagraph model-written, wording-checked
 * @property {string} replyBySentence
 * @property {readonly string[]} signOffLines
 */

/**
 * Renders the clarification request. Throws (fails closed) when the draft's prose breaks the
 * wording rules, when no line is above the fair range, or when inputs are missing.
 * @param {{ tender: Pick<Tender, "bidderName" | "tenderNumber">, results: Pick<FairRangeResult, "lines">, reportDraft: ReportDraft }} letterInputs
 * @returns {ClarificationLetter}
 */
export function renderClarificationLetter({ tender, results, reportDraft }) {
  if (!tender || typeof tender.bidderName !== "string" || typeof tender.tenderNumber !== "string") {
    throw new Error("renderClarificationLetter needs the tender's bidder name and tender number.");
  }
  const paragraphs = reportDraft?.letterProseParagraphs;
  if (!Array.isArray(paragraphs) || paragraphs.length !== LETTER_PROSE_PARAGRAPH_COUNT) {
    throw new Error(`renderClarificationLetter needs exactly ${LETTER_PROSE_PARAGRAPH_COUNT} prose paragraphs (opening, closing).`);
  }
  const [openingParagraph, closingParagraph] = paragraphs.map((paragraph, paragraphIndex) => {
    const paragraphCheck = checkLetterProseParagraph(paragraph, paragraphIndex === 0 ? "The opening paragraph" : "The closing paragraph");
    if (!paragraphCheck.ok) throw new Error(`Refused letter draft: ${paragraphCheck.reason}`);
    return requireNeutralWording(paragraphCheck.paragraph);
  });
  const linesNeedingExplanation = selectLinesNeedingExplanation(results);
  if (linesNeedingExplanation.length === 0) {
    throw new Error("No line is above the fair range, so there is nothing to ask the bidder to explain.");
  }
  return {
    addresseeLine: `To: ${tender.bidderName}`,
    referenceLine: `Re: Tender ${tender.tenderNumber}`,
    salutation: LETTER_SALUTATION,
    openingParagraph,
    lineItems: linesNeedingExplanation.map((ratedLine) => ({
      line: ratedLine.line,
      description: ratedLine.description,
      bidUnitCents: ratedLine.bidUnitCents,
      rating: ratedLine.rating,
      text: `Line ${ratedLine.line} — ${ratedLine.description} (${formatRandFromCents(ratedLine.bidUnitCents)} per unit, incl. VAT, delivered)`,
    })),
    closingParagraph,
    replyBySentence: REPLY_BY_SENTENCE,
    signOffLines: LETTER_SIGN_OFF_LINES,
  };
}

/**
 * The letter as plain text for "Copy request text" and the .txt download.
 * @param {ClarificationLetter} letter
 * @returns {string} LF line endings, ending with a newline
 */
export function formatClarificationLetterText(letter) {
  return [
    letter.addresseeLine,
    letter.referenceLine,
    "",
    letter.salutation,
    "",
    letter.openingParagraph,
    "",
    ...letter.lineItems.map((lineItem) => `- ${lineItem.text}`),
    "",
    `${letter.closingParagraph} ${letter.replyBySentence}`,
    "",
    ...letter.signOffLines,
    "",
  ].join("\n");
}
