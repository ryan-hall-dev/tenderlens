// @ts-check
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  CHECK_RECORD_VERSION,
  SHORT_CODE_LIMITATION_MESSAGE,
  WEB_CRYPTO_UNAVAILABLE_MESSAGE,
  buildCheckRecord,
  canonicalJson,
  computeFingerprint,
  diffWithBidFile,
  sha256Hex,
  verify,
} from "../../sites/tenderlens/js/fingerprint.js";

const GOLDEN_CREATED_AT = "2026-12-07T10:42:00.000Z";

const POLICY_DEFAULTS = {
  paymentDelayAllowanceBp: 1000,
  handlingAllowanceBp: 500,
  smallOrderAllowanceBp: 1000,
  smallOrderBelowQuantity: 20,
  significantlyAboveThresholdBp: 2500,
};

/** Small fixed inputs; the golden hash below is computed from exactly these. */
function makeGoldenInputs() {
  return {
    tender: {
      tenderNumber: "UMZ/SCM/2026/041",
      municipality: "Umzimvelo Local Municipality",
      tenderDescription: "Cleaning, hygiene & protective supplies for clinics and depots",
      deliveryTown: "Umzimvelo",
      bidderName: "Goldline Projects",
    },
    schedule: {
      fileName: "bid_B_goldline.csv",
      fileSha256: "a".repeat(64),
      lines: [
        { line: 1, description: "Bucket, plastic, 10 L, with handle", quantity: 120, unit: "each", unitPriceInclVatCents: 41200 },
        { line: 3, description: "Gloves, nitrile, medium, box of 100", quantity: 200, unit: "box", unitPriceInclVatCents: 16800 },
      ],
    },
    settings: { ...POLICY_DEFAULTS, paymentDelayAllowanceBp: 6000 },
    policy: { ...POLICY_DEFAULTS },
    /** @type {import("../../sites/tenderlens/js/fingerprint.js").SettingChange[]} */
    settingsChanges: [
      { setting: "paymentDelayAllowanceBp", policyValue: 1000, settingValue: 6000, reason: "Delivery site is remote" },
    ],
    excludedSuppliers: [{ supplierId: "bulkline", supplierName: "Bulkline Wholesale", reason: "Not used by municipality" }],
    excludedMatches: [{ line: 1, supplierId: "cartwheel", sku: "CW-10010", reason: "No handle" }],
    /** @type {import("../../sites/tenderlens/js/fingerprint.js").SupplierStatus[]} */
    supplierStatuses: [
      { supplierId: "bulkline", origin: "http://localhost:8081", status: "excluded", statusReason: "Not used by municipality" },
      { supplierId: "umzimvelo-hardware", origin: "http://localhost:8082", status: "used", statusReason: null },
      { supplierId: "cartwheel", origin: "http://localhost:8083", status: "declined", statusReason: null },
      { supplierId: "halo-hygiene", origin: "http://localhost:8084", status: "used", statusReason: null },
    ],
    receipts: [
      {
        format: "TENDERLENS-QUOTE/1",
        supplierId: "umzimvelo-hardware",
        town: "Umzimvelo",
        request_text: "TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|120|Bucket, plastic, 10 L, with handle",
        items: [
          {
            line: 1, match: "exact", sku: "UH-0110", productName: "Bucket 10 L", spec: "With handle",
            unitPriceExclVatCents: 3912, deliveryCents: 0, deliveryPerUnitCents: 0, deliveredInclVatCents: 4499,
          },
        ],
      },
      {
        format: "TENDERLENS-QUOTE/1",
        supplierId: "halo-hygiene",
        town: "Umzimvelo",
        request_text: "TENDERLENS-QUOTE/1\ntown: Umzimvelo\n1|120|Bucket, plastic, 10 L, with handle",
        items: [
          {
            line: 1, match: "exact", sku: "HH-1010", productName: "Café bucket 10 L", spec: "Handle",
            unitPriceExclVatCents: 3900, deliveryCents: 65000, deliveryPerUnitCents: 542, deliveredInclVatCents: 5108,
          },
        ],
      },
    ],
    createdAt: GOLDEN_CREATED_AT,
  };
}

// Computed once from makeGoldenInputs() and frozen: any change to canonicalisation or
// record layout changes these and must be a deliberate, versioned decision.
const GOLDEN_CANONICAL_TEXT =
  "{\"bidFile\":{\"fileName\":\"bid_B_goldline.csv\",\"sha256\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"},\"createdAt\":\"2026-12-07T10:42:00.000Z\",\"declinedSuppliers\":[{\"supplierId\":\"cartwheel\"}],\"excludedMatches\":[{\"line\":1,\"reason\":\"No handle\",\"sku\":\"CW-10010\",\"supplierId\":\"cartwheel\"}],\"excludedSuppliers\":[{\"reason\":\"Not used by municipality\",\"supplierId\":\"bulkline\",\"supplierName\":\"Bulkline Wholesale\"}],\"receipts\":[{\"format\":\"TENDERLENS-QUOTE/1\",\"items\":[{\"deliveredInclVatCents\":5108,\"deliveryCents\":65000,\"deliveryPerUnitCents\":542,\"line\":1,\"match\":\"exact\",\"productName\":\"Café bucket 10 L\",\"sku\":\"HH-1010\",\"spec\":\"Handle\",\"unitPriceExclVatCents\":3900}],\"request_text\":\"TENDERLENS-QUOTE/1\\ntown: Umzimvelo\\n1|120|Bucket, plastic, 10 L, with handle\",\"supplierId\":\"halo-hygiene\",\"town\":\"Umzimvelo\"},{\"format\":\"TENDERLENS-QUOTE/1\",\"items\":[{\"deliveredInclVatCents\":4499,\"deliveryCents\":0,\"deliveryPerUnitCents\":0,\"line\":1,\"match\":\"exact\",\"productName\":\"Bucket 10 L\",\"sku\":\"UH-0110\",\"spec\":\"With handle\",\"unitPriceExclVatCents\":3912}],\"request_text\":\"TENDERLENS-QUOTE/1\\ntown: Umzimvelo\\n1|120|Bucket, plastic, 10 L, with handle\",\"supplierId\":\"umzimvelo-hardware\",\"town\":\"Umzimvelo\"}],\"recordVersion\":\"TENDERLENS-RECORD/1\",\"scheduleLines\":[{\"description\":\"Bucket, plastic, 10 L, with handle\",\"line\":1,\"quantity\":120,\"unit\":\"each\",\"unitPriceInclVatCents\":41200},{\"description\":\"Gloves, nitrile, medium, box of 100\",\"line\":3,\"quantity\":200,\"unit\":\"box\",\"unitPriceInclVatCents\":16800}],\"settings\":{\"changes\":[{\"policyValue\":1000,\"reason\":\"Delivery site is remote\",\"setting\":\"paymentDelayAllowanceBp\",\"settingValue\":6000}],\"chosen\":{\"handlingAllowanceBp\":500,\"paymentDelayAllowanceBp\":6000,\"significantlyAboveThresholdBp\":2500,\"smallOrderAllowanceBp\":1000,\"smallOrderBelowQuantity\":20},\"policyDefaults\":{\"handlingAllowanceBp\":500,\"paymentDelayAllowanceBp\":1000,\"significantlyAboveThresholdBp\":2500,\"smallOrderAllowanceBp\":1000,\"smallOrderBelowQuantity\":20}},\"tender\":{\"bidderName\":\"Goldline Projects\",\"deliveryTown\":\"Umzimvelo\",\"municipality\":\"Umzimvelo Local Municipality\",\"tenderDescription\":\"Cleaning, hygiene & protective supplies for clinics and depots\",\"tenderNumber\":\"UMZ/SCM/2026/041\"}}";
const GOLDEN_FULL_HASH = "810ffb1f39df91cce0f4edb184f943cf52b365c97b046746d0873d1eb87aa906";
const GOLDEN_SHORT_CODE = "TL-810F-FB1F-39DF";

/** @param {any[]} lines @returns {(bytes: Uint8Array) => { lines: any[] }} */
function stubParserReturning(lines) {
  return (_bytes) => ({ lines });
}

describe("canonicalJson", () => {
  test("sorts keys by UTF-16 code unit, keeps array order, no whitespace", () => {
    assert.equal(canonicalJson({ b: 1, a: [3, 1, 2], Z: null, é: true }), '{"Z":null,"a":[3,1,2],"b":1,"é":true}');
  });

  test("is independent of key insertion order at every depth", () => {
    const first = { outer: { y: 2, x: 1 }, list: [{ q: 1, p: 2 }], name: "x" };
    const second = { name: "x", list: [{ p: 2, q: 1 }], outer: { x: 1, y: 2 } };
    assert.equal(canonicalJson(first), canonicalJson(second));
  });

  test("normalises strings and keys to NFC", () => {
    const composed = "Café";
    const decomposed = "Café";
    assert.notEqual(composed, decomposed);
    assert.equal(canonicalJson({ [decomposed]: decomposed }), canonicalJson({ [composed]: composed }));
  });

  test("rejects keys that collide after NFC", () => {
    assert.throws(() => canonicalJson({ "Café": 1, "Café": 2 }), /NFC/);
  });

  test("rejects floats, NaN, Infinity and unsafe integers with the path", () => {
    assert.throws(() => canonicalJson({ price: 412.5 }), /\$\.price is 412\.5; only safe integers/);
    assert.throws(() => canonicalJson([Number.NaN]), /\$\[0\] is NaN/);
    assert.throws(() => canonicalJson(Infinity), /only safe integers/);
    assert.throws(() => canonicalJson(2 ** 53), /only safe integers/);
  });

  test("rejects undefined, bigint, functions and non-plain objects", () => {
    assert.throws(() => canonicalJson({ a: undefined }), /\$\.a has unsupported type undefined/);
    assert.throws(() => canonicalJson([1, , 3]), /\$\[1\] has unsupported type undefined/); // eslint-disable-line no-sparse-arrays
    assert.throws(() => canonicalJson(10n), /bigint/);
    assert.throws(() => canonicalJson(() => 1), /function/);
    assert.throws(() => canonicalJson(new Date(0)), /Date/);
  });

  test("writes -0 as 0 and escapes strings like JSON", () => {
    assert.equal(canonicalJson([-0, 'a"b\n']), '[0,"a\\"b\\n"]');
  });
});

describe("sha256Hex", () => {
  test("matches the standard test vector for strings and bytes", async () => {
    const abcHash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert.equal(await sha256Hex("abc"), abcHash);
    assert.equal(await sha256Hex(new Uint8Array([0x61, 0x62, 0x63])), abcHash);
  });
});

describe("buildCheckRecord and computeFingerprint", () => {
  test("golden vector: fixed inputs give a fixed canonical string and hash", async () => {
    const record = buildCheckRecord(makeGoldenInputs());
    const canonicalText = canonicalJson(record);
    assert.equal(canonicalText, GOLDEN_CANONICAL_TEXT);
    const fingerprint = await computeFingerprint(record);
    assert.equal(fingerprint.fullHash, GOLDEN_FULL_HASH);
    assert.equal(fingerprint.shortCode, GOLDEN_SHORT_CODE);
    assert.match(fingerprint.shortCode, /^TL-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  });

  test("record has the version, sorted receipts and settings vs policy", () => {
    const record = buildCheckRecord(makeGoldenInputs());
    assert.equal(record.recordVersion, CHECK_RECORD_VERSION);
    assert.deepEqual(record.receipts.map((receipt) => receipt.supplierId), ["halo-hygiene", "umzimvelo-hardware"]);
    assert.equal(record.settings.chosen.paymentDelayAllowanceBp, 6000);
    assert.equal(record.settings.policyDefaults.paymentDelayAllowanceBp, 1000);
    assert.equal(record.bidFile.fileName, "bid_B_goldline.csv");
  });

  test("settings may carry the state's `changes` reasons: ignored, golden hash unchanged", async () => {
    const inputs = makeGoldenInputs();
    const stateShapedSettings = {
      ...inputs.settings,
      changes: [{ setting: /** @type {const} */ ("paymentDelayAllowanceBp"), reason: "Delivery site is remote" }],
    };
    const record = buildCheckRecord({ ...inputs, settings: stateShapedSettings });
    assert.equal(Object.hasOwn(record.settings.chosen, "changes"), false);
    assert.equal(canonicalJson(record), GOLDEN_CANONICAL_TEXT);
    assert.equal((await computeFingerprint(record)).fullHash, GOLDEN_FULL_HASH);
  });

  test("exclusion and decline order does not change the fingerprint", async () => {
    const inputs = makeGoldenInputs();
    inputs.excludedSuppliers.push({ supplierId: "aardvark-supplies", supplierName: "Aardvark Supplies", reason: "Out of area" });
    inputs.excludedMatches.push({ line: 1, supplierId: "bulkline", sku: "BL-1010", reason: "Different size" });
    inputs.excludedMatches.push({ line: 3, supplierId: "aardvark-supplies", sku: "AA-3", reason: "Wrong box size" });
    inputs.supplierStatuses.push({ supplierId: "aardvark-supplies", origin: "http://localhost:8085", status: "declined", statusReason: null });
    const reorderedInputs = {
      ...inputs,
      excludedSuppliers: [...inputs.excludedSuppliers].reverse(),
      excludedMatches: [...inputs.excludedMatches].reverse(),
      supplierStatuses: [...inputs.supplierStatuses].reverse(),
    };
    const record = buildCheckRecord(inputs);
    assert.deepEqual(record.excludedMatches.map((match) => [match.line, match.supplierId]), [[1, "bulkline"], [1, "cartwheel"], [3, "aardvark-supplies"]]);
    assert.deepEqual(record.excludedSuppliers.map((supplier) => supplier.supplierId), ["aardvark-supplies", "bulkline"]);
    assert.deepEqual(record.declinedSuppliers, [{ supplierId: "aardvark-supplies" }, { supplierId: "cartwheel" }]);
    const fingerprint = await computeFingerprint(record);
    assert.equal((await computeFingerprint(buildCheckRecord(reorderedInputs))).fullHash, fingerprint.fullHash);
  });

  test("records only receipts of used or no-delivery suppliers; a used supplier needs its receipt", () => {
    const inputs = makeGoldenInputs();
    const unreadableStatuses = inputs.supplierStatuses.map((supplierStatus) =>
      supplierStatus.supplierId === "halo-hygiene"
        ? { ...supplierStatus, status: /** @type {const} */ ("could_not_read_reply"), statusReason: "Bad price" }
        : supplierStatus,
    );
    const record = buildCheckRecord({ ...inputs, supplierStatuses: unreadableStatuses });
    assert.deepEqual(record.receipts.map((receipt) => receipt.supplierId), ["umzimvelo-hardware"]);
    const noDeliveryStatuses = inputs.supplierStatuses.map((supplierStatus) =>
      supplierStatus.supplierId === "halo-hygiene" ? { ...supplierStatus, status: /** @type {const} */ ("no_delivery") } : supplierStatus,
    );
    assert.equal(buildCheckRecord({ ...inputs, supplierStatuses: noDeliveryStatuses }).receipts.length, 2);
    assert.throws(
      () => buildCheckRecord({ ...inputs, receipts: inputs.receipts.slice(0, 1) }),
      /supplier "halo-hygiene" was used but its receipt is missing/,
    );
  });

  test("receipt arrival order does not change the fingerprint", async () => {
    const inputs = makeGoldenInputs();
    const reversedInputs = { ...inputs, receipts: [...inputs.receipts].reverse() };
    const fingerprint = await computeFingerprint(buildCheckRecord(inputs));
    const reversedFingerprint = await computeFingerprint(buildCheckRecord(reversedInputs));
    assert.equal(reversedFingerprint.fullHash, fingerprint.fullHash);
  });

  test("tampering one cent changes the fingerprint", async () => {
    const inputs = makeGoldenInputs();
    inputs.schedule.lines[0].unitPriceInclVatCents += 1;
    const fingerprint = await computeFingerprint(buildCheckRecord(inputs));
    assert.notEqual(fingerprint.fullHash, GOLDEN_FULL_HASH);
  });

  test("rejects a float price, bad timestamp, bad SHA, missing reason and unexplained setting change", () => {
    const floatInputs = makeGoldenInputs();
    floatInputs.receipts[0].items[0].unitPriceExclVatCents = 39.12;
    assert.throws(() => buildCheckRecord(floatInputs), /only safe integers/);

    assert.throws(() => buildCheckRecord({ ...makeGoldenInputs(), createdAt: "07 Dec 2026" }), /createdAt must be an ISO UTC/);
    assert.throws(
      () => buildCheckRecord({ ...makeGoldenInputs(), createdAt: "2026-13-45T10:42:00.000Z" }),
      /createdAt must be an ISO UTC/,
    );

    const badShaInputs = makeGoldenInputs();
    badShaInputs.schedule.fileSha256 = "A".repeat(64);
    assert.throws(() => buildCheckRecord(badShaInputs), /fileSha256/);

    const noReasonInputs = makeGoldenInputs();
    noReasonInputs.excludedSuppliers[0].reason = "  ";
    assert.throws(() => buildCheckRecord(noReasonInputs), /excludedSuppliers\[0\]\.reason/);

    assert.throws(
      () => buildCheckRecord({ ...makeGoldenInputs(), settingsChanges: [] }),
      /paymentDelayAllowanceBp" differs from policy/,
    );
  });

  test("rejects duplicate receipts and wrongly shaped schedule lines", () => {
    const inputs = makeGoldenInputs();
    assert.throws(
      () => buildCheckRecord({ ...inputs, receipts: [...inputs.receipts, inputs.receipts[0]] }),
      /two receipts from supplier "umzimvelo-hardware"/,
    );
    const badLineInputs = makeGoldenInputs();
    // @ts-expect-error simulating a parser that uses another field name
    badLineInputs.schedule.lines = [{ line: 1, description: "x", qty: 1, unit: "each", unitPriceInclVatCents: 1 }];
    assert.throws(() => buildCheckRecord(badLineInputs), /integer line, quantity and unitPriceInclVatCents/);
  });
});

describe("verify", () => {
  async function makeGoldenRecordAndFingerprint() {
    const record = buildCheckRecord(makeGoldenInputs());
    return { record, recordJsonText: canonicalJson(record), fingerprint: await computeFingerprint(record) };
  }

  test("full hash matches and returns recorded changes and exclusions", async () => {
    const { recordJsonText, fingerprint } = await makeGoldenRecordAndFingerprint();
    const result = await verify({ fingerprintInput: fingerprint.fullHash, recordJsonText });
    assert.equal(result.status, "matches");
    if (result.status !== "matches") return;
    assert.equal(result.matchedOn, "full_hash");
    assert.equal(result.shortCodeLimitationMessage, null);
    assert.equal(result.recordedData.createdAt, GOLDEN_CREATED_AT);
    assert.equal(result.recordedData.recordedChanges[0].reason, "Delivery site is remote");
    assert.equal(result.recordedData.recordedExclusions.excludedSuppliers[0].supplierName, "Bulkline Wholesale");
    assert.equal(result.recordedData.recordedExclusions.excludedMatches[0].sku, "CW-10010");
    assert.deepEqual(result.recordedData.recordedExclusions.declinedSuppliers, [{ supplierId: "cartwheel" }]);
    assert.equal("untrustedRecordedData" in result, false);
    assert.equal(result.bidFileDiff, null);
  });

  test("short code matches case, space and dash tolerant, with the 48-bit limitation", async () => {
    const { recordJsonText, fingerprint } = await makeGoldenRecordAndFingerprint();
    const sloppyShortCode = `  ${fingerprint.shortCode.toLowerCase().replaceAll("-", " ")} `;
    for (const fingerprintInput of [fingerprint.shortCode, sloppyShortCode, fingerprint.fullHash.slice(0, 12).toUpperCase()]) {
      const result = await verify({ fingerprintInput, recordJsonText });
      assert.equal(result.status, "matches", fingerprintInput);
      if (result.status !== "matches") return;
      assert.equal(result.matchedOn, "short_code");
      assert.equal(result.shortCodeLimitationMessage, SHORT_CODE_LIMITATION_MESSAGE);
    }
    assert.match(SHORT_CODE_LIMITATION_MESSAGE, /48 bits/);
  });

  test("re-indented record JSON still matches (hash is over the canonical form)", async () => {
    const { record, fingerprint } = await makeGoldenRecordAndFingerprint();
    const result = await verify({ fingerprintInput: fingerprint.shortCode, recordJsonText: JSON.stringify(record, null, 2) });
    assert.equal(result.status, "matches");
  });

  test("a record tampered by one cent does not match, by short code or full hash", async () => {
    const { record, fingerprint } = await makeGoldenRecordAndFingerprint();
    const tamperedRecord = structuredClone(record);
    tamperedRecord.scheduleLines[0].unitPriceInclVatCents -= 1;
    const tamperedJsonText = JSON.stringify(tamperedRecord);
    for (const fingerprintInput of [fingerprint.shortCode, fingerprint.fullHash]) {
      const result = await verify({ fingerprintInput, recordJsonText: tamperedJsonText });
      assert.equal(result.status, "does_not_match");
      if (result.status !== "does_not_match") return;
      // The altered record's claims come back only as untrusted data.
      assert.equal("recordedData" in result, false);
      assert.equal(result.untrustedRecordedData.recordedChanges.length, 1);
    }
  });

  test("a different fingerprint does not match", async () => {
    const { recordJsonText } = await makeGoldenRecordAndFingerprint();
    const result = await verify({ fingerprintInput: "TL-0000-0000-0000", recordJsonText });
    assert.equal(result.status, "does_not_match");
  });

  test("invalid fingerprint, JSON, record version and float values return invalid_input", async () => {
    const { record, recordJsonText, fingerprint } = await makeGoldenRecordAndFingerprint();
    const cases = [
      [{ fingerprintInput: "TL-7F3A-92C1", recordJsonText }, /short code like TL-/],
      [{ fingerprintInput: "TL-ZZZZ-92C1-B04E", recordJsonText }, /short code like TL-/],
      [{ fingerprintInput: fingerprint.shortCode, recordJsonText: "{not json" }, /isn't valid JSON/],
      [{ fingerprintInput: fingerprint.shortCode, recordJsonText: "" }, /Choose the check record/],
      [{ fingerprintInput: fingerprint.shortCode, recordJsonText: "[1,2]" }, /must be a JSON object/],
      [
        { fingerprintInput: fingerprint.shortCode, recordJsonText: JSON.stringify({ ...record, recordVersion: "OTHER/9" }) },
        /expected recordVersion "TENDERLENS-RECORD\/1", got "OTHER\/9"/,
      ],
      [
        {
          fingerprintInput: fingerprint.shortCode,
          recordJsonText: recordJsonText.replace('"unitPriceInclVatCents":41200', '"unitPriceInclVatCents":412.5'),
        },
        /altered or damaged.*only safe integers/,
      ],
    ];
    for (const [verifyInputs, expectedMessage] of cases) {
      const result = await verify(/** @type {any} */ (verifyInputs));
      assert.equal(result.status, "invalid_input");
      if (result.status !== "invalid_input") return;
      assert.match(result.invalidInputMessage, /** @type {RegExp} */ (expectedMessage));
    }
  });

  test("with a bid file, lists line differences under does_not_match", async () => {
    const { record, fingerprint } = await makeGoldenRecordAndFingerprint();
    const tamperedRecord = structuredClone(record);
    tamperedRecord.scheduleLines[0].unitPriceInclVatCents = 5200;
    const originalBidFileBytes = new TextEncoder().encode("original bid csv");
    const result = await verify({
      fingerprintInput: fingerprint.fullHash,
      recordJsonText: JSON.stringify(tamperedRecord),
      bidFileBytes: originalBidFileBytes,
      parseBidFile: stubParserReturning(makeGoldenInputs().schedule.lines),
    });
    assert.equal(result.status, "does_not_match");
    if (result.status !== "does_not_match") return;
    assert.deepEqual(result.bidFileDiff?.lineDifferences, [
      { line: 1, kind: "changed", fieldChanges: [{ field: "unitPriceInclVatCents", bidFileValue: 41200, checkRecordValue: 5200 }] },
    ]);
  });

  test("bid file without a parser throws; a parser error returns invalid_input", async () => {
    const { recordJsonText, fingerprint } = await makeGoldenRecordAndFingerprint();
    const bidFileBytes = new Uint8Array([1]);
    await assert.rejects(
      verify({ fingerprintInput: fingerprint.shortCode, recordJsonText, bidFileBytes }),
      /parseBidFile is required/,
    );
    const result = await verify({
      fingerprintInput: fingerprint.shortCode,
      recordJsonText,
      bidFileBytes,
      parseBidFile: () => {
        throw new Error("Line 9: bad number");
      },
    });
    assert.equal(result.status, "invalid_input");
    if (result.status !== "invalid_input") return;
    assert.match(result.invalidInputMessage, /could not be compared: Line 9: bad number/);
  });
});

describe("diffWithBidFile", () => {
  test("same bytes and lines: SHA matches, no differences", async () => {
    const bidFileBytes = new TextEncoder().encode("line,description\r\n1,Bucket\r\n");
    const inputs = makeGoldenInputs();
    inputs.schedule.fileSha256 = await sha256Hex(bidFileBytes);
    const record = buildCheckRecord(inputs);
    const diff = await diffWithBidFile(record, bidFileBytes, stubParserReturning(inputs.schedule.lines));
    assert.equal(diff.bidFileMatchesRecordedSha256, true);
    assert.equal(diff.providedBidFileSha256, inputs.schedule.fileSha256);
    assert.deepEqual(diff.lineDifferences, []);
  });

  test("lists added, removed and changed quantity, price and description lines in line order", async () => {
    const record = buildCheckRecord(makeGoldenInputs());
    const bidFileLines = [
      { line: 3, description: "Gloves, nitrile, large, box of 100", quantity: 250, unit: "box", unitPriceInclVatCents: 16800 },
      { line: 1, description: "Bucket, plastic, 10 L, with handle", quantity: 120, unit: "each", unitPriceInclVatCents: 41200 },
      { line: 2, description: "Mop head", quantity: 80, unit: "each", unitPriceInclVatCents: 9000 },
    ];
    const recordWithExtraLine = structuredClone(record);
    recordWithExtraLine.scheduleLines.push({ line: 4, description: "Masks", quantity: 300, unit: "box", unitPriceInclVatCents: 9600 });
    const diff = await diffWithBidFile(recordWithExtraLine, new Uint8Array([1, 2, 3]), stubParserReturning(bidFileLines));
    assert.equal(diff.bidFileMatchesRecordedSha256, false);
    assert.deepEqual(diff.lineDifferences, [
      { line: 2, kind: "only_in_bid_file", bidFileLine: bidFileLines[2] },
      {
        line: 3,
        kind: "changed",
        fieldChanges: [
          { field: "quantity", bidFileValue: 250, checkRecordValue: 200 },
          { field: "description", bidFileValue: "Gloves, nitrile, large, box of 100", checkRecordValue: "Gloves, nitrile, medium, box of 100" },
        ],
      },
      { line: 4, kind: "only_in_check_record", checkRecordLine: recordWithExtraLine.scheduleLines[2] },
    ]);
  });

  test("descriptions that differ only in Unicode normalisation are not a change", async () => {
    const inputs = makeGoldenInputs();
    inputs.schedule.lines[0].description = "Caf\u00e9 bucket";
    const record = buildCheckRecord(inputs);
    const decomposedLines = structuredClone(inputs.schedule.lines);
    decomposedLines[0].description = "Cafe\u0301 bucket";
    const diff = await diffWithBidFile(record, new Uint8Array([1]), stubParserReturning(decomposedLines));
    assert.deepEqual(diff.lineDifferences, []);
  });

  test("accepts an async parser and rejects duplicate or wrongly shaped parsed lines", async () => {
    const record = buildCheckRecord(makeGoldenInputs());
    const asyncDiff = await diffWithBidFile(record, new Uint8Array([1]), async () => ({ lines: record.scheduleLines }));
    assert.deepEqual(asyncDiff.lineDifferences, []);
    const duplicated = [record.scheduleLines[0], record.scheduleLines[0]];
    await assert.rejects(diffWithBidFile(record, new Uint8Array([1]), stubParserReturning(duplicated)), /bid file has line 1 twice/);
    await assert.rejects(
      diffWithBidFile(record, new Uint8Array([1]), stubParserReturning([{ line: 1, price: 5 }])),
      /integer line, quantity and unitPriceInclVatCents/,
    );
  });
});

describe("without Web Crypto", () => {
  test("hashing and verify throw the explicit error", async (testContext) => {
    const originalCryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    assert.ok(originalCryptoDescriptor);
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
    testContext.after(() => Object.defineProperty(globalThis, "crypto", originalCryptoDescriptor));

    await assert.rejects(sha256Hex("abc"), { message: WEB_CRYPTO_UNAVAILABLE_MESSAGE });
    await assert.rejects(computeFingerprint(buildCheckRecord(makeGoldenInputs())), { message: WEB_CRYPTO_UNAVAILABLE_MESSAGE });
    await assert.rejects(verify({ fingerprintInput: "TL-0000-0000-0000", recordJsonText: "{}" }), {
      message: WEB_CRYPTO_UNAVAILABLE_MESSAGE,
    });
    assert.match(WEB_CRYPTO_UNAVAILABLE_MESSAGE, /needs HTTPS or localhost/);
  });
});
