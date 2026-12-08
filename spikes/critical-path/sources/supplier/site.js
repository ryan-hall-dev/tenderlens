// Boots the supplier's own assistant. Kept minimal: the spike only needs it to load
// under the CSP without violations.
const statusElement = document.querySelector("#assistant-status");
try {
  const { boot } = await import("./runtime/index.js");
  await boot("#agent-app", {
    originUrl: new URL("./", import.meta.url).href,
    sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", import.meta.url).href,
  });
  statusElement.textContent = "Assistant connected.";
} catch (error) {
  statusElement.textContent = "The assistant could not load.";
  console.error("Supplier assistant failed to boot", error);
}
