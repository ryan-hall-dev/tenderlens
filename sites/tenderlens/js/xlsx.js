// @ts-check
/**
 * Reads the first worksheet of an Excel workbook (.xlsx) as rows of text cells, for the
 * pricing schedule parser (csv.js) to validate exactly like a CSV file.
 *
 * Hostile-file limits (an upload is untrusted input):
 * - the file is at most 2 MB and has at most 50 zip entries;
 * - only the parts needed are decompressed: xl/workbook.xml, xl/_rels/workbook.xml.rels, the
 *   shared strings part and the first visible worksheet;
 * - each part's ACTUAL decompressed size is at most 10 MB. A part declaring more is refused
 *   unread. The declared size is never trusted beyond that: compressed data is fed to fflate's
 *   streaming decompressor in small chunks, and reading stops as soon as the real output passes
 *   the declared size (a zip bomb with a lying header costs at most ~11 MB). A part whose real
 *   size differs from its declared size is damaged;
 * - values must sit in rows 1 to 300 and columns A to J;
 * - only cached values are read, never formulas: a formula cell without a saved value is an
 *   error, as Excel would have to recalculate it.
 *
 * Cells come back as text as stored: numbers as their raw string (`412`, `89.5`), except that
 * a number with an exponent or more than 15 significant digits is shown as Excel displays it
 * (`103.49999999999999` → `103.5`, `1E+3` → `1000`), never applied to text cells;
 * shared strings (t="s"), inline strings (t="inlineStr", rich-text runs joined, phonetic runs
 * left out), booleans as `0`/`1`. Columns are placed by their letters, so blank cells keep
 * their position; rows by their number, so row numbers in error messages match Excel's.
 *
 * XML is read with a small linear scanner (indexOf and single passes, no DOMParser, no
 * backtracking regular expressions), so it runs the same in Node tests and in browsers. It
 * decodes the five XML entities and numeric references; DOCTYPE declarations are refused.
 *
 * No error message ever repeats a cell value (they can hold the bidder name).
 *
 * Browser and Node ES module; uses the vendored fflate (js/vendor/README.md).
 */
import { Inflate } from "./vendor/fflate.js";

export const MAXIMUM_WORKBOOK_FILE_BYTES = 2 * 1024 * 1024;
export const MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT = 50;
export const MAXIMUM_DECOMPRESSED_PART_BYTES = 10 * 1024 * 1024;
export const MAXIMUM_WORKSHEET_ROW_COUNT = 300;
export const MAXIMUM_WORKSHEET_COLUMN_COUNT = 10;

/** Deflate expands at most ~1032×, so a 1 KB input chunk adds at most ~1 MB before the size check. */
const DECOMPRESS_INPUT_CHUNK_BYTES = 1024;
const WORKBOOK_PART_NAME = "xl/workbook.xml";
const WORKBOOK_RELATIONSHIPS_PART_NAME = "xl/_rels/workbook.xml.rels";
const WORKBOOK_FOLDER = "xl/";
const SHARED_STRINGS_RELATIONSHIP_TYPE_SUFFIX = "/sharedStrings";
const WORKSHEET_RELATIONSHIP_TYPE_SUFFIX = "/worksheet";

const ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_DIRECTORY_ENTRY_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const ZIP_END_OF_CENTRAL_DIRECTORY_BYTES = 22;
const ZIP_MAXIMUM_COMMENT_BYTES = 0xffff;
const ZIP_CENTRAL_DIRECTORY_ENTRY_FIXED_BYTES = 46;
const ZIP_LOCAL_FILE_HEADER_FIXED_BYTES = 30;
const ZIP_ENCRYPTED_FLAG = 0x0001;
const ZIP_METHOD_STORED = 0;
const ZIP_METHOD_DEFLATED = 8;
/** ZIP64 puts this in a 32-bit field; no 2 MB pricing schedule needs ZIP64. */
const ZIP64_MARKER = 0xffffffff;

const RESAVE_HINT = 'Open it in Excel and save it again as "Excel Workbook (.xlsx)" or "CSV UTF-8 (Comma delimited)", then upload that file.';

/**
 * @typedef {"unreadable_workbook" | "workbook_too_large" | "too_many_workbook_parts"
 *   | "workbook_part_too_large" | "missing_sheet" | "too_many_rows" | "too_many_columns"
 *   | "formula_without_value"} WorkbookErrorCode
 */

/**
 * Same shape as csv.js's ScheduleError, so the upload UI shows both alike.
 * @typedef {object} WorkbookError
 * @property {WorkbookErrorCode} code Stable machine-readable reason.
 * @property {number | null} rowNumber 1-based worksheet row, or null when the problem is the whole file.
 * @property {string} message User-facing sentence, starting with "Row N: " when rowNumber is set.
 */

/**
 * @typedef {{ ok: true, rows: string[][] } | { ok: false, errors: WorkbookError[] }} ReadFirstSheetResult
 * `rows[index]` is worksheet row `index + 1`; a row without values is `[]`; `row[column]` is
 * column A + column (blank cells between values are `""`).
 */

/** Thrown inside this module and turned into a WorkbookError at the top. */
class WorkbookReadFailure extends Error {
  /**
   * @param {WorkbookErrorCode} code
   * @param {string} message
   * @param {number | null} [rowNumber]
   */
  constructor(code, message, rowNumber = null) {
    super(message);
    this.code = code;
    this.rowNumber = rowNumber;
  }
}

/**
 * @param {Uint8Array} bytes The .xlsx file.
 * @returns {ReadFirstSheetResult}
 */
export function readFirstSheetAsRows(bytes) {
  try {
    return { ok: true, rows: readFirstSheet(bytes) };
  } catch (error) {
    if (error instanceof WorkbookReadFailure) {
      const message = error.rowNumber === null ? error.message : `Row ${error.rowNumber}: ${error.message}`;
      return { ok: false, errors: [{ code: error.code, rowNumber: error.rowNumber, message }] };
    }
    throw error;
  }
}

/**
 * @param {Uint8Array} bytes
 * @returns {string[][]}
 */
function readFirstSheet(bytes) {
  if (bytes.length > MAXIMUM_WORKBOOK_FILE_BYTES) {
    throw new WorkbookReadFailure("workbook_too_large", "The file is larger than 2 MB, so it can't be a pricing schedule. Upload the CSV or Excel file of the schedule only.");
  }
  const zipEntriesByName = readZipDirectory(bytes);
  const readPartText = (/** @type {string} */ partName) => {
    const zipEntry = zipEntriesByName.get(partName.toLowerCase());
    return zipEntry === undefined ? null : decompressZipEntryToText(bytes, zipEntry);
  };

  const workbookXml = readPartText(WORKBOOK_PART_NAME);
  const relationshipsXml = readPartText(WORKBOOK_RELATIONSHIPS_PART_NAME);
  if (workbookXml === null || relationshipsXml === null) throw unreadableWorkbook();
  const relationshipsById = readRelationships(relationshipsXml);

  const firstSheetRelationshipId = findFirstVisibleSheetRelationshipId(workbookXml);
  const sheetRelationship = firstSheetRelationshipId === null ? undefined : relationshipsById.get(firstSheetRelationshipId);
  const sheetXml =
    sheetRelationship !== undefined && sheetRelationship.type.endsWith(WORKSHEET_RELATIONSHIP_TYPE_SUFFIX)
      ? readPartText(resolveWorkbookTarget(sheetRelationship.target))
      : null;
  if (sheetXml === null) {
    throw new WorkbookReadFailure("missing_sheet", `The workbook has no worksheet TenderLens can read. Put the pricing schedule on the first sheet. ${RESAVE_HINT}`);
  }

  const sharedStringsRelationship = [...relationshipsById.values()].find((relationship) =>
    relationship.type.endsWith(SHARED_STRINGS_RELATIONSHIP_TYPE_SUFFIX),
  );
  const sharedStringsXml = sharedStringsRelationship === undefined ? null : readPartText(resolveWorkbookTarget(sharedStringsRelationship.target));
  const sharedStrings = sharedStringsXml === null ? [] : readSharedStrings(sharedStringsXml);
  return readWorksheetRows(sheetXml, sharedStrings);
}

/** @returns {WorkbookReadFailure} */
function unreadableWorkbook() {
  return new WorkbookReadFailure("unreadable_workbook", `This file can't be read as an Excel workbook (.xlsx); it may be damaged. ${RESAVE_HINT}`);
}

// ---------------------------------------------------------------------------
// Zip container
// ---------------------------------------------------------------------------

/**
 * @typedef {object} ZipEntry
 * @property {number} compressionMethod
 * @property {number} compressedSize
 * @property {number} declaredUncompressedSize Never trusted for limits, only compared with the real size.
 * @property {number} localHeaderOffset
 */

/**
 * Reads the central directory (the index Excel itself uses) into entries by lower-case name.
 * @param {Uint8Array} bytes
 * @returns {Map<string, ZipEntry>}
 */
function readZipDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endRecordOffset = findEndOfCentralDirectory(view);
  const diskNumber = view.getUint16(endRecordOffset + 4, true);
  const centralDirectoryDiskNumber = view.getUint16(endRecordOffset + 6, true);
  const entriesOnThisDisk = view.getUint16(endRecordOffset + 8, true);
  const entryCount = view.getUint16(endRecordOffset + 10, true);
  const centralDirectoryOffset = view.getUint32(endRecordOffset + 16, true);
  if (diskNumber !== 0 || centralDirectoryDiskNumber !== 0 || entriesOnThisDisk !== entryCount || centralDirectoryOffset === ZIP64_MARKER) {
    throw unreadableWorkbook();
  }
  if (entryCount > MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT) {
    throw new WorkbookReadFailure(
      "too_many_workbook_parts",
      `This workbook has more than ${MAXIMUM_WORKBOOK_ZIP_ENTRY_COUNT} parts, far more than a pricing schedule needs. Copy the schedule into the TenderLens Excel template, or save it as "CSV UTF-8 (Comma delimited)", then upload that file.`,
    );
  }

  const nameDecoder = new TextDecoder("utf-8");
  /** @type {Map<string, ZipEntry>} */
  const entriesByName = new Map();
  let entryOffset = centralDirectoryOffset;
  for (let entryIndex = 0; entryIndex < entryCount; entryIndex += 1) {
    if (entryOffset + ZIP_CENTRAL_DIRECTORY_ENTRY_FIXED_BYTES > bytes.length || view.getUint32(entryOffset, true) !== ZIP_CENTRAL_DIRECTORY_ENTRY_SIGNATURE) {
      throw unreadableWorkbook();
    }
    const flags = view.getUint16(entryOffset + 8, true);
    const nameLength = view.getUint16(entryOffset + 28, true);
    const extraLength = view.getUint16(entryOffset + 30, true);
    const commentLength = view.getUint16(entryOffset + 32, true);
    const nameStart = entryOffset + ZIP_CENTRAL_DIRECTORY_ENTRY_FIXED_BYTES;
    if (nameStart + nameLength > bytes.length) throw unreadableWorkbook();
    /** @type {ZipEntry} */
    const zipEntry = {
      compressionMethod: view.getUint16(entryOffset + 10, true),
      compressedSize: view.getUint32(entryOffset + 20, true),
      declaredUncompressedSize: view.getUint32(entryOffset + 24, true),
      localHeaderOffset: view.getUint32(entryOffset + 42, true),
    };
    if ((flags & ZIP_ENCRYPTED_FLAG) !== 0) throw unreadableWorkbook();
    const name = nameDecoder.decode(bytes.subarray(nameStart, nameStart + nameLength)).toLowerCase();
    // A repeated name is ambiguous (which one would Excel show?), so refuse it.
    if (entriesByName.has(name)) throw unreadableWorkbook();
    entriesByName.set(name, zipEntry);
    entryOffset = nameStart + nameLength + extraLength + commentLength;
  }
  return entriesByName;
}

/**
 * @param {DataView} view
 * @returns {number} Offset of the end-of-central-directory record.
 */
function findEndOfCentralDirectory(view) {
  const lastPossibleOffset = view.byteLength - ZIP_END_OF_CENTRAL_DIRECTORY_BYTES;
  const firstPossibleOffset = Math.max(0, lastPossibleOffset - ZIP_MAXIMUM_COMMENT_BYTES);
  for (let offset = lastPossibleOffset; offset >= firstPossibleOffset; offset -= 1) {
    if (view.getUint32(offset, true) === ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE) return offset;
  }
  throw unreadableWorkbook();
}

/**
 * Decompresses one entry, stopping as soon as the REAL output passes the declared size (which
 * is at most 10 MB), then decodes it as UTF-8.
 * @param {Uint8Array} bytes
 * @param {ZipEntry} zipEntry
 * @returns {string}
 */
function decompressZipEntryToText(bytes, zipEntry) {
  if (zipEntry.declaredUncompressedSize > MAXIMUM_DECOMPRESSED_PART_BYTES) {
    throw new WorkbookReadFailure("workbook_part_too_large", `Part of this workbook unpacks to more than 10 MB, far more than a pricing schedule needs. ${RESAVE_HINT}`);
  }

  const compressedData = readCompressedData(bytes, zipEntry);
  /** @type {Uint8Array[]} */
  const outputChunks = [];
  let decompressedByteCount = 0;
  if (zipEntry.compressionMethod === ZIP_METHOD_STORED) {
    outputChunks.push(compressedData);
    decompressedByteCount = compressedData.length;
  } else if (zipEntry.compressionMethod === ZIP_METHOD_DEFLATED) {
    const decompressor = new Inflate((outputChunk) => {
      decompressedByteCount += outputChunk.length;
      // A lying header: stop now rather than decompress data that will be refused anyway.
      if (decompressedByteCount > zipEntry.declaredUncompressedSize) throw unreadableWorkbook();
      outputChunks.push(outputChunk);
    });
    try {
      for (let chunkStart = 0; chunkStart < compressedData.length; chunkStart += DECOMPRESS_INPUT_CHUNK_BYTES) {
        const chunkEnd = Math.min(chunkStart + DECOMPRESS_INPUT_CHUNK_BYTES, compressedData.length);
        decompressor.push(compressedData.subarray(chunkStart, chunkEnd), chunkEnd === compressedData.length);
      }
      if (compressedData.length === 0) decompressor.push(compressedData, true);
    } catch (error) {
      if (error instanceof WorkbookReadFailure) throw error;
      // fflate throws on damaged deflate data; its message adds nothing for the user.
      throw unreadableWorkbook();
    }
  } else {
    throw unreadableWorkbook();
  }
  if (decompressedByteCount !== zipEntry.declaredUncompressedSize) throw unreadableWorkbook();

  const partBytes = new Uint8Array(decompressedByteCount);
  let writeOffset = 0;
  for (const outputChunk of outputChunks) {
    partBytes.set(outputChunk, writeOffset);
    writeOffset += outputChunk.length;
  }
  try {
    // TextDecoder drops a leading byte order mark itself.
    return new TextDecoder("utf-8", { fatal: true }).decode(partBytes);
  } catch {
    // Excel writes its XML parts as UTF-8; anything else is damaged.
    throw unreadableWorkbook();
  }
}

/**
 * @param {Uint8Array} bytes
 * @param {ZipEntry} zipEntry
 * @returns {Uint8Array}
 */
function readCompressedData(bytes, zipEntry) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { localHeaderOffset, compressedSize } = zipEntry;
  if (
    compressedSize === ZIP64_MARKER ||
    localHeaderOffset + ZIP_LOCAL_FILE_HEADER_FIXED_BYTES > bytes.length ||
    view.getUint32(localHeaderOffset, true) !== ZIP_LOCAL_FILE_HEADER_SIGNATURE
  ) {
    throw unreadableWorkbook();
  }
  const nameLength = view.getUint16(localHeaderOffset + 26, true);
  const extraLength = view.getUint16(localHeaderOffset + 28, true);
  const dataStart = localHeaderOffset + ZIP_LOCAL_FILE_HEADER_FIXED_BYTES + nameLength + extraLength;
  if (dataStart + compressedSize > bytes.length) throw unreadableWorkbook();
  return bytes.subarray(dataStart, dataStart + compressedSize);
}

// ---------------------------------------------------------------------------
// Linear XML scanner
// ---------------------------------------------------------------------------

/**
 * @typedef {{ kind: "start", name: string, attributesText: string, isSelfClosing: boolean }
 *   | { kind: "end", name: string }
 *   | { kind: "text", text: string }} XmlToken
 * Names are local names (namespace prefix removed). Text is already decoded.
 */

/**
 * Splits XML into start tags, end tags and text in one forward pass. Comments, processing
 * instructions and the XML declaration are skipped; CDATA becomes text.
 * @param {string} xmlText
 * @returns {Generator<XmlToken>}
 */
function* scanXmlTokens(xmlText) {
  let position = 0;
  while (position < xmlText.length) {
    const tagStart = xmlText.indexOf("<", position);
    const textEnd = tagStart === -1 ? xmlText.length : tagStart;
    if (textEnd > position) yield { kind: "text", text: decodeXmlText(xmlText.slice(position, textEnd)) };
    if (tagStart === -1) return;

    if (xmlText.startsWith("<!--", tagStart)) {
      position = endOfMarkup(xmlText, tagStart, "-->");
    } else if (xmlText.startsWith("<![CDATA[", tagStart)) {
      const cdataEnd = endOfMarkup(xmlText, tagStart, "]]>");
      yield { kind: "text", text: xmlText.slice(tagStart + "<![CDATA[".length, cdataEnd - "]]>".length) };
      position = cdataEnd;
    } else if (xmlText.startsWith("<?", tagStart)) {
      position = endOfMarkup(xmlText, tagStart, "?>");
    } else if (xmlText.startsWith("<!", tagStart)) {
      // DOCTYPE and entity declarations have no place in a workbook part.
      throw unreadableWorkbook();
    } else {
      const tagEnd = findTagEnd(xmlText, tagStart + 1);
      const tagBody = xmlText.slice(tagStart + 1, tagEnd);
      position = tagEnd + 1;
      if (tagBody.startsWith("/")) {
        yield { kind: "end", name: localName(tagBody.slice(1).trim()) };
      } else {
        const isSelfClosing = tagBody.endsWith("/");
        const openingText = isSelfClosing ? tagBody.slice(0, -1) : tagBody;
        const nameEnd = findWhitespace(openingText);
        yield {
          kind: "start",
          name: localName(openingText.slice(0, nameEnd)),
          attributesText: openingText.slice(nameEnd),
          isSelfClosing,
        };
      }
    }
  }
}

/**
 * @param {string} xmlText
 * @param {number} markupStart
 * @param {string} terminator
 * @returns {number} Position just after the terminator.
 */
function endOfMarkup(xmlText, markupStart, terminator) {
  const terminatorStart = xmlText.indexOf(terminator, markupStart + 2);
  if (terminatorStart === -1) throw unreadableWorkbook();
  return terminatorStart + terminator.length;
}

/**
 * The `>` that closes a tag, skipping any `>` inside quoted attribute values.
 * @param {string} xmlText
 * @param {number} position Just after the `<`.
 * @returns {number}
 */
function findTagEnd(xmlText, position) {
  let quoteCharacter = "";
  for (let index = position; index < xmlText.length; index += 1) {
    const character = xmlText[index];
    if (quoteCharacter !== "") {
      if (character === quoteCharacter) quoteCharacter = "";
    } else if (character === '"' || character === "'") {
      quoteCharacter = character;
    } else if (character === ">") {
      return index;
    }
  }
  throw unreadableWorkbook();
}

/**
 * @param {string} text
 * @returns {number} Index of the first whitespace character, or text.length.
 */
function findWhitespace(text) {
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === " " || character === "\t" || character === "\n" || character === "\r") return index;
  }
  return text.length;
}

/** @param {string} qualifiedName */
function localName(qualifiedName) {
  return qualifiedName.slice(qualifiedName.indexOf(":") + 1);
}

/**
 * Attributes of a start tag by their full (possibly prefixed) name, values decoded.
 * @param {string} attributesText
 * @returns {Map<string, string>}
 */
function readXmlAttributes(attributesText) {
  /** @type {Map<string, string>} */
  const attributes = new Map();
  let position = 0;
  while (position < attributesText.length) {
    const equalsIndex = attributesText.indexOf("=", position);
    if (equalsIndex === -1) break;
    const name = attributesText.slice(position, equalsIndex).trim();
    let quoteIndex = equalsIndex + 1;
    while (quoteIndex < attributesText.length && attributesText[quoteIndex] !== '"' && attributesText[quoteIndex] !== "'") quoteIndex += 1;
    const valueEnd = attributesText.indexOf(attributesText[quoteIndex], quoteIndex + 1);
    if (quoteIndex >= attributesText.length || valueEnd === -1) throw unreadableWorkbook();
    attributes.set(name, decodeXmlText(attributesText.slice(quoteIndex + 1, valueEnd)));
    position = valueEnd + 1;
  }
  return attributes;
}

/** @type {Record<string, string>} */
const CHARACTER_BY_XML_ENTITY_NAME = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** `&#x10FFFF;` is the longest reference that can decode; looking further could go quadratic. */
const LONGEST_XML_REFERENCE_LENGTH = "#x10FFFF".length;

/**
 * Decodes the five XML entities and numeric character references; anything else is kept as is.
 * @param {string} text
 * @returns {string}
 */
function decodeXmlText(text) {
  let ampersandIndex = text.indexOf("&");
  if (ampersandIndex === -1) return text;
  let decoded = "";
  let position = 0;
  while (ampersandIndex !== -1) {
    const lookahead = text.slice(ampersandIndex + 1, ampersandIndex + 2 + LONGEST_XML_REFERENCE_LENGTH);
    const referenceLength = lookahead.indexOf(";");
    const character = referenceLength === -1 ? null : decodeXmlReference(lookahead.slice(0, referenceLength));
    const semicolonIndex = ampersandIndex + 1 + referenceLength;
    if (character !== null) {
      decoded += text.slice(position, ampersandIndex) + character;
      position = semicolonIndex + 1;
    }
    ampersandIndex = text.indexOf("&", character === null ? ampersandIndex + 1 : position);
  }
  return decoded + text.slice(position);
}

/**
 * @param {string} reference The text between `&` and `;`.
 * @returns {string | null}
 */
function decodeXmlReference(reference) {
  if (Object.hasOwn(CHARACTER_BY_XML_ENTITY_NAME, reference)) return CHARACTER_BY_XML_ENTITY_NAME[reference];
  const isHex = reference.startsWith("#x") || reference.startsWith("#X");
  const digits = isHex ? reference.slice(2) : reference.startsWith("#") ? reference.slice(1) : "";
  if (digits === "" || digits.length > 8 || !(isHex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) return null;
  const codePoint = Number.parseInt(digits, isHex ? 16 : 10);
  return isXmlCharacter(codePoint) ? String.fromCodePoint(codePoint) : null;
}

/**
 * XML 1.0's Char production: tab, LF, CR, and U+0020 up, without surrogates, U+FFFE and U+FFFF.
 * @param {number} codePoint
 */
function isXmlCharacter(codePoint) {
  if (codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd) return true;
  if (codePoint < 0x20 || codePoint > 0x10ffff) return false;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return false;
  return codePoint !== 0xfffe && codePoint !== 0xffff;
}

/**
 * Excel escapes characters XML can't hold as `_xHHHH_` (e.g. `_x000D_` for a carriage return).
 * @param {string} text
 * @returns {string}
 */
function decodeExcelEscapes(text) {
  if (!text.includes("_x")) return text;
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_match, hexDigits) => String.fromCharCode(Number.parseInt(hexDigits, 16)));
}

// ---------------------------------------------------------------------------
// Workbook parts
// ---------------------------------------------------------------------------

/**
 * @param {string} relationshipsXml
 * @returns {Map<string, { target: string, type: string }>} Internal relationships by Id.
 */
function readRelationships(relationshipsXml) {
  /** @type {Map<string, { target: string, type: string }>} */
  const relationshipsById = new Map();
  for (const token of scanXmlTokens(relationshipsXml)) {
    if (token.kind !== "start" || token.name !== "Relationship") continue;
    const attributes = readXmlAttributes(token.attributesText);
    const id = attributes.get("Id");
    const target = attributes.get("Target");
    if (id === undefined || target === undefined || attributes.get("TargetMode") === "External") continue;
    relationshipsById.set(id, { target, type: attributes.get("Type") ?? "" });
  }
  return relationshipsById;
}

/**
 * The relationship id of the first sheet in tab order that isn't hidden.
 * @param {string} workbookXml
 * @returns {string | null}
 */
function findFirstVisibleSheetRelationshipId(workbookXml) {
  for (const token of scanXmlTokens(workbookXml)) {
    if (token.kind !== "start" || token.name !== "sheet") continue;
    const attributes = readXmlAttributes(token.attributesText);
    const state = attributes.get("state");
    if (state === "hidden" || state === "veryHidden") continue;
    // r:id, whatever prefix the writer chose for the relationships namespace.
    for (const [attributeName, value] of attributes) {
      if (attributeName.endsWith(":id")) return value;
    }
    return null;
  }
  return null;
}

/**
 * A relationship target (relative to xl/, or absolute from the package root) as a part name.
 * @param {string} target
 * @returns {string}
 */
function resolveWorkbookTarget(target) {
  const path = target.startsWith("/") ? target.slice(1) : WORKBOOK_FOLDER + target;
  /** @type {string[]} */
  const segments = [];
  for (const segment of path.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== "." && segment !== "") segments.push(segment);
  }
  return segments.join("/");
}

/**
 * @param {string} sharedStringsXml
 * @returns {string[]} Shared strings in index order, rich-text runs joined, phonetic runs left out.
 */
function readSharedStrings(sharedStringsXml) {
  /** @type {string[]} */
  const sharedStrings = [];
  let currentString = "";
  let isInsideString = false;
  let isInsideText = false;
  let phoneticDepth = 0;
  for (const token of scanXmlTokens(sharedStringsXml)) {
    if (token.kind === "start") {
      if (token.name === "si") {
        if (token.isSelfClosing) {
          sharedStrings.push("");
        } else {
          isInsideString = true;
          currentString = "";
        }
      } else if (token.name === "rPh" && !token.isSelfClosing) {
        phoneticDepth += 1;
      } else if (token.name === "t" && isInsideString && phoneticDepth === 0 && !token.isSelfClosing) {
        isInsideText = true;
      }
    } else if (token.kind === "end") {
      if (token.name === "si" && isInsideString) {
        sharedStrings.push(decodeExcelEscapes(currentString));
        isInsideString = false;
      } else if (token.name === "rPh") {
        phoneticDepth = Math.max(0, phoneticDepth - 1);
      } else if (token.name === "t") {
        isInsideText = false;
      }
    } else if (isInsideText) {
      currentString += token.text;
    }
  }
  return sharedStrings;
}

/**
 * @typedef {object} CellBeingRead
 * @property {number} rowNumber
 * @property {number} columnIndex 0 = column A.
 * @property {string} type The `t` attribute ("n" when absent).
 * @property {boolean} hasFormula
 * @property {boolean} hasValueElement
 * @property {string} valueText Text of `<v>`.
 * @property {string} inlineText Text of `<is>` runs.
 */

/**
 * @param {string} sheetXml
 * @param {string[]} sharedStrings
 * @returns {string[][]}
 */
function readWorksheetRows(sheetXml, sharedStrings) {
  /** @type {string[][]} */
  const rows = [];
  let currentRowNumber = 0;
  let previousColumnIndex = -1;
  /** @type {CellBeingRead | null} */
  let cell = null;
  /** @type {"value" | "inline_text" | null} */
  let textTarget = null;
  let isInsideInlineString = false;
  let phoneticDepth = 0;

  const finishCell = (/** @type {CellBeingRead} */ finishedCell) => {
    const cellText = readCellText(finishedCell, sharedStrings);
    if (cellText === "") return;
    if (finishedCell.rowNumber > MAXIMUM_WORKSHEET_ROW_COUNT) {
      throw new WorkbookReadFailure(
        "too_many_rows",
        `TenderLens reads rows 1 to ${MAXIMUM_WORKSHEET_ROW_COUNT} of the first sheet. Remove anything below the schedule, or split it into smaller files.`,
        finishedCell.rowNumber,
      );
    }
    if (finishedCell.columnIndex >= MAXIMUM_WORKSHEET_COLUMN_COUNT) {
      throw new WorkbookReadFailure(
        "too_many_columns",
        `there is a value right of column J. TenderLens reads columns A to J of the first sheet; remove the extra columns.`,
        finishedCell.rowNumber,
      );
    }
    while (rows.length < finishedCell.rowNumber) rows.push([]);
    const row = rows[finishedCell.rowNumber - 1];
    while (row.length < finishedCell.columnIndex) row.push("");
    row[finishedCell.columnIndex] = cellText;
  };

  for (const token of scanXmlTokens(sheetXml)) {
    if (token.kind === "text") {
      if (cell === null || textTarget === null) continue;
      if (textTarget === "value") cell.valueText += token.text;
      else cell.inlineText += token.text;
      continue;
    }
    if (token.kind === "end") {
      if (token.name === "c" && cell !== null) {
        finishCell(cell);
        cell = null;
      } else if (token.name === "v" || token.name === "t") {
        textTarget = null;
      } else if (token.name === "is") {
        isInsideInlineString = false;
      } else if (token.name === "rPh") {
        phoneticDepth = Math.max(0, phoneticDepth - 1);
      }
      continue;
    }
    const { name, isSelfClosing } = token;
    if (name === "row" || name === "c") textTarget = null;
    if (name === "row") {
      const rowReference = readXmlAttributes(token.attributesText).get("r");
      currentRowNumber = rowReference === undefined ? currentRowNumber + 1 : parsePositiveInteger(rowReference);
      previousColumnIndex = -1;
    } else if (name === "c") {
      const attributes = readXmlAttributes(token.attributesText);
      const cellReference = attributes.get("r");
      const position = cellReference === undefined
        ? { rowNumber: currentRowNumber, columnIndex: previousColumnIndex + 1 }
        : parseCellReference(cellReference);
      if (position.rowNumber < 1) throw unreadableWorkbook();
      previousColumnIndex = position.columnIndex;
      cell = { ...position, type: attributes.get("t") ?? "n", hasFormula: false, hasValueElement: false, valueText: "", inlineText: "" };
      isInsideInlineString = false;
      phoneticDepth = 0;
      if (isSelfClosing) {
        finishCell(cell);
        cell = null;
      }
    } else if (cell !== null) {
      if (name === "f") {
        cell.hasFormula = true;
      } else if (name === "v") {
        cell.hasValueElement = true;
        if (!isSelfClosing) textTarget = "value";
      } else if (name === "is" && !isSelfClosing) {
        isInsideInlineString = true;
      } else if (name === "rPh" && !isSelfClosing) {
        phoneticDepth += 1;
      } else if (name === "t" && isInsideInlineString && phoneticDepth === 0 && !isSelfClosing) {
        textTarget = "inline_text";
      }
    }
  }
  return rows;
}

/**
 * @param {CellBeingRead} cell
 * @param {string[]} sharedStrings
 * @returns {string}
 */
function readCellText(cell, sharedStrings) {
  if (cell.hasFormula && !cell.hasValueElement) {
    throw new WorkbookReadFailure(
      "formula_without_value",
      "a cell has a formula but no saved result. Open the file in Excel, save it, then upload it again (or type the values instead of formulas).",
      cell.rowNumber,
    );
  }
  if (cell.type === "inlineStr") return decodeExcelEscapes(cell.inlineText);
  if (cell.type === "s") {
    const sharedString = sharedStrings[parseNonNegativeInteger(cell.valueText.trim())];
    if (sharedString === undefined) throw unreadableWorkbook();
    return sharedString;
  }
  if (cell.type === "str") return decodeExcelEscapes(cell.valueText);
  const valueText = cell.valueText.trim();
  return cell.type === "n" ? displayedNumberText(valueText) : valueText;
}

/** Excel shows at most 15 significant digits. */
const EXCEL_DISPLAYED_SIGNIFICANT_DIGITS = 15;

/**
 * A numeric cell's stored double as Excel displays it. Excel stores full doubles, so a
 * formula like =B2*1.15 caches `103.49999999999999` while showing 103.5; values can also be
 * stored with an exponent (`1E+3`). Plain values (`412`, `89.5`) are returned unchanged.
 * @param {string} rawText Trimmed `<v>` text of a numeric cell.
 * @returns {string}
 */
function displayedNumberText(rawText) {
  const hasExponent = rawText.includes("e") || rawText.includes("E");
  const significantDigitCount = rawText.replace(/^[-+]?0*\.?0*/, "").replace(/[eE].*$/, "").replace(".", "").length;
  if (!hasExponent && significantDigitCount <= EXCEL_DISPLAYED_SIGNIFICANT_DIGITS) return rawText;
  const value = Number(rawText);
  if (rawText === "" || !Number.isFinite(value)) return rawText;
  return String(Number(value.toPrecision(EXCEL_DISPLAYED_SIGNIFICANT_DIGITS)));
}

/**
 * "AB12" → row 12, column index 27. Letters only up to XFD, Excel's last column.
 * @param {string} cellReference
 * @returns {{ rowNumber: number, columnIndex: number }}
 */
function parseCellReference(cellReference) {
  let columnNumber = 0;
  let index = 0;
  for (; index < cellReference.length && index < 3; index += 1) {
    const characterCode = cellReference.charCodeAt(index);
    const letterValue = characterCode >= 65 && characterCode <= 90 ? characterCode - 64 : characterCode >= 97 && characterCode <= 122 ? characterCode - 96 : 0;
    if (letterValue === 0) break;
    columnNumber = columnNumber * 26 + letterValue;
  }
  if (columnNumber === 0) throw unreadableWorkbook();
  return { rowNumber: parsePositiveInteger(cellReference.slice(index)), columnIndex: columnNumber - 1 };
}

/** @param {string} text */
function parsePositiveInteger(text) {
  const value = parseNonNegativeInteger(text);
  if (value < 1) throw unreadableWorkbook();
  return value;
}

/** @param {string} text */
function parseNonNegativeInteger(text) {
  if (!/^\d{1,9}$/.test(text)) throw unreadableWorkbook();
  return Number(text);
}
