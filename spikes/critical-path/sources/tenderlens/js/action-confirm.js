// Custom engine.onActionConfirm: shows origin, action and the full arguments.
// Built with DOM APIs only (textContent), so it needs no Trusted Types policy.

/**
 * @param {Array<{action: string, description: string, origin: string, effect: string, arguments: object}>} items
 * @returns {Promise<boolean>}
 */
export function confirmActionsWithFullArguments(items) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.id = "action-confirm";
    dialog.setAttribute("aria-labelledby", "action-confirm-title");
    const heading = document.createElement("h2");
    heading.id = "action-confirm-title";
    heading.textContent = "Approve these actions?";
    heading.tabIndex = -1;
    dialog.append(heading);
    for (const item of items) {
      const summary = document.createElement("p");
      summary.className = "action-confirm-summary";
      summary.textContent = `${item.action} on ${item.origin} (${item.effect})`;
      const argumentsBlock = document.createElement("pre");
      argumentsBlock.className = "action-confirm-arguments";
      argumentsBlock.textContent = JSON.stringify(item.arguments, null, 2);
      dialog.append(summary, argumentsBlock);
    }
    const approveButton = document.createElement("button");
    approveButton.id = "action-confirm-approve";
    approveButton.textContent = "Approve & download";
    approveButton.addEventListener("click", () => dialog.close("approve"));
    const cancelButton = document.createElement("button");
    cancelButton.id = "action-confirm-cancel";
    cancelButton.textContent = "Cancel";
    cancelButton.addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "approve");
    });
    dialog.append(approveButton, cancelButton);
    document.body.append(dialog);
    dialog.showModal();
    heading.focus();
  });
}
