// Pre-collected consent: replaces engine.onConsent after boot() resolves (mountApp sets
// the runtime's own card hook during boot, so an earlier assignment would be overwritten).
import { pageState, supplierForPeerHost } from "./page-state.js";

export const consentGateStatistics = { calls: 0, matchedApprovals: 0, autoDeclined: 0, storedDeclines: 0, liveCards: 0, lastInfo: null };

/** @param {{onConsent: Function | null}} engine */
export function installConsentGate(engine) {
  const runtimeLiveConsentCard = engine.onConsent;
  if (typeof runtimeLiveConsentCard !== "function") {
    throw new Error("engine.onConsent is not set; install the consent gate after boot() resolves.");
  }
  engine.onConsent = async (info) => {
    consentGateStatistics.calls += 1;
    consentGateStatistics.lastInfo = { kind: info.kind, peerOrigin: info.peerOrigin, peerLabel: info.peerLabel, requestTextLength: String(info.requestText ?? "").length };
    const supplier = info.kind === "network" ? supplierForPeerHost(info.peerOrigin) : null;
    if (supplier && !supplier.included) {
      consentGateStatistics.autoDeclined += 1;
      return "decline";
    }
    const approval = supplier ? pageState.consentApprovals.get(supplier.origin) : undefined;
    if (approval && approval.requestText === info.requestText) {
      if (approval.decision === "decline") {
        consentGateStatistics.storedDeclines += 1;
        return "decline";
      }
      consentGateStatistics.matchedApprovals += 1;
      return "allow";
    }
    consentGateStatistics.liveCards += 1;
    const liveDecision = await runtimeLiveConsentCard(info);
    // Never hand "always" to the runtime: Engine.requestConsent would remember it per host
    // and skip this gate (and its exact-text check) for that supplier from then on.
    return liveDecision === "always" ? "allow" : liveDecision;
  };
}
