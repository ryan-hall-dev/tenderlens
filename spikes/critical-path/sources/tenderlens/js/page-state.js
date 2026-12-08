// Spike page state: a tiny stand-in for task 2.5's state store. One module instance is
// shared by site.js and site-actions.js because both import it by the same URL.
import { formatRequest } from "./request-format.js";

export const pageState = {
  deliveryTown: "Umzimvelo",
  scheduleLines: [
    { line: 1, quantity: 120, description: "Nitrile examination gloves, medium, box of 100" },
    { line: 2, quantity: 40, description: "Hand sanitiser 70% alcohol, 5 litre" },
    { line: 3, quantity: 15, description: "Sharps container 5 litre" },
    { line: 4, quantity: 200, description: "Surgical face mask, 3-ply, box of 50" },
    { line: 5, quantity: 60, description: "Disinfectant floor cleaner, 5 litre" },
  ],
  suppliers: [
    { name: "Bulkline Wholesale", origin: "%%ORIGIN_BULKLINE%%", networkName: "bulkline_quotes", included: true },
    { name: "Umzimvelo Hardware", origin: "%%ORIGIN_UMZIMVELO_HARDWARE%%", networkName: "umzimvelo_hardware_quotes", included: true },
    { name: "Cartwheel Online", origin: "%%ORIGIN_CARTWHEEL%%", networkName: "cartwheel_quotes", included: true },
    { name: "Halo Hygiene Distributors", origin: "%%ORIGIN_HALO_HYGIENE%%", networkName: "halo_hygiene_quotes", included: true },
  ],
  /** @type {Map<string, {requestText: string, decision: "allow"|"always"|"decline"}>} keyed by supplier origin */
  consentApprovals: new Map(),
  /** @type {{id: string, status: string, durationMilliseconds?: number, error?: string} | null} */
  run: null,
  /** @type {Map<string, {origin: string, args: object, result: object}>} */
  receiptsByOrigin: new Map(),
};

export function expectedRequestText() {
  return formatRequest({ deliveryTown: pageState.deliveryTown, lines: pageState.scheduleLines });
}

export function includedSuppliers() {
  return pageState.suppliers.filter((supplier) => supplier.included);
}

/** @param {string} peerHost the runtime's info.peerOrigin, which is a host such as "localhost:8081" */
export function supplierForPeerHost(peerHost) {
  return pageState.suppliers.find((supplier) => new URL(supplier.origin).host === peerHost) ?? null;
}
