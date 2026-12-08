// @ts-check
/**
 * The page itself: renders the catalogue grid, the product search and the
 * "Delivery to your town" panel from this site's `data/catalogue.json`.
 * DOM APIs only (no HTML strings), so it runs under the strict CSP with Trusted Types.
 */

import { deliveryChargeForTown } from "../shared/quote-engine.js";
import { formatDeliveryCharge, formatRandFromCents, loadCatalogue } from "./catalogue.js";

/** @typedef {import("./catalogue.js").Catalogue} Catalogue */
/** @typedef {import("../shared/quote-engine.js").CatalogueItem} CatalogueItem */

/**
 * @template {HTMLElement} ElementType
 * @param {string} elementId
 * @returns {ElementType}
 */
function requireElement(elementId) {
  const element = document.getElementById(elementId);
  if (!element) {
    throw new Error(`The page has no #${elementId} element.`);
  }
  return /** @type {ElementType} */ (element);
}

/**
 * @param {string} tagName
 * @param {string} className
 * @param {string} [textContent]
 */
function createElementWithText(tagName, className, textContent = "") {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = textContent;
  return element;
}

/**
 * One product card: SKU placeholder, name, spec, bulk price and single price.
 *
 * @param {CatalogueItem} catalogueItem
 * @param {number} bulkMinimumQuantity
 */
function createProductCard(catalogueItem, bulkMinimumQuantity) {
  const card = document.createElement("li");
  card.className = "product-card";

  const skuPlaceholder = createElementWithText("div", "product-sku num", catalogueItem.sku);
  skuPlaceholder.setAttribute("aria-label", `Product code ${catalogueItem.sku}`);
  const productName = createElementWithText("h3", "product-name", catalogueItem.productName);
  const productSpec = createElementWithText("p", "product-spec", catalogueItem.spec);

  const bulkPriceRow = createElementWithText("p", "product-bulk-price");
  bulkPriceRow.append(
    createElementWithText("span", "num product-bulk-amount", formatRandFromCents(catalogueItem.bulkUnitPriceExclVatCents)),
    createElementWithText("span", "product-price-label", ` excl. VAT, ${bulkMinimumQuantity}+`),
  );
  const singlePriceRow = createElementWithText("p", "product-single-price");
  singlePriceRow.append(
    createElementWithText("span", "num", formatRandFromCents(catalogueItem.singleUnitPriceExclVatCents)),
    ` excl. VAT each under ${bulkMinimumQuantity}`,
  );

  card.append(skuPlaceholder, productName, productSpec, bulkPriceRow, singlePriceRow);
  return card;
}

/**
 * @param {CatalogueItem} catalogueItem
 * @param {string} searchText lower-case, trimmed
 */
function productMatchesSearch(catalogueItem, searchText) {
  if (searchText === "") {
    return true;
  }
  const searchableText = `${catalogueItem.sku} ${catalogueItem.productName} ${catalogueItem.spec}`.toLowerCase();
  return searchText.split(/\s+/).every((searchWord) => searchableText.includes(searchWord));
}

/**
 * @param {Catalogue} catalogue
 */
function renderCatalogue(catalogue) {
  const catalogueList = requireElement("catalogue-list");
  const searchInput = /** @type {HTMLInputElement} */ (requireElement("catalogue-search"));
  const catalogueStatus = requireElement("catalogue-status");
  const bulkMinimumQuantity = catalogue.pricing.bulkMinimumQuantity;

  const cardsWithItems = catalogue.items.map((catalogueItem) => ({
    catalogueItem,
    card: createProductCard(catalogueItem, bulkMinimumQuantity),
  }));
  catalogueList.replaceChildren(...cardsWithItems.map(({ card }) => card));

  const showMatchingProducts = () => {
    const searchText = searchInput.value.trim().toLowerCase();
    let shownProductCount = 0;
    for (const { catalogueItem, card } of cardsWithItems) {
      const isShown = productMatchesSearch(catalogueItem, searchText);
      card.hidden = !isShown;
      shownProductCount += isShown ? 1 : 0;
    }
    if (shownProductCount === 0) {
      catalogueStatus.textContent = `No products match "${searchInput.value.trim()}".`;
    } else {
      const productWord = shownProductCount === 1 ? "product" : "products";
      catalogueStatus.textContent = searchText === ""
        ? `${shownProductCount} ${productWord}. Prices excl. VAT, delivery extra.`
        : `${shownProductCount} ${productWord} match "${searchInput.value.trim()}".`;
    }
  };
  searchInput.addEventListener("input", showMatchingProducts);
  showMatchingProducts();
}

/**
 * @param {Catalogue} catalogue
 * @param {string} townText
 * @returns {string}
 */
export function describeDeliveryToTown(catalogue, townText) {
  const town = townText.trim();
  if (town === "") {
    return "Enter a town to see the delivery charge.";
  }
  const { deliveryCents } = deliveryChargeForTown(catalogue, town);
  if (deliveryCents === null) {
    const deliveryTowns = Object.keys(catalogue.delivery.townDistancesKm).join(", ");
    return `We don't deliver to ${town}. We deliver to: ${deliveryTowns}.`;
  }
  return deliveryCents === 0 ? "Free delivery" : `${formatDeliveryCharge(deliveryCents)} per order`;
}

/**
 * @param {Catalogue} catalogue
 */
function renderDeliveryPanel(catalogue) {
  requireElement("delivery-summary").textContent = catalogue.delivery.summary;
  const townInput = /** @type {HTMLInputElement} */ (requireElement("delivery-town"));
  const deliveryResult = requireElement("delivery-result");
  const showDeliveryCharge = () => {
    deliveryResult.textContent = describeDeliveryToTown(catalogue, townInput.value);
  };
  townInput.addEventListener("input", showDeliveryCharge);
  showDeliveryCharge();
}

async function startCataloguePage() {
  try {
    const catalogue = await loadCatalogue();
    renderCatalogue(catalogue);
    renderDeliveryPanel(catalogue);
  } catch (error) {
    const catalogueStatus = requireElement("catalogue-status");
    catalogueStatus.textContent = "The catalogue could not load. Reload the page to try again.";
    catalogueStatus.setAttribute("role", "alert");
    console.error("Catalogue failed to load", error);
  }
}

// Render only in a browser; Node tests import describeDeliveryToTown.
if (typeof window !== "undefined") {
  await startCataloguePage();
}
