// Checks the settings panel's model check against a provider's /models list.
// Run from the repository root: node --test "tests/**/*.test.mjs"
// The lists are made up in each provider's format. Nothing is sent anywhere.
import assert from "node:assert/strict";
import test from "node:test";
import { isPublishedModel } from "../../../../skills/agentify-website/runtime/model.js";

/**
 * Tests isPublishedModel, which tells whether a provider's model list includes a model.
 *
 * Google's list names each model "models/<name>". Most other lists have no prefix.
 */
class ModelTest {
  /**
   * Google's list, with the "models/" prefix on each entry.
   */
  static GOOGLE_MODELS = ["models/gemini-3.8-flash", "models/gemini-2.5-flash"];

  /**
   * A list with no prefix, as OpenAI's is.
   */
  static PLAIN_MODELS = ["gpt-5.5", "gpt-5.4-mini"];

  /**
   * Against Google's list, a Gemini model passes with or without "models/", and an
   * unknown one fails.
   */
  static testGoogleList() {
    assert.equal(isPublishedModel("gemini-3.8-flash", ModelTest.GOOGLE_MODELS), true);
    assert.equal(isPublishedModel("models/gemini-3.8-flash", ModelTest.GOOGLE_MODELS), true);
    assert.equal(isPublishedModel("gemini-9-unknown", ModelTest.GOOGLE_MODELS), false);
  }

  /**
   * Against a list with no prefix, a model typed with "models/" fails.
   */
  static testPlainList() {
    assert.equal(isPublishedModel("gpt-5.5", ModelTest.PLAIN_MODELS), true);
    assert.equal(isPublishedModel("models/gpt-5.5", ModelTest.PLAIN_MODELS), false);
  }

  /**
   * A quoted name, as pasted from a profile, is compared without its quotes.
   */
  static testQuotedName() {
    assert.equal(isPublishedModel("\"gemini-3.8-flash\"", ModelTest.GOOGLE_MODELS), true);
  }

  /**
   * An empty or missing list includes no model.
   */
  static testNoList() {
    assert.equal(isPublishedModel("gpt-5.5", []), false);
    assert.equal(isPublishedModel("gpt-5.5", null), false);
  }
}

test("against Google's list, a Gemini model passes with or without models/", ModelTest.testGoogleList);
test("against a list with no prefix, a model typed with models/ fails", ModelTest.testPlainList);
test("a quoted model name is compared without its quotes", ModelTest.testQuotedName);
test("an empty or missing list includes no model", ModelTest.testNoList);
