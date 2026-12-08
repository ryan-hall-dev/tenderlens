// @ts-check
// Boots the quotes assistant in the page's "Ask our quotes agent" panel
// (from the agentify-website template's site.js). This site has no irreversible actions,
// so it keeps the runtime's own confirmation dialog and consent card.
// The catalogue, search and delivery panel are js/catalogue-page.js and work without it.

/**
 * Boots the browser runtime in the page's assistant section.
 */
export class AssistantMount {
  /**
   * The first chat message once the assistant can answer: what it can do here.
   */
  static GREETING = "I can price items from our catalogue, delivered to your town, with and without VAT. Tell me the items, how many of each, and the delivery town.";

  /**
   * Boot the runtime and report the result in the status line.
   *
   * @returns {Promise<object | null>} The runtime engine, or null when boot failed.
   */
  static async start() {
    const statusElement = document.querySelector("#assistant-status");
    if (!statusElement) {
      throw new Error("The page has no #assistant-status element.");
    }
    const siteBase = new URL("./", import.meta.url).href;
    try {
      // Load the runtime here, so a missing or broken runtime is reported too.
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      // Same test as the runtime's "API key required" badge (runtime/ui.js): the site pays
      // for the default model, so a key is needed only when that router is not in use.
      const engine = booted.engine;
      const needsKey = !engine.mockLLM && !engine.publisherFundedLLM && (!engine.byokKey || engine.byokKey === "demo");
      statusElement.textContent = needsKey
        ? "The assistant needs an AI model. Add your own key in AI model settings below."
        : "Assistant ready.";
      if (!needsKey) {
        AssistantMount.greet();
      }
      return engine;
    } catch (error) {
      // The page must keep working without the assistant.
      statusElement.textContent = "The assistant could not load. The catalogue and delivery prices on this page still work.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Replace the runtime's general first chat message with GREETING.
   */
  static greet() {
    const firstBotMessage = document.querySelector("#ns-msgs .ns-msg.bot");
    if (firstBotMessage) {
      firstBotMessage.textContent = AssistantMount.GREETING;
    }
  }
}

// Boot only in a browser. Node tests import this file to check GREETING.
if (typeof window !== "undefined") {
  await AssistantMount.start();
}
