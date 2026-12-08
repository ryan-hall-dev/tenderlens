// @ts-check
/**
 * Banned-words filter for AI model output (plan "Letter and wording", DESIGN.md copy rules).
 *
 * TenderLens flags prices; it never accuses people. Model-written prose that uses
 * "inflated", "corrupt" or "fraud" (or any form of them) is refused before it reaches the
 * page, the letter or an export. The filter fails closed: anything that is not plain text,
 * or that hides a banned word behind case, accents, ligatures, zero-width characters,
 * soft hyphens or hyphenation, is refused too.
 *
 * Pure ES module with no imports, so it runs in the browser and under node --test.
 */

/**
 * Word stems, matched anywhere inside a word in any case: "inflat" covers
 * inflate/inflated/inflating/inflation, "corrupt" covers corruption/corruptly/anti-corruption,
 * "fraud" covers fraudulent/fraudster/defraud.
 */
export const BANNED_WORD_STEMS = Object.freeze(["inflat", "corrupt", "fraud"]);

/** What to say instead, for refusal messages (DESIGN.md "Copy rules"). */
export const NEUTRAL_WORDING_ADVICE =
  'Describe prices as "above the fair range" and ask for an explanation; never accuse the bidder.';

// Characters that are invisible or only break a word visually: zero-width space/joiners,
// word joiner, BOM and soft hyphen.
const INVISIBLE_CHARACTERS_PATTERN = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
// A hyphen or dash with optional line break between letters ("in-\nflated").
const INTRA_WORD_BREAK_PATTERN = /(?<=\p{L})[-\u2010\u2011\u2012\u2013\u2014]\s*(?=\p{L})/gu;
const COMBINING_MARKS_PATTERN = /\p{M}+/gu;
const WORD_PATTERN = /\p{L}+/gu;

/**
 * Reduces text to the form the filter compares: compatibility-normalised (ligatures and
 * full-width letters become plain letters), accents removed, invisible characters removed,
 * lower case.
 * @param {string} text
 * @returns {string}
 */
function normaliseForComparison(text) {
  return text.normalize("NFKD").replace(COMBINING_MARKS_PATTERN, "").replace(INVISIBLE_CHARACTERS_PATTERN, "").toLowerCase();
}

/**
 * Lists the banned words found in a text (normalised, lower case, in order, without repeats).
 * @param {string} text
 * @returns {string[]}
 * @throws {TypeError} when text is not a string (callers must not pass model output unchecked)
 */
export function findBannedWords(text) {
  if (typeof text !== "string") throw new TypeError(`findBannedWords needs text, got ${typeof text}.`);
  const normalisedText = normaliseForComparison(text);
  // Checked as written and with hyphenated word breaks joined ("in-\nflated").
  const textVariants = [normalisedText, normalisedText.replace(INTRA_WORD_BREAK_PATTERN, "")];
  /** @type {string[]} */
  const bannedWords = [];
  for (const textVariant of textVariants) {
    for (const [word] of textVariant.matchAll(WORD_PATTERN)) {
      if (BANNED_WORD_STEMS.some((stem) => word.includes(stem)) && !bannedWords.includes(word)) bannedWords.push(word);
    }
  }
  return bannedWords;
}

/**
 * @typedef {{ ok: true } | { ok: false, reason: string, bannedWords: string[] }} WordingCheck
 */

/**
 * Checks model-written prose. Fails closed: non-text, or any banned word, is refused with a
 * reason the model can act on (the reason names the words so it can rewrite them).
 * @param {unknown} text
 * @returns {WordingCheck}
 */
export function checkModelWording(text) {
  if (typeof text !== "string") {
    return { ok: false, reason: "The text must be plain text.", bannedWords: [] };
  }
  const bannedWords = findBannedWords(text);
  if (bannedWords.length === 0) return { ok: true };
  return {
    ok: false,
    reason: `The text uses words TenderLens never uses: ${bannedWords.join(", ")}. ${NEUTRAL_WORDING_ADVICE}`,
    bannedWords,
  };
}

/**
 * Throws when model-written prose would break the wording rules. Use where text is about to
 * be shown or exported, as a last line of defence after checkModelWording.
 * @param {unknown} text
 * @returns {string} the same text, when it passes
 */
export function requireNeutralWording(text) {
  const wordingCheck = checkModelWording(text);
  if (!wordingCheck.ok) throw new Error(`Refused model wording: ${wordingCheck.reason}`);
  return /** @type {string} */ (text);
}
