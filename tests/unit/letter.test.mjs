// @ts-check
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkLetterProseParagraph,
  formatClarificationLetterText,
  LETTER_SIGN_OFF_LINES,
  MAXIMUM_PROSE_PARAGRAPH_CHARACTERS,
  renderClarificationLetter,
  selectLinesNeedingExplanation,
} from "../../sites/tenderlens/js/agent/letter.js";

const BID_B_EXPECTED = JSON.parse(readFileSync(new URL("../../data/expected/bid-b.json", import.meta.url), "utf8"));
const BID_A_EXPECTED = JSON.parse(readFileSync(new URL("../../data/expected/bid-a.json", import.meta.url), "utf8"));

const TENDER = { tenderNumber: "UMZ/SCM/2026/041", bidderName: "Goldline Projects" };
const OPENING_PARAGRAPH =
  "The Bid Evaluation Committee is reviewing your bid and requests clarification of the unit prices for the lines below, which are above the price range the committee obtained from market suppliers for the same goods delivered to Umzimvelo.";
const CLOSING_PARAGRAPH =
  "For each line, please provide a breakdown of the price (product, delivery and any other costs) and the specification of the product offered.";
const REPORT_DRAFT = { letterProseParagraphs: [OPENING_PARAGRAPH, CLOSING_PARAGRAPH] };

describe("selectLinesNeedingExplanation", () => {
  test("Bid B: the five lines above the range, significantly above first, each group in line order", () => {
    const lines = selectLinesNeedingExplanation(BID_B_EXPECTED);
    assert.deepEqual(
      lines.map((ratedLine) => [ratedLine.line, ratedLine.rating]),
      [
        [1, "significantly_above"],
        [5, "significantly_above"],
        [7, "significantly_above"],
        [3, "above_range"],
        [4, "above_range"],
      ],
    );
  });

  test("Bid A has none", () => {
    assert.deepEqual(selectLinesNeedingExplanation(BID_A_EXPECTED), []);
  });

  test("refuses missing results", () => {
    assert.throws(() => selectLinesNeedingExplanation(/** @type {any} */ (null)));
  });
});

describe("renderClarificationLetter", () => {
  test("code inserts the bidder, tender number, lines and prices; the model's prose goes in unchanged", () => {
    const letter = renderClarificationLetter({ tender: TENDER, results: BID_B_EXPECTED, reportDraft: REPORT_DRAFT });
    assert.equal(letter.addresseeLine, "To: Goldline Projects");
    assert.equal(letter.referenceLine, "Re: Tender UMZ/SCM/2026/041");
    assert.equal(letter.salutation, "Dear Bidder,");
    assert.equal(letter.openingParagraph, OPENING_PARAGRAPH);
    assert.equal(letter.closingParagraph, CLOSING_PARAGRAPH);
    assert.deepEqual(
      letter.lineItems.map((lineItem) => lineItem.text),
      [
        "Line 1 — Bucket, plastic, 10 L, with handle (R412.00 per unit, incl. VAT, delivered)",
        "Line 5 — Hand sanitiser, 70% alcohol, 5 L (R1,180.00 per unit, incl. VAT, delivered)",
        "Line 7 — Safety goggles, clear, anti-fog (R486.00 per unit, incl. VAT, delivered)",
        "Line 3 — Gloves, nitrile, medium, box of 100 (R168.00 per unit, incl. VAT, delivered)",
        "Line 4 — Masks, surgical, 3-ply, box of 50 (R96.00 per unit, incl. VAT, delivered)",
      ],
    );
    assert.equal(letter.replyBySentence, "Please reply by [DATE].");
    assert.deepEqual(letter.signOffLines, LETTER_SIGN_OFF_LINES);
  });

  test("plain text has every part in order and ends with a newline", () => {
    const letterText = formatClarificationLetterText(renderClarificationLetter({ tender: TENDER, results: BID_B_EXPECTED, reportDraft: REPORT_DRAFT }));
    const expectedOrder = [
      "To: Goldline Projects",
      "Re: Tender UMZ/SCM/2026/041",
      "Dear Bidder,",
      OPENING_PARAGRAPH,
      "- Line 1 — Bucket, plastic, 10 L, with handle (R412.00 per unit, incl. VAT, delivered)",
      "- Line 4 — Masks, surgical, 3-ply, box of 50 (R96.00 per unit, incl. VAT, delivered)",
      `${CLOSING_PARAGRAPH} Please reply by [DATE].`,
      "Kind regards,\n[NAME]\nBid Evaluation Committee",
    ];
    let searchFrom = 0;
    for (const expectedPart of expectedOrder) {
      const foundAt = letterText.indexOf(expectedPart, searchFrom);
      assert.ok(foundAt >= searchFrom, `missing or out of order: ${expectedPart}`);
      searchFrom = foundAt + expectedPart.length;
    }
    assert.ok(letterText.endsWith("\n"));
    assert.ok(!letterText.includes("\r"));
  });

  test("fails closed on banned words in the model's prose", () => {
    for (const badParagraph of ["These prices are inflated.", "We suspect FRAUD.", "Possible corruption."]) {
      assert.throws(
        () => renderClarificationLetter({ tender: TENDER, results: BID_B_EXPECTED, reportDraft: { letterProseParagraphs: [OPENING_PARAGRAPH, badParagraph] } }),
        /Refused letter draft/,
        badParagraph,
      );
    }
  });

  test("fails closed when the model types a price, writes two paragraphs in one, or leaves one out", () => {
    const badDrafts = [
      [OPENING_PARAGRAPH, "Line 1 at R412.00 needs an explanation."],
      [OPENING_PARAGRAPH, "Explain ZAR 96 please."],
      [`${OPENING_PARAGRAPH}\n\nA second paragraph.`, CLOSING_PARAGRAPH],
      [OPENING_PARAGRAPH, "   "],
      [OPENING_PARAGRAPH],
      [OPENING_PARAGRAPH, CLOSING_PARAGRAPH, "A third paragraph."],
      [OPENING_PARAGRAPH, /** @type {any} */ (42)],
    ];
    for (const letterProseParagraphs of badDrafts) {
      assert.throws(
        () => renderClarificationLetter({ tender: TENDER, results: BID_B_EXPECTED, reportDraft: { letterProseParagraphs } }),
        Error,
        JSON.stringify(letterProseParagraphs),
      );
    }
  });

  test("refuses a letter when no line is above the fair range", () => {
    assert.throws(
      () => renderClarificationLetter({ tender: { tenderNumber: "X/1", bidderName: "Thandeka" }, results: BID_A_EXPECTED, reportDraft: REPORT_DRAFT }),
      /nothing to ask the bidder to explain/,
    );
  });

  test("refuses a missing tender or draft", () => {
    assert.throws(() => renderClarificationLetter({ tender: /** @type {any} */ (null), results: BID_B_EXPECTED, reportDraft: REPORT_DRAFT }));
    assert.throws(() => renderClarificationLetter({ tender: TENDER, results: BID_B_EXPECTED, reportDraft: /** @type {any} */ (null) }));
  });
});

describe("checkLetterProseParagraph", () => {
  test("trims and accepts neutral prose", () => {
    assert.deepEqual(checkLetterProseParagraph(`  ${CLOSING_PARAGRAPH}  `, "closing_paragraph"), { ok: true, paragraph: CLOSING_PARAGRAPH });
  });

  test("allows numbers that are not prices", () => {
    assert.equal(checkLetterProseParagraph("Please reply within 10 working days about lines 1 and 3.", "closing_paragraph").ok, true);
  });

  test("refuses over-long prose with a reason naming the field", () => {
    const paragraphCheck = checkLetterProseParagraph("a".repeat(MAXIMUM_PROSE_PARAGRAPH_CHARACTERS + 1), "opening_paragraph");
    assert.equal(paragraphCheck.ok, false);
    if (!paragraphCheck.ok) assert.match(paragraphCheck.reason, /^opening_paragraph /);
  });
});
