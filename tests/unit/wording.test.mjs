// @ts-check
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BANNED_WORD_STEMS,
  checkModelWording,
  findBannedWords,
  requireNeutralWording,
} from "../../sites/tenderlens/js/agent/wording.js";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("findBannedWords", () => {
  test("finds every form of the three banned words, in any case", () => {
    const bannedForms = [
      "inflated", "Inflated", "INFLATED", "inflate", "inflates", "inflating", "inflation", "overinflated",
      "corrupt", "Corruption", "corrupted", "corruptly", "anti-corruption",
      "fraud", "FRAUDULENT", "fraudster", "defraud", "defrauded",
    ];
    for (const bannedForm of bannedForms) {
      assert.notDeepEqual(findBannedWords(`The price is ${bannedForm} here.`), [], bannedForm);
    }
  });

  test("sees through accents, ligatures, full-width letters, invisible characters and hyphenation", () => {
    const disguisedForms = [
      "inﬂated", // "fl" ligature
      "ｆｒａｕｄ", // full-width letters
      "corrúpt", // accent
      "in​flated", // zero-width space
      "fra­ud", // soft hyphen
      "in-\nflated", // hyphenated across a line break
      "cor‐rupt", // Unicode hyphen
    ];
    for (const disguisedForm of disguisedForms) {
      assert.notDeepEqual(findBannedWords(disguisedForm), [], JSON.stringify(disguisedForm));
    }
  });

  test("lists each banned word once, in order", () => {
    assert.deepEqual(findBannedWords("Fraud, fraud and corruption, not inflation."), ["fraud", "corruption", "inflation"]);
  });

  test("leaves neutral committee wording alone", () => {
    const neutralText =
      "The Bid Evaluation Committee requests clarification of the unit prices below, which are above the fair range the committee obtained from market suppliers. Please explain each price.";
    assert.deepEqual(findBannedWords(neutralText), []);
    assert.deepEqual(findBannedWords("Deflation, influence, infrastructure and rupture are fine."), []);
  });

  test("refuses anything that is not text", () => {
    assert.throws(() => findBannedWords(/** @type {any} */ (undefined)), TypeError);
    assert.throws(() => findBannedWords(/** @type {any} */ ({ text: "fine" })), TypeError);
  });

  test("covers the stems the design forbids", () => {
    assert.deepEqual([...BANNED_WORD_STEMS], ["inflat", "corrupt", "fraud"]);
  });
});

describe("checkModelWording and requireNeutralWording (fail closed)", () => {
  test("passes neutral text", () => {
    assert.deepEqual(checkModelWording("Please explain the price of these lines."), { ok: true });
    assert.equal(requireNeutralWording("Please explain."), "Please explain.");
  });

  test("refuses banned words with a reason that names them and says what to write instead", () => {
    const wordingCheck = checkModelWording("These prices look inflated.");
    assert.equal(wordingCheck.ok, false);
    if (wordingCheck.ok) return;
    assert.deepEqual(wordingCheck.bannedWords, ["inflated"]);
    assert.match(wordingCheck.reason, /inflated/);
    assert.match(wordingCheck.reason, /above the fair range/);
    assert.throws(() => requireNeutralWording("This is fraud."), /Refused model wording/);
  });

  test("refuses non-text model output", () => {
    for (const notText of [undefined, null, 42, ["fine"], { text: "fine" }]) {
      assert.equal(checkModelWording(notText).ok, false, JSON.stringify(notText));
      assert.throws(() => requireNeutralWording(notText));
    }
  });
});

/**
 * Site source files whose words a visitor or the AI model reads: pages, scripts, styles,
 * agent networks and manifests. Generated copies (runtime, shared, samples, catalogue data),
 * vendored third-party libraries (vendor: copied byte-for-byte, never edited), fonts and the
 * site test suites are skipped.
 * @param {string} directory
 * @returns {string[]}
 */
function listSiteCopyFiles(directory) {
  const skippedDirectoryNames = new Set(["runtime", "shared", "samples", "fonts", "tests", "data", "node_modules", "vendor"]);
  const copyFileExtensions = new Set([".html", ".js", ".mjs", ".css", ".hocon", ".json", ".txt", ".md"]);
  /** @type {string[]} */
  const files = [];
  for (const entryName of readdirSync(directory)) {
    const entryPath = path.join(directory, entryName);
    if (statSync(entryPath).isDirectory()) {
      if (!skippedDirectoryNames.has(entryName)) files.push(...listSiteCopyFiles(entryPath));
    } else if (copyFileExtensions.has(path.extname(entryName))) {
      files.push(entryPath);
    }
  }
  return files;
}

/**
 * fflate's decompressor class is named `Inflate` (js/xlsx.js imports it). That code identifier
 * is never shown to a visitor or the AI model, so only that exact capitalised whole word is
 * removed before scanning; "inflate", "inflated" and every other form in copy is still caught.
 * @param {string} sourceText
 */
function withoutFflateClassName(sourceText) {
  return sourceText.replace(/\bInflate\b/g, "");
}

describe("repository copy", () => {
  test("the fflate class-name exemption is narrow: only the identifier Inflate is skipped", () => {
    assert.deepEqual(findBannedWords(withoutFflateClassName("import { Inflate } from 'fflate'; new Inflate(cb);")), []);
    assert.deepEqual(
      findBannedWords(withoutFflateClassName("Inflate prices are inflated; inflate, INFLATE, Inflated, AsyncInflate")),
      ["inflated", "inflate", "asyncinflate"],
    );
  });

  test("no site source uses a banned word (outside the filter itself)", () => {
    const filterSourcePath = path.join(REPOSITORY_ROOT, "sites", "tenderlens", "js", "agent", "wording.js");
    const offendingFiles = listSiteCopyFiles(path.join(REPOSITORY_ROOT, "sites"))
      .filter((filePath) => filePath !== filterSourcePath)
      .map((filePath) => ({ file: path.relative(REPOSITORY_ROOT, filePath), bannedWords: findBannedWords(withoutFflateClassName(readFileSync(filePath, "utf8"))) }))
      .filter((fileResult) => fileResult.bannedWords.length > 0);
    assert.deepEqual(offendingFiles, []);
  });
});
