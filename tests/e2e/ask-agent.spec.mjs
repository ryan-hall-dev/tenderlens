// @ts-check
/**
 * The header's "Ask the agent" makes the chat reachable on every screen, a first visit
 * included (the hackathon's Stage 1 check looks for a message box from the first page load):
 * it opens the agent panel as a drawer, focuses the chat box, and the button, Close and Escape
 * close it again, returning focus to the button. With no bid loaded the chat still answers.
 * On a phone the drawer fills the screen and its Close button is on screen. On results the
 * panel is part of the view (happy-path.spec.mjs). The chat asks before an export even with
 * no check to export.
 */

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./support/fixtures.mjs";
import { openTenderLens, waitForAgentIdle } from "./support/tenderlens.mjs";

for (const { deviceName, viewport } of [
  { deviceName: "laptop 1366x700", viewport: { width: 1366, height: 700 } },
  { deviceName: "phone 390x844", viewport: { width: 390, height: 844 } },
]) {
  test(`${deviceName}: first visit, "Ask the agent" opens the chat, which answers with no bid loaded, and closes again`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openTenderLens(page);
    const askAgentButton = page.locator("#ask-agent-button");
    const agentPanel = page.locator("#agent-panel");
    const chatBox = page.locator("#ns-input");
    const closeButton = page.locator("#agent-panel-close-button");

    await expect(page.locator("#view-first-visit")).toBeVisible();
    await expect(askAgentButton).toBeInViewport();
    await expect(askAgentButton).toHaveText("Ask the agent");
    await expect(askAgentButton).toHaveAttribute("aria-controls", "agent-panel");
    await expect(askAgentButton).toHaveAttribute("aria-expanded", "false");
    await expect(agentPanel).toBeHidden();

    await askAgentButton.click();
    await expect(askAgentButton).toHaveAttribute("aria-expanded", "true");
    await expect(agentPanel).toBeVisible();
    await expect(chatBox).toBeFocused();
    await expect(chatBox).toBeInViewport();
    await expect(closeButton).toBeInViewport();
    await expect(page.locator("#view-first-visit")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((violation) => violation.id), "WCAG 2.1 AA axe violations with the chat open").toEqual([]);

    // No bid is loaded: the chat still sends and gets an answer (scripted router, no tool call).
    await chatBox.fill("Repeat your last reply");
    await page.locator("#ns-send").click();
    await waitForAgentIdle(page);
    await expect(page.locator('[data-ns-slot="chat"] .ns-msg.bot').last()).toHaveText("There is no earlier reply.");
    await expect(page.locator("#view-first-visit")).toBeVisible();

    await chatBox.focus();
    await page.keyboard.press("Escape");
    await expect(agentPanel).toBeHidden();
    await expect(askAgentButton).toHaveAttribute("aria-expanded", "false");
    await expect(askAgentButton).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(agentPanel).toBeVisible();
    await expect(chatBox).toBeFocused();
    await closeButton.click();
    await expect(agentPanel).toBeHidden();
    await expect(askAgentButton).toBeFocused();
  });
}

test("the drawer stays open on another view without the panel, and the header button closes it", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await openTenderLens(page);
  const askAgentButton = page.locator("#ask-agent-button");
  const agentPanel = page.locator("#agent-panel");
  await askAgentButton.click();
  await page.locator("#ai-model-button").click();
  await expect(page.locator("#view-settings")).toBeVisible();
  await expect(agentPanel).toBeVisible();
  await expect(agentPanel).toHaveClass(/\bagent-panel--drawer\b/);

  // The header button closes it too.
  await askAgentButton.click();
  await expect(agentPanel).toBeHidden();
  await expect(askAgentButton).toHaveAttribute("aria-expanded", "false");
});

// Regression (hackathon Stage 1, page.asks): export_files is irreversible, so it asks first
// even with no check to export; approved, the action refuses and nothing downloads.
test("first visit: the chat asks before export_files even with no check, and nothing downloads", async ({ page }) => {
  await openTenderLens(page);
  /** @type {string[]} */
  const downloadedFileNames = [];
  page.on("download", (download) => downloadedFileNames.push(download.suggestedFilename()));
  await page.locator("#ask-agent-button").click();
  const dialog = page.locator("#action-confirm");

  await page.locator("#ns-input").fill("export the files");
  await page.locator("#ns-send").click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await waitForAgentIdle(page);
  await expect(page.locator('[data-ns-slot="chat"] .ns-msg.bot').last()).toHaveText("Export finished with status cancelled.");

  await page.locator("#ns-input").fill("export the files");
  await page.locator("#ns-send").click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Approve & download" }).click();
  await waitForAgentIdle(page);
  await expect(dialog).toHaveCount(0);
  expect(downloadedFileNames).toEqual([]);
  await expect(page.locator("#view-first-visit")).toBeVisible();
});
