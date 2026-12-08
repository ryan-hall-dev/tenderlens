// Spike copy of the TENDERLENS-QUOTE/1 request format (the real one is task 2.1's
// shared/request-format.js). The build copies this file into every spike site's js/.

export const REQUEST_FORMAT_HEADER = "TENDERLENS-QUOTE/1";
const TOWN_PREFIX = "town: ";
const FIELD_SEPARATOR = "|";

/**
 * Build the fixed request text TenderLens sends to every market supplier.
 *
 * @param {{deliveryTown: string, lines: Array<{line: number, quantity: number, description: string}>}} request
 * @returns {string}
 */
export function formatRequest({ deliveryTown, lines }) {
  const lineTexts = lines.map(({ line, quantity, description }) => [line, quantity, description].join(FIELD_SEPARATOR));
  return [REQUEST_FORMAT_HEADER, `${TOWN_PREFIX}${deliveryTown}`, ...lineTexts].join("\n");
}

/**
 * Parse a request text; throws with the failing line number when it is malformed.
 *
 * @param {string} requestText
 * @returns {{deliveryTown: string, lines: Array<{line: number, quantity: number, description: string}>}}
 */
export function parseRequest(requestText) {
  const textLines = String(requestText).split("\n");
  if (textLines[0] !== REQUEST_FORMAT_HEADER) {
    throw new Error(`Request line 1 must be ${REQUEST_FORMAT_HEADER}.`);
  }
  if (!textLines[1]?.startsWith(TOWN_PREFIX)) {
    throw new Error(`Request line 2 must start with "${TOWN_PREFIX}".`);
  }
  const lines = textLines.slice(2).map((lineText, index) => {
    const [lineNumberText, quantityText, ...descriptionParts] = lineText.split(FIELD_SEPARATOR);
    const line = Number(lineNumberText);
    const quantity = Number(quantityText);
    const description = descriptionParts.join(FIELD_SEPARATOR).trim();
    if (!Number.isInteger(line) || !Number.isInteger(quantity) || quantity < 1 || !description) {
      throw new Error(`Request line ${index + 3} is not "line|quantity|description".`);
    }
    return { line, quantity, description };
  });
  if (lines.length === 0) {
    throw new Error("Request has no item lines.");
  }
  return { deliveryTown: textLines[1].slice(TOWN_PREFIX.length).trim(), lines };
}
