// @ts-check
/**
 * Tamper evidence for TenderLens reports: the canonical check record, its SHA-256
 * fingerprint, and verification of a fingerprint against an exported check record
 * (optionally diffed against the original bid CSV).
 *
 * Pure ES module for browsers and Node >= 20. Hashing uses `globalThis.crypto.subtle`
 * only, read on every call (no clock, no I/O, no other globals).
 *
 * The check record goes into the downloaded report, never into model context, so it
 * may hold the bidder name and tender number (they are printed in the report anyway).
 */

export const CHECK_RECORD_VERSION = "TENDERLENS-RECORD/1";

export const WEB_CRYPTO_UNAVAILABLE_MESSAGE =
  "This browser can't compute fingerprints: Web Crypto unavailable (needs HTTPS or localhost)";

/** Shown whenever a short code (not the full hash) was used to verify. */
export const SHORT_CODE_LIMITATION_MESSAGE =
  "The short code checks only the first 48 bits (12 hex digits) of the fingerprint and isn't collision-proof. Use the full SHA-256 hash from the report annex for disputes.";

const SHORT_CODE_PREFIX = "TL-";
const SHORT_CODE_HEX_DIGIT_COUNT = 12;
const SHORT_CODE_GROUP_SIZE = 4;
const FULL_HASH_HEX_DIGIT_COUNT = 64;
const LOWERCASE_SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/**
 * @typedef {null | boolean | number | string | CanonicalJsonValue[] | { [key: string]: CanonicalJsonValue }} CanonicalJsonValue
 *
 * @typedef {{
 *   tenderNumber: string, municipality?: string, tenderDescription?: string,
 *   deliveryTown: string, bidderName: string
 * }} Tender
 *
 * One pricing-schedule line, money in integer cents (VAT-inclusive, delivered).
 * @typedef {{
 *   line: number, description: string, quantity: number, unit: string, unitPriceInclVatCents: number
 * }} ScheduleLine
 *
 * @typedef {{ fileName: string, fileSha256: string, lines: ScheduleLine[] }} Schedule
 *
 * Settings and policy are maps of integer values (basis points, or a quantity).
 * @typedef {Record<string, number>} SettingsValues
 *
 * One setting that differs from policy, exactly as policy.js `diffSettingsFromPolicy` returns it:
 * `{setting, policyValue, settingValue, reason}`.
 * @typedef {import("./policy.js").SettingChange} SettingChange
 * @typedef {{ supplierId: string, supplierName: string, reason: string }} ExcludedSupplier
 * @typedef {{ line: number, supplierId: string, sku: string, reason: string }} ExcludedMatch
 * A supplier the user declined to contact on its permission card.
 * @typedef {{ supplierId: string }} DeclinedSupplier
 * Per-supplier outcome from computeFairRange (`results.supplierStatuses`).
 * @typedef {import("./fair-range.js").SupplierStatus} SupplierStatus
 *
 * A raw `quote_items` result (see the plan's Receipt contract).
 * @typedef {{ format: string, supplierId: string, town: string, request_text: string, items: object[] }} Receipt
 *
 * @typedef {{
 *   recordVersion: string,
 *   createdAt: string,
 *   tender: Tender,
 *   bidFile: { fileName: string, sha256: string },
 *   scheduleLines: ScheduleLine[],
 *   settings: { chosen: SettingsValues, policyDefaults: SettingsValues, changes: SettingChange[] },
 *   excludedSuppliers: ExcludedSupplier[],
 *   excludedMatches: ExcludedMatch[],
 *   declinedSuppliers: DeclinedSupplier[],
 *   receipts: Receipt[]
 * }} CheckRecord
 *
 * @typedef {{ fullHash: string, shortCode: string }} Fingerprint
 *
 * @typedef {'quantity' | 'unitPriceInclVatCents' | 'description'} ComparedLineField
 * @typedef {{ field: ComparedLineField, bidFileValue: number | string, checkRecordValue: number | string }} LineFieldChange
 * @typedef {(
 *   { line: number, kind: 'changed', fieldChanges: LineFieldChange[] } |
 *   { line: number, kind: 'only_in_check_record', checkRecordLine: ScheduleLine } |
 *   { line: number, kind: 'only_in_bid_file', bidFileLine: ScheduleLine }
 * )} LineDifference
 *
 * @typedef {{
 *   bidFileMatchesRecordedSha256: boolean,
 *   recordedBidFileSha256: string,
 *   providedBidFileSha256: string,
 *   lineDifferences: LineDifference[]
 * }} BidFileDiff
 *
 * @typedef {(bidFileBytes: Uint8Array) => { lines: ScheduleLine[] } | Promise<{ lines: ScheduleLine[] }>} ParseBidFile
 *
 * What the check record says about itself (when, setting changes, exclusions, declines).
 * @typedef {{
 *   createdAt: string,
 *   recordedChanges: SettingChange[],
 *   recordedExclusions: {
 *     excludedSuppliers: ExcludedSupplier[], excludedMatches: ExcludedMatch[], declinedSuppliers: DeclinedSupplier[]
 *   }
 * }} RecordedData
 *
 * Under 'matches' the record is the one the fingerprint was made from, so `recordedData`
 * can be shown as fact. Under 'does_not_match' the record was altered or belongs to
 * another check: its contents are returned only as `untrustedRecordedData`, which the page
 * must label as unverified claims.
 * @typedef {{
 *   matchedOn: 'short_code' | 'full_hash',
 *   shortCodeLimitationMessage: string | null,
 *   recomputedFingerprint: Fingerprint,
 *   bidFileDiff: BidFileDiff | null
 * }} VerifyOutcomeBase
 * @typedef {(
 *   (VerifyOutcomeBase & { status: 'matches', recordedData: RecordedData }) |
 *   (VerifyOutcomeBase & { status: 'does_not_match', untrustedRecordedData: RecordedData }) |
 *   { status: 'invalid_input', invalidInputMessage: string }
 * )} VerifyResult
 */

// ---------------------------------------------------------------------------
// Canonical JSON
// ---------------------------------------------------------------------------

/**
 * Deterministic JSON text for hashing:
 * - object keys sorted by UTF-16 code unit (JavaScript's default string sort, so the
 *   order is the same in every engine and does not depend on locale);
 * - strings and keys NFC-normalised, so visually identical text hashes the same;
 * - numbers must be safe integers (money is cents, settings are basis points), so no
 *   float formatting differences can exist; floats, NaN and Infinity throw;
 * - undefined, functions, symbols, bigints and non-plain objects throw;
 * - arrays keep their order; no whitespace.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  return serialiseCanonical(value, "$");
}

/**
 * @param {unknown} value
 * @param {string} path  JSON path used in error messages.
 * @returns {string}
 */
function serialiseCanonical(value, path) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value.normalize("NFC"));
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(
        `canonicalJson: ${path} is ${value}; only safe integers are allowed (use integer cents or basis points).`,
      );
    }
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (Array.isArray(value)) {
    const serialisedItems = [];
    for (let index = 0; index < value.length; index += 1) {
      serialisedItems.push(serialiseCanonical(value[index], `${path}[${index}]`));
    }
    return `[${serialisedItems.join(",")}]`;
  }
  if (typeof value === "object" && isPlainObject(value)) {
    return serialiseCanonicalObject(/** @type {Record<string, unknown>} */ (value), path);
  }
  throw new TypeError(`canonicalJson: ${path} has unsupported type ${describeType(value)}.`);
}

/**
 * @param {Record<string, unknown>} objectValue
 * @param {string} path
 * @returns {string}
 */
function serialiseCanonicalObject(objectValue, path) {
  /** @type {Map<string, unknown>} */
  const valuesByNormalisedKey = new Map();
  for (const [key, propertyValue] of Object.entries(objectValue)) {
    const normalisedKey = key.normalize("NFC");
    if (valuesByNormalisedKey.has(normalisedKey)) {
      throw new TypeError(`canonicalJson: ${path} has two keys that are equal after NFC normalisation ("${normalisedKey}").`);
    }
    valuesByNormalisedKey.set(normalisedKey, propertyValue);
  }
  const sortedKeys = [...valuesByNormalisedKey.keys()].sort();
  const serialisedMembers = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${serialiseCanonical(valuesByNormalisedKey.get(key), `${path}.${key}`)}`,
  );
  return `{${serialisedMembers.join(",")}}`;
}

/** @param {object} value */
function isPlainObject(value) {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** @param {unknown} value */
function describeType(value) {
  if (value === undefined) return "undefined";
  if (typeof value === "object") return value?.constructor?.name ?? "object";
  return typeof value;
}

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/** @returns {SubtleCrypto} */
function requireSubtleCrypto() {
  const subtleCrypto = globalThis.crypto?.subtle;
  if (!subtleCrypto) throw new Error(WEB_CRYPTO_UNAVAILABLE_MESSAGE);
  return subtleCrypto;
}

/**
 * Lowercase hex SHA-256. Strings are hashed as UTF-8 exactly as given (no normalisation).
 * @param {Uint8Array | ArrayBuffer | string} bytesOrText
 * @returns {Promise<string>}
 */
export async function sha256Hex(bytesOrText) {
  const subtleCrypto = requireSubtleCrypto();
  // Copying into a fresh Uint8Array gives the ArrayBuffer-backed view that digest() is typed to accept.
  const bytes = typeof bytesOrText === "string" ? new TextEncoder().encode(bytesOrText) : new Uint8Array(bytesOrText);
  const digest = await subtleCrypto.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Display code matching the design: `TL-` + the first 12 hex digits, uppercase, in
 * groups of 4 (e.g. `TL-7F3A-92C1-B04E`). The full hash stays lowercase hex.
 * @param {string} fullHash
 * @returns {string}
 */
function formatShortCode(fullHash) {
  const leadingHexDigits = fullHash.slice(0, SHORT_CODE_HEX_DIGIT_COUNT).toUpperCase();
  const groups = [];
  for (let start = 0; start < leadingHexDigits.length; start += SHORT_CODE_GROUP_SIZE) {
    groups.push(leadingHexDigits.slice(start, start + SHORT_CODE_GROUP_SIZE));
  }
  return SHORT_CODE_PREFIX + groups.join("-");
}

/**
 * @param {CheckRecord} checkRecord
 * @returns {Promise<Fingerprint>}
 */
export async function computeFingerprint(checkRecord) {
  const fullHash = await sha256Hex(canonicalJson(checkRecord));
  return { fullHash, shortCode: formatShortCode(fullHash) };
}

// ---------------------------------------------------------------------------
// Check record
// ---------------------------------------------------------------------------

/**
 * Builds the check record that the fingerprint covers. `createdAt` is injected (an ISO
 * UTC string) so the same inputs always give the same record and hash.
 * Lists that arrive in network or click order are sorted so the order never changes the
 * hash: receipts, excluded and declined suppliers by `supplierId`, excluded matches by
 * (`line`, `supplierId`).
 * `settings` may be the state's settings as they are: their `changes` reasons are ignored
 * here because `settingsChanges` (diffSettingsFromPolicy output) records them.
 * Only receipts of suppliers whose status is `used` or `no_delivery` are evidence, so only
 * those are recorded (an unreadable or stray reply is dropped); a used or no-delivery
 * supplier without a receipt is an error. Declined suppliers come from the same statuses.
 * @param {{
 *   tender: Tender,
 *   schedule: Schedule,
 *   settings: Record<string, number | import("./policy.js").SettingChangeReason[]>,
 *   policy: SettingsValues,
 *   settingsChanges: SettingChange[],
 *   excludedSuppliers: ExcludedSupplier[],
 *   excludedMatches: ExcludedMatch[],
 *   supplierStatuses: SupplierStatus[],
 *   receipts: Receipt[],
 *   createdAt: string
 * }} checkInputs
 * @returns {CheckRecord}
 */
export function buildCheckRecord({
  tender,
  schedule,
  settings,
  policy,
  settingsChanges,
  excludedSuppliers,
  excludedMatches,
  supplierStatuses,
  receipts,
  createdAt,
}) {
  requireIsoUtcTimestamp(createdAt);
  if (!LOWERCASE_SHA256_HEX_PATTERN.test(schedule?.fileSha256 ?? "")) {
    throw new Error("buildCheckRecord: schedule.fileSha256 must be a 64-digit lowercase hex SHA-256.");
  }
  requireNonEmptyString(schedule.fileName, "schedule.fileName");
  for (const line of schedule.lines) requireScheduleLine(line, "schedule.lines");
  requireReasonOnEach(settingsChanges, "settingsChanges");
  requireReasonOnEach(excludedSuppliers, "excludedSuppliers");
  requireReasonOnEach(excludedMatches, "excludedMatches");
  const chosenSettings = /** @type {SettingsValues} */ (
    Object.fromEntries(Object.entries(settings).filter(([settingName]) => settingName !== "changes"))
  );
  requireEveryChangedSettingHasAChange(chosenSettings, policy, settingsChanges);

  const record = {
    recordVersion: CHECK_RECORD_VERSION,
    createdAt,
    tender,
    bidFile: { fileName: schedule.fileName, sha256: schedule.fileSha256 },
    scheduleLines: schedule.lines,
    settings: { chosen: chosenSettings, policyDefaults: policy, changes: settingsChanges },
    excludedSuppliers: [...excludedSuppliers].sort(compareBySupplierId),
    excludedMatches: [...excludedMatches].sort(
      (left, right) => left.line - right.line || compareBySupplierId(left, right),
    ),
    declinedSuppliers: supplierStatuses
      .filter((supplierStatus) => supplierStatus.status === "declined")
      .map((supplierStatus) => ({ supplierId: supplierStatus.supplierId }))
      .sort(compareBySupplierId),
    receipts: sortReceiptsBySupplierId(selectEvidenceReceipts(receipts, supplierStatuses)),
  };
  // Fail now (not at report time) if anything can't be canonicalised, e.g. a float price.
  canonicalJson(record);
  return record;
}

/** @param {string} createdAt */
function requireIsoUtcTimestamp(createdAt) {
  if (
    typeof createdAt !== "string" ||
    !ISO_UTC_TIMESTAMP_PATTERN.test(createdAt) ||
    Number.isNaN(Date.parse(createdAt))
  ) {
    throw new Error(`buildCheckRecord: createdAt must be an ISO UTC timestamp like 2026-12-07T10:42:00.000Z (got ${String(createdAt)}).`);
  }
}

/**
 * @param {unknown} value
 * @param {string} fieldName
 */
function requireNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`buildCheckRecord: ${fieldName} must be a non-empty string.`);
  }
}

/**
 * @param {Array<{ reason: string }>} entries
 * @param {string} listName
 */
function requireReasonOnEach(entries, listName) {
  if (!Array.isArray(entries)) throw new Error(`buildCheckRecord: ${listName} must be an array.`);
  entries.forEach((entry, index) => requireNonEmptyString(entry?.reason, `${listName}[${index}].reason`));
}

/**
 * @param {SettingsValues} settings
 * @param {SettingsValues} policy
 * @param {SettingChange[]} settingsChanges
 */
function requireEveryChangedSettingHasAChange(settings, policy, settingsChanges) {
  const settingKeys = new Set([...Object.keys(settings), ...Object.keys(policy)]);
  /** @type {Set<string>} */
  const changedSettingKeys = new Set(settingsChanges.map((change) => change.setting));
  for (const settingKey of settingKeys) {
    if (settings[settingKey] !== policy[settingKey] && !changedSettingKeys.has(settingKey)) {
      throw new Error(
        `buildCheckRecord: setting "${settingKey}" differs from policy (${policy[settingKey]} vs ${settings[settingKey]}) but has no entry with a reason in settingsChanges.`,
      );
    }
  }
}

/**
 * @param {{ supplierId: string }} left
 * @param {{ supplierId: string }} right
 */
function compareBySupplierId(left, right) {
  return left.supplierId < right.supplierId ? -1 : left.supplierId > right.supplierId ? 1 : 0;
}

const EVIDENCE_SUPPLIER_STATUSES = ["used", "no_delivery"];

/**
 * @param {Receipt[]} receipts
 * @param {SupplierStatus[]} supplierStatuses
 * @returns {Receipt[]}
 */
function selectEvidenceReceipts(receipts, supplierStatuses) {
  if (!Array.isArray(receipts)) throw new Error("buildCheckRecord: receipts must be an array.");
  if (!Array.isArray(supplierStatuses)) throw new Error("buildCheckRecord: supplierStatuses must be an array.");
  const evidenceSupplierIds = new Set(
    supplierStatuses
      .filter((supplierStatus) => EVIDENCE_SUPPLIER_STATUSES.includes(supplierStatus.status))
      .map((supplierStatus) => supplierStatus.supplierId),
  );
  const evidenceReceipts = receipts.filter((receipt) => evidenceSupplierIds.has(receipt?.supplierId));
  const receiptSupplierIds = new Set(evidenceReceipts.map((receipt) => receipt.supplierId));
  for (const supplierId of evidenceSupplierIds) {
    if (!receiptSupplierIds.has(supplierId)) {
      throw new Error(`buildCheckRecord: supplier "${supplierId}" was used but its receipt is missing.`);
    }
  }
  return evidenceReceipts;
}

/** @param {Receipt[]} receipts */
function sortReceiptsBySupplierId(receipts) {
  const sortedReceipts = [...receipts].sort(compareBySupplierId);
  for (let index = 1; index < sortedReceipts.length; index += 1) {
    if (sortedReceipts[index].supplierId === sortedReceipts[index - 1].supplierId) {
      throw new Error(`buildCheckRecord: two receipts from supplier "${sortedReceipts[index].supplierId}".`);
    }
  }
  return sortedReceipts;
}

/**
 * Fails fast if a parser returns lines in another shape than ScheduleLine.
 * @param {ScheduleLine} line
 * @param {string} sourceName
 */
function requireScheduleLine(line, sourceName) {
  const hasExpectedShape =
    Number.isSafeInteger(line?.line) &&
    Number.isSafeInteger(line?.quantity) &&
    Number.isSafeInteger(line?.unitPriceInclVatCents) &&
    typeof line?.description === "string";
  if (!hasExpectedShape) {
    throw new Error(
      `${sourceName}: each line needs integer line, quantity and unitPriceInclVatCents and a string description (got ${JSON.stringify(line)}).`,
    );
  }
}

// ---------------------------------------------------------------------------
// Bid file diff
// ---------------------------------------------------------------------------

/** @type {ComparedLineField[]} */
const COMPARED_LINE_FIELDS = ["quantity", "unitPriceInclVatCents", "description"];

/**
 * Compares a check record with the original bid CSV: SHA-256, then per line (by line
 * number) added/removed lines and changed quantity, price or description. "bidFileValue"
 * is the original file's value; "checkRecordValue" is what the record claims.
 * The CSV parser is injected so this module stays independent of it.
 * @param {CheckRecord} checkRecord
 * @param {Uint8Array} bidFileBytes
 * @param {ParseBidFile} parseBidFile
 * @returns {Promise<BidFileDiff>}
 */
export async function diffWithBidFile(checkRecord, bidFileBytes, parseBidFile) {
  const providedBidFileSha256 = await sha256Hex(bidFileBytes);
  const { lines: bidFileLines } = await parseBidFile(bidFileBytes);
  const bidFileLinesByNumber = indexLinesByNumber(bidFileLines, "bid file");
  const checkRecordLinesByNumber = indexLinesByNumber(checkRecord.scheduleLines, "check record");
  const allLineNumbers = [...new Set([...bidFileLinesByNumber.keys(), ...checkRecordLinesByNumber.keys()])].sort(
    (left, right) => left - right,
  );

  /** @type {LineDifference[]} */
  const lineDifferences = [];
  for (const lineNumber of allLineNumbers) {
    const bidFileLine = bidFileLinesByNumber.get(lineNumber);
    const checkRecordLine = checkRecordLinesByNumber.get(lineNumber);
    if (!bidFileLine && checkRecordLine) {
      lineDifferences.push({ line: lineNumber, kind: "only_in_check_record", checkRecordLine });
    } else if (bidFileLine && !checkRecordLine) {
      lineDifferences.push({ line: lineNumber, kind: "only_in_bid_file", bidFileLine });
    } else if (bidFileLine && checkRecordLine) {
      const fieldChanges = compareLineFields(bidFileLine, checkRecordLine);
      if (fieldChanges.length > 0) lineDifferences.push({ line: lineNumber, kind: "changed", fieldChanges });
    }
  }

  return {
    bidFileMatchesRecordedSha256: providedBidFileSha256 === checkRecord.bidFile.sha256,
    recordedBidFileSha256: checkRecord.bidFile.sha256,
    providedBidFileSha256,
    lineDifferences,
  };
}

/**
 * @param {ScheduleLine[]} lines
 * @param {string} sourceName
 * @returns {Map<number, ScheduleLine>}
 */
function indexLinesByNumber(lines, sourceName) {
  if (!Array.isArray(lines)) throw new Error(`diffWithBidFile: ${sourceName} has no lines array.`);
  /** @type {Map<number, ScheduleLine>} */
  const linesByNumber = new Map();
  for (const line of lines) {
    requireScheduleLine(line, `diffWithBidFile: ${sourceName}`);
    if (linesByNumber.has(line.line)) throw new Error(`diffWithBidFile: ${sourceName} has line ${line.line} twice.`);
    linesByNumber.set(line.line, line);
  }
  return linesByNumber;
}

/**
 * @param {ScheduleLine} bidFileLine
 * @param {ScheduleLine} checkRecordLine
 * @returns {LineFieldChange[]}
 */
function compareLineFields(bidFileLine, checkRecordLine) {
  // Descriptions compare after NFC, as in the hash, so "é" typed two ways is not a change.
  /** @param {number | string} value */
  const comparableValue = (value) => (typeof value === "string" ? value.normalize("NFC") : value);
  return COMPARED_LINE_FIELDS.filter(
    (field) => comparableValue(bidFileLine[field]) !== comparableValue(checkRecordLine[field]),
  ).map((field) => ({
    field,
    bidFileValue: bidFileLine[field],
    checkRecordValue: checkRecordLine[field],
  }));
}

// ---------------------------------------------------------------------------
// Verify
// ---------------------------------------------------------------------------

/**
 * Checks a fingerprint against an exported check record. The record's hash is
 * recomputed from its canonical form, so re-indented JSON still verifies.
 * Bad user input (fingerprint format, JSON, record version, unreadable bid file) returns
 * `invalid_input` with a message; a missing Web Crypto API throws.
 * When bid file bytes are given (with a parser), `bidFileDiff` is filled in whatever the
 * status, so the page can list differences under "Does not match".
 * @param {{
 *   fingerprintInput: string,
 *   recordJsonText: string,
 *   bidFileBytes?: Uint8Array,
 *   parseBidFile?: ParseBidFile
 * }} verifyInputs
 * @returns {Promise<VerifyResult>}
 */
export async function verify({ fingerprintInput, recordJsonText, bidFileBytes, parseBidFile }) {
  requireSubtleCrypto();
  const normalisedFingerprint = normaliseFingerprintInput(fingerprintInput);
  if (!normalisedFingerprint) {
    return invalidInput(
      "Enter the fingerprint as printed on the report: a short code like TL-7F3A-92C1-B04E, or the full 64-character hash from the annex.",
    );
  }

  const parsedRecord = parseCheckRecordText(recordJsonText);
  if ("invalidInputMessage" in parsedRecord) return invalidInput(parsedRecord.invalidInputMessage);
  const checkRecord = parsedRecord.checkRecord;

  let recomputedFingerprint;
  try {
    recomputedFingerprint = await computeFingerprint(checkRecord);
  } catch (error) {
    if (error instanceof TypeError) return invalidInput(`This check record has been altered or damaged: ${error.message}`);
    throw error;
  }

  /** @type {BidFileDiff | null} */
  let bidFileDiff = null;
  if (bidFileBytes) {
    if (!parseBidFile) throw new Error("verify: parseBidFile is required when bidFileBytes is given.");
    try {
      bidFileDiff = await diffWithBidFile(checkRecord, bidFileBytes, parseBidFile);
    } catch (error) {
      if (error instanceof Error && error.message === WEB_CRYPTO_UNAVAILABLE_MESSAGE) throw error;
      return invalidInput(`The bid file could not be compared: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const matchedOn = normalisedFingerprint.length === SHORT_CODE_HEX_DIGIT_COUNT ? "short_code" : "full_hash";
  /** @type {VerifyOutcomeBase} */
  const outcomeBase = {
    matchedOn,
    shortCodeLimitationMessage: matchedOn === "short_code" ? SHORT_CODE_LIMITATION_MESSAGE : null,
    recomputedFingerprint,
    bidFileDiff,
  };
  /** @type {RecordedData} */
  const recordedData = {
    createdAt: checkRecord.createdAt,
    recordedChanges: checkRecord.settings?.changes ?? [],
    recordedExclusions: {
      excludedSuppliers: checkRecord.excludedSuppliers ?? [],
      excludedMatches: checkRecord.excludedMatches ?? [],
      declinedSuppliers: checkRecord.declinedSuppliers ?? [],
    },
  };
  if (recomputedFingerprint.fullHash.startsWith(normalisedFingerprint)) {
    return { ...outcomeBase, status: "matches", recordedData };
  }
  return { ...outcomeBase, status: "does_not_match", untrustedRecordedData: recordedData };
}

/** @param {string} invalidInputMessage @returns {VerifyResult} */
function invalidInput(invalidInputMessage) {
  return { status: "invalid_input", invalidInputMessage };
}

/**
 * Accepts `TL-7F3A-92C1-B04E`, `tl 7f3a92c1b04e`, `7F3A92C1B04E` or the 64-digit hash,
 * ignoring case, spaces and dashes. Returns lowercase hex, or null if not a valid form.
 * @param {unknown} fingerprintInput
 * @returns {string | null}
 */
function normaliseFingerprintInput(fingerprintInput) {
  if (typeof fingerprintInput !== "string") return null;
  let compact = fingerprintInput.replace(/[\s-]/g, "").toLowerCase();
  if (compact.startsWith("tl")) compact = compact.slice(2);
  const isValidLength = compact.length === SHORT_CODE_HEX_DIGIT_COUNT || compact.length === FULL_HASH_HEX_DIGIT_COUNT;
  return isValidLength && /^[0-9a-f]+$/.test(compact) ? compact : null;
}

/**
 * @param {unknown} recordJsonText
 * @returns {{ checkRecord: CheckRecord } | { invalidInputMessage: string }}
 */
function parseCheckRecordText(recordJsonText) {
  if (typeof recordJsonText !== "string" || recordJsonText.trim() === "") {
    return { invalidInputMessage: "Choose the check record (.json) that was exported with the report." };
  }
  let parsedValue;
  try {
    parsedValue = JSON.parse(recordJsonText);
  } catch (error) {
    return {
      invalidInputMessage: `The check record isn't valid JSON (${error instanceof Error ? error.message : String(error)}). Use the .json file exported with the report.`,
    };
  }
  if (typeof parsedValue !== "object" || parsedValue === null || Array.isArray(parsedValue)) {
    return { invalidInputMessage: "The check record must be a JSON object exported by TenderLens." };
  }
  if (parsedValue.recordVersion !== CHECK_RECORD_VERSION) {
    return {
      invalidInputMessage: `This file isn't a TenderLens check record (expected recordVersion "${CHECK_RECORD_VERSION}", got ${JSON.stringify(parsedValue.recordVersion ?? null)}).`,
    };
  }
  return { checkRecord: /** @type {CheckRecord} */ (parsedValue) };
}
