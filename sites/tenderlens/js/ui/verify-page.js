// @ts-check
/**
 * "Verify a report", the script of verify.html (v2 look: DESIGN.md, no separate mock-up).
 * Everything happens in the browser: the fingerprint (short code or full hash), the check
 * record (.json) and the optional original bid file (CSV or .xlsx) go to fingerprint.js
 * `verify()`; nothing is uploaded.
 *
 * - "Matches": the record is the one the fingerprint was made from, so its recorded
 *   settings changes, exclusions and declines are shown as fact.
 * - "Does not match": the record's own claims are shown only as unverified
 *   (`untrustedRecordedData`), plus the line differences against the bid file if given.
 * - A short code always shows the 48-bit limitation message.
 * - A PDF (the printed report) or other non-JSON file chosen as the check record gets a
 *   plain message, never the JSON parser's own text.
 * - `verify.html?fingerprint=…` (the report's "Verify this report" link) fills in the
 *   fingerprint when it is a short code or a full hash; anything else is ignored. The
 *   visitor still chooses the check record.
 *
 * Built with DOM APIs only (Trusted Types safe under verify.html's strict CSP).
 */

import { parsePricingSchedule } from "../csv.js";
import { verify } from "../fingerprint.js";
import { SETTING_LABELS } from "./check.js";
import { createElement, createIcon, formatPercentFromBasisPoints, formatRandFromCents, requireElement } from "./shell.js";

/** @typedef {import("../fingerprint.js").VerifyResult} VerifyResult */
/** @typedef {import("../fingerprint.js").RecordedData} RecordedData */
/** @typedef {import("../fingerprint.js").BidFileDiff} BidFileDiff */
/** @typedef {import("../fingerprint.js").LineDifference} LineDifference */
/** @typedef {import("../fingerprint.js").CheckRecord} CheckRecord */

/** A check record for 200 lines and four replies is well under 1 MB; this leaves room. */
export const MAXIMUM_CHECK_RECORD_FILE_BYTES = 5 * 1024 * 1024;
/** Same cap as the bid file upload on "Check a bid". */
export const MAXIMUM_BID_FILE_BYTES = 2 * 1024 * 1024;

/** The query parameter the report's "Verify this report" link sets. */
export const FINGERPRINT_QUERY_PARAMETER = "fingerprint";
const SHORT_CODE_PATTERN = /^TL-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/i;
const FULL_HASH_PATTERN = /^[0-9a-f]{64}$/i;

/** Every PDF file starts with these characters. */
const PDF_FILE_SIGNATURE = "%PDF-";

const LINE_FIELD_LABELS = /** @type {Record<string, string>} */ ({
  quantity: "quantity",
  unitPriceInclVatCents: "price (incl. VAT, delivered)",
  description: "description",
});

/**
 * Parses the original bid file (CSV or .xlsx) for diffWithBidFile; a file that doesn't parse is an error
 * with the parser's row-numbered messages (they never repeat cell values).
 * @param {string} fileName
 * @returns {(bidFileBytes: Uint8Array) => { lines: import("../fingerprint.js").ScheduleLine[] }}
 */
export function createBidFileParser(fileName) {
  return (bidFileBytes) => {
    const parsed = parsePricingSchedule(bidFileBytes, { fileName });
    if (!parsed.ok) throw new Error(parsed.errors.map((scheduleError) => scheduleError.message).join(" "));
    return { lines: parsed.lines };
  };
}

/**
 * A plain message when the chosen check record file can't be one, or null when it is JSON.
 * The usual mix-up is choosing the PDF report, so that gets its own message.
 * @param {{ fileName: string, recordText: string }} recordFile
 * @returns {string | null}
 */
export function findCheckRecordFileProblem({ fileName, recordText }) {
  if (recordText.startsWith(PDF_FILE_SIGNATURE) || fileName.toLowerCase().endsWith(".pdf")) {
    return "That file is the PDF report, not the check record. Choose the check-record-….json file that was downloaded with the report.";
  }
  try {
    JSON.parse(recordText);
  } catch {
    return "That file isn't a check record (it isn't JSON). Choose the check-record-….json file that was downloaded with the report.";
  }
  return null;
}

/**
 * The fingerprint from the page address (`?fingerprint=TL-7F3A-92C1-B04E` or the 64-digit
 * hash), or null when it is missing or in any other form. Short codes come back uppercase,
 * full hashes lowercase, as the report prints them.
 * @param {string} queryString `location.search`
 * @returns {string | null}
 */
export function readFingerprintFromQueryString(queryString) {
  const value = new URLSearchParams(queryString).get(FINGERPRINT_QUERY_PARAMETER);
  if (value === null) return null;
  if (SHORT_CODE_PATTERN.test(value)) return value.toUpperCase();
  if (FULL_HASH_PATTERN.test(value)) return value.toLowerCase();
  return null;
}

/**
 * A record value as text; a missing value reads "not recorded" (never "undefined").
 * @param {unknown} value
 * @returns {string}
 */
export function asText(value) {
  if (value === undefined || value === null) return "not recorded";
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "not recorded");
}

/**
 * @param {unknown} value
 * @returns {any[]}
 */
function asList(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * A setting value for display; a record value that isn't a whole number is shown as-is.
 * @param {unknown} setting
 * @param {unknown} value
 */
function formatSettingValue(setting, value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return asText(value);
  return setting === "smallOrderBelowQuantity" ? `${value} units` : `${formatPercentFromBasisPoints(value)}%`;
}

/**
 * Bid file vs check record value for one line field.
 * @param {string} field
 * @param {number | string} value
 */
function formatLineFieldValue(field, value) {
  if (field === "unitPriceInclVatCents" && typeof value === "number" && Number.isSafeInteger(value)) return formatRandFromCents(value);
  return field === "description" ? `“${asText(value)}”` : asText(value);
}

/**
 * The recorded settings changes, exclusions and declines as sentences. Values come from
 * the record file, so every field is read defensively (an altered record may hold anything).
 * @param {RecordedData} recordedData
 * @returns {string[]}
 */
export function describeRecordedData(recordedData) {
  const exclusions = recordedData?.recordedExclusions ?? {};
  return [
    ...asList(recordedData?.recordedChanges).map(
      (change) =>
        `${SETTING_LABELS[asText(change?.setting)] ?? asText(change?.setting)} was changed from the policy default ${formatSettingValue(change?.setting, change?.policyValue)} to ${formatSettingValue(change?.setting, change?.settingValue)}. Reason given: “${asText(change?.reason)}”.`,
    ),
    ...asList(exclusions.excludedSuppliers).map(
      (excludedSupplier) => `Market supplier excluded: ${asText(excludedSupplier?.supplierName ?? excludedSupplier?.supplierId)}. Reason given: “${asText(excludedSupplier?.reason)}”.`,
    ),
    ...asList(exclusions.excludedMatches).map(
      (excludedMatch) =>
        `Line ${asText(excludedMatch?.line)}: market supplier ${asText(excludedMatch?.supplierId)}'s match ${asText(excludedMatch?.sku)} was excluded from the range. Reason given: “${asText(excludedMatch?.reason)}”.`,
    ),
    ...asList(exclusions.declinedSuppliers).map(
      (declinedSupplier) => `Market supplier ${asText(declinedSupplier?.supplierId)} was declined on the permission card and not asked.`,
    ),
  ];
}

/**
 * One sentence per line difference between the original bid file and the check record.
 * @param {LineDifference} difference
 * @returns {string}
 */
export function describeLineDifference(difference) {
  if (difference.kind === "only_in_check_record") return `Line ${difference.line} is in the check record but not in the bid file.`;
  if (difference.kind === "only_in_bid_file") return `Line ${difference.line} is in the bid file but missing from the check record.`;
  return difference.fieldChanges
    .map(
      (fieldChange) =>
        `Line ${difference.line} ${LINE_FIELD_LABELS[fieldChange.field] ?? fieldChange.field}: the bid file says ${formatLineFieldValue(fieldChange.field, fieldChange.bidFileValue)}, the check record says ${formatLineFieldValue(fieldChange.field, fieldChange.checkRecordValue)}.`,
    )
    .join(" ");
}

/**
 * @param {string} isoTimestamp
 */
function formatCreatedAt(isoTimestamp) {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return asText(isoTimestamp);
  return `${date.toLocaleDateString("en-ZA", { day: "2-digit", month: "short", year: "numeric" })} at ${date.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" })}`;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function mountVerifyPage() {
  const form = /** @type {HTMLFormElement} */ (requireElement("#verify-form"));
  const fingerprintInput = /** @type {HTMLInputElement} */ (requireElement("#verify-fingerprint"));
  const recordInput = /** @type {HTMLInputElement} */ (requireElement("#verify-record-file"));
  const bidInput = /** @type {HTMLInputElement} */ (requireElement("#verify-bid-file"));
  const submitButton = /** @type {HTMLButtonElement} */ (requireElement("#verify-submit"));
  const formError = requireElement("#verify-form-error");
  const resultRegion = requireElement("#verify-result");
  const fingerprintFromAddress = readFingerprintFromQueryString(location.search);
  if (fingerprintFromAddress !== null) fingerprintInput.value = fingerprintFromAddress;

  const clearOutcome = () => {
    formError.hidden = true;
    formError.textContent = "";
    resultRegion.replaceChildren();
    for (const input of [fingerprintInput, recordInput, bidInput]) input.removeAttribute("aria-invalid");
  };
  for (const input of [fingerprintInput, recordInput, bidInput]) input.addEventListener("change", clearOutcome);

  /**
   * @param {string} message
   * @param {HTMLInputElement} [invalidInput]
   */
  const showFormError = (message, invalidInput) => {
    formError.textContent = message;
    formError.hidden = false;
    if (invalidInput) {
      invalidInput.setAttribute("aria-invalid", "true");
      invalidInput.focus();
    }
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearOutcome();
    const inputs = await readVerifyInputs({ fingerprintInput, recordInput, bidInput });
    if ("problem" in inputs) {
      showFormError(inputs.problem, inputs.invalidInput);
      return;
    }
    submitButton.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      const result = await verify(inputs.verifyInputs);
      if (result.status === "invalid_input") {
        showFormError(result.invalidInputMessage);
        return;
      }
      resultRegion.replaceChildren(renderOutcome(result, inputs.recordJsonText, inputs.bidFileName));
      const heading = resultRegion.querySelector("h2");
      if (heading instanceof HTMLElement) heading.focus();
    } catch (error) {
      showFormError(`Verification couldn't run: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      submitButton.disabled = false;
      form.removeAttribute("aria-busy");
    }
  });
}

/**
 * Reads and checks the form inputs (presence and file size caps) before verify() runs.
 * @param {{ fingerprintInput: HTMLInputElement, recordInput: HTMLInputElement, bidInput: HTMLInputElement }} inputs
 * @returns {Promise<
 *   { verifyInputs: Parameters<typeof verify>[0], recordJsonText: string, bidFileName: string | null } |
 *   { problem: string, invalidInput?: HTMLInputElement }
 * >}
 */
async function readVerifyInputs({ fingerprintInput, recordInput, bidInput }) {
  const fingerprintText = fingerprintInput.value.trim();
  if (fingerprintText === "") return { problem: "Enter the fingerprint printed on the report.", invalidInput: fingerprintInput };
  const recordFile = recordInput.files?.[0];
  if (!recordFile) return { problem: "Choose the check record (.json) that was exported with the report.", invalidInput: recordInput };
  if (recordFile.size > MAXIMUM_CHECK_RECORD_FILE_BYTES) {
    return { problem: `The check record is larger than ${MAXIMUM_CHECK_RECORD_FILE_BYTES / (1024 * 1024)} MB, so it isn't a TenderLens check record. Choose the .json exported with the report.`, invalidInput: recordInput };
  }
  const bidFile = bidInput.files?.[0] ?? null;
  if (bidFile && bidFile.size > MAXIMUM_BID_FILE_BYTES) {
    return { problem: `The bid file is larger than ${MAXIMUM_BID_FILE_BYTES / (1024 * 1024)} MB. Choose the original pricing schedule (CSV or Excel).`, invalidInput: bidInput };
  }
  const recordJsonText = await recordFile.text();
  const recordFileProblem = findCheckRecordFileProblem({ fileName: recordFile.name, recordText: recordJsonText });
  if (recordFileProblem !== null) return { problem: recordFileProblem, invalidInput: recordInput };
  /** @type {Parameters<typeof verify>[0]} */
  const verifyInputs = { fingerprintInput: fingerprintText, recordJsonText };
  if (bidFile) {
    verifyInputs.bidFileBytes = new Uint8Array(await bidFile.arrayBuffer());
    verifyInputs.parseBidFile = createBidFileParser(bidFile.name);
  }
  return { verifyInputs, recordJsonText, bidFileName: bidFile?.name ?? null };
}

/**
 * @param {Exclude<VerifyResult, { status: 'invalid_input' }>} result
 * @param {string} recordJsonText already parsed successfully by verify()
 * @param {string | null} bidFileName
 * @returns {HTMLElement}
 */
function renderOutcome(result, recordJsonText, bidFileName) {
  const shortCodeNotice = result.shortCodeLimitationMessage
    ? createElement("p", { className: "notice notice--amber verify-short-code" }, [createElement("strong", { text: "Short code used. " }), result.shortCodeLimitationMessage])
    : null;
  const recomputed = createElement("p", { className: "verify-outcome__fingerprint" }, [
    "Fingerprint of the check record you loaded: ",
    createElement("span", { className: "fingerprint num", text: result.recomputedFingerprint.shortCode }),
    createElement("span", { className: "verify-outcome__hash num", text: result.recomputedFingerprint.fullHash }),
  ]);

  if (result.status === "matches") {
    // A match means the record is exactly the one the fingerprint was made from; its fields
    // are still read defensively because any JSON object with a matching hash gets here.
    const checkRecord = /** @type {Partial<CheckRecord>} */ (JSON.parse(recordJsonText));
    const recordedStatements = describeRecordedData(result.recordedData);
    return createElement("section", { className: "verify-outcome verify-outcome--match", attributes: { "aria-labelledby": "verify-outcome-heading" } }, [
      renderOutcomeHeader({ iconName: "tick", title: "Matches the fingerprint you entered", detail: recomputed }),
      createElement("div", { className: "verify-outcome__body" }, [
        createElement("p", { className: "verify-outcome__text", text: "This check record is the one the fingerprint was made from." }),
        createElement("dl", { className: "verify-record" }, [
          renderRecordFact("Checked on", formatCreatedAt(asText(checkRecord.createdAt))),
          renderRecordFact("Tender", asText(checkRecord.tender?.tenderNumber)),
          renderRecordFact("Bidder", asText(checkRecord.tender?.bidderName)),
          renderRecordFact("Bid file", `${asText(checkRecord.bidFile?.fileName)} · ${asList(checkRecord.scheduleLines).length} lines`),
          renderRecordFact("Market supplier replies", String(asList(checkRecord.receipts).length)),
        ]),
        createElement("h3", { className: "verify-outcome__subtitle", text: "Recorded changes, exclusions and declines" }),
        recordedStatements.length === 0
          ? createElement("p", { className: "verify-outcome__text", text: "None: allowances at policy defaults, no market supplier excluded or declined, no matches excluded." })
          : createElement("ul", { className: "verify-outcome__list" }, recordedStatements.map((statement) => createElement("li", { text: statement }))),
        result.bidFileDiff ? renderBidFileComparison(result.bidFileDiff, bidFileName) : null,
        shortCodeNotice,
      ]),
    ]);
  }

  const untrustedStatements = describeRecordedData(result.untrustedRecordedData);
  return createElement("section", { className: "verify-outcome verify-outcome--mismatch", attributes: { "aria-labelledby": "verify-outcome-heading" } }, [
    renderOutcomeHeader({ iconName: "octagon", title: "Does not match", detail: null }),
    createElement("div", { className: "verify-outcome__body" }, [
      createElement("p", {
        className: "verify-outcome__text",
        text: "The check record you loaded doesn't give the fingerprint you entered. Either the record was changed after the check, it belongs to a different check, or the fingerprint was mistyped.",
      }),
      result.bidFileDiff
        ? renderBidFileComparison(result.bidFileDiff, bidFileName)
        : createElement("p", { className: "verify-outcome__text", text: "Add the original bid file (CSV or Excel) and verify again to see which lines and prices differ." }),
      createElement("div", { className: "verify-untrusted" }, [
        createElement("h3", { className: "verify-outcome__subtitle", text: "What the loaded record claims (not verified)" }),
        createElement("p", {
          className: "verify-untrusted__note",
          text: "Because the fingerprint doesn't match, none of this can be trusted. It is shown only to help you find what changed.",
        }),
        untrustedStatements.length === 0
          ? createElement("p", { className: "verify-untrusted__note", text: "The record claims no settings changes, exclusions or declines." })
          : createElement("ul", { className: "verify-outcome__list" }, untrustedStatements.map((statement) => createElement("li", { text: `Claimed: ${statement}` }))),
      ]),
      shortCodeNotice,
      recomputed,
      createElement("p", { className: "verify-outcome__next", text: "Re-run the check from the original bid file to see the unaltered result." }),
    ]),
  ]);
}

/**
 * The outcome's coloured header band: icon, "Result" label and the focusable heading.
 * @param {{ iconName: "tick" | "octagon", title: string, detail: HTMLElement | null }} header
 */
function renderOutcomeHeader({ iconName, title, detail }) {
  return createElement("div", { className: "verify-outcome__header" }, [
    createElement("span", { className: "verify-outcome__icon" }, [createIcon(iconName, 28)]),
    createElement("div", { className: "verify-outcome__heading" }, [
      createElement("p", { className: "verify-outcome__eyebrow", text: "Result" }),
      createElement("h2", { className: "verify-outcome__title", text: title, attributes: { id: "verify-outcome-heading", tabindex: "-1" } }),
      detail,
    ]),
  ]);
}

/**
 * @param {string} label
 * @param {string} value
 */
function renderRecordFact(label, value) {
  return createElement("div", { className: "verify-record__fact" }, [createElement("dt", { text: label }), createElement("dd", { text: value })]);
}

/**
 * @param {BidFileDiff} bidFileDiff
 * @param {string | null} bidFileName
 */
function renderBidFileComparison(bidFileDiff, bidFileName) {
  const fileLabel = bidFileName ?? "the bid file";
  const differences = bidFileDiff.lineDifferences.map(describeLineDifference);
  // Worded against "the check record" (not "the check") because under "Does not match" the
  // record's own SHA-256 and lines are only claims.
  let summary;
  if (bidFileDiff.bidFileMatchesRecordedSha256 && differences.length === 0) {
    summary = `${fileLabel}: its SHA-256 and every line match the check record.`;
  } else if (bidFileDiff.bidFileMatchesRecordedSha256) {
    summary = `${fileLabel}: its SHA-256 is the one named in the check record, but these lines differ from the record:`;
  } else if (differences.length === 0) {
    summary = `${fileLabel} is not byte-for-byte the file named in the check record, but every line has the same quantity, price and description.`;
  } else {
    summary = `${fileLabel} differs from the check record:`;
  }
  return createElement("div", { className: "verify-bid-file", attributes: { "data-matches": String(bidFileDiff.bidFileMatchesRecordedSha256 && differences.length === 0) } }, [
    createElement("h3", { className: "verify-outcome__subtitle", text: "Original bid file" }),
    createElement("p", { className: "verify-outcome__text", text: summary }),
    differences.length > 0 ? createElement("ul", { className: "verify-outcome__list verify-bid-file__differences" }, differences.map((text) => createElement("li", { text }))) : null,
  ]);
}

if (typeof document !== "undefined" && document.getElementById("verify-form")) mountVerifyPage();
