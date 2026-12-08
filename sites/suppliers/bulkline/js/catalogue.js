// @ts-check
/**
 * This market supplier's catalogue (`data/catalogue.json`, copied from
 * `data/catalogues/<siteId>.json` by `scripts/copy-assets.mjs`) and small display helpers.
 *
 * No DOM access: the page, the page's own `quote_items` action and the bridge frame (which
 * has no page) all import this module.
 */

/**
 * The quote engine's catalogue fields plus the display fields this site shows.
 * @typedef {import("../shared/quote-engine.js").Catalogue & {delivery: {summary: string}}} Catalogue
 */

const CATALOGUE_URL = new URL("../data/catalogue.json", import.meta.url).href;
const CENTS_PER_RAND = 100;

/** @type {Promise<Catalogue> | null} */
let cataloguePromise = null;

/**
 * Loads the catalogue once per page or frame. A JSON module import works the same in the
 * browser (CSP `connect-src 'self'`) and in the Node agent tests.
 *
 * @returns {Promise<Catalogue>}
 */
export function loadCatalogue() {
  cataloguePromise ??= import(CATALOGUE_URL, { with: { type: "json" } }).then(
    (catalogueModule) => /** @type {Catalogue} */ (catalogueModule.default),
  );
  return cataloguePromise;
}

/**
 * Formats integer cents as rand, the way the design writes prices: `R4,038.00`.
 *
 * @param {number} amountCents non-negative whole cents
 * @returns {string}
 */
export function formatRandFromCents(amountCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new RangeError(`Price must be whole, non-negative cents, got ${amountCents}.`);
  }
  const wholeRand = Math.floor(amountCents / CENTS_PER_RAND);
  const remainingCents = amountCents % CENTS_PER_RAND;
  const groupedRand = String(wholeRand).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `R${groupedRand}.${String(remainingCents).padStart(2, "0")}`;
}

/**
 * Formats a delivery charge for the page: whole rand without cents (`R450`), or "Free".
 *
 * @param {number} deliveryCents
 * @returns {string}
 */
export function formatDeliveryCharge(deliveryCents) {
  if (deliveryCents === 0) {
    return "Free";
  }
  const formattedRand = formatRandFromCents(deliveryCents);
  return formattedRand.endsWith(".00") ? formattedRand.slice(0, -3) : formattedRand;
}
