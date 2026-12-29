import { expect, type Page } from "@playwright/test";

/** Exercise the same explicit approval surface a user sees; never auto-approve dialogs. */
export async function approveHostCommand(window: Page, command: string) {
  const dialog = window.getByTestId("extension-dialog");
  await expect(dialog).toContainText(command);
  await expect(dialog).toContainText(/sandbox|host/i);
  await dialog.getByTestId("extension-dialog-confirm").click();
  await expect(dialog).toHaveCount(0);
}

export async function chooseAgentPermissionMode(
  window: Page,
  label: "Ask permission" | "Approve for me" | "Full access",
  decision: "accept" | "dismiss" = "accept",
) {
  await window.getByTestId("agent-permission-selector").click();
  const item = window.getByRole("menuitemradio", { name: label, exact: false });
  const selector = window.getByTestId("agent-permission-selector");
  if (label !== "Full access") {
    await item.click();
    await expect(selector).toHaveText(label);
    return;
  }

  await item.click();
  const confirm = window.getByTestId("full-access-confirm");
  const appeared = await confirm
    .waitFor({ state: "visible", timeout: 1500 })
    .then(() => true)
    .catch(() => false);

  if (decision === "dismiss") {
    if (appeared) {
      await expect(confirm).toContainText(/Full access/);
      await confirm.getByTestId("full-access-confirm-cancel").click();
      await expect(confirm).toHaveCount(0);
    }
    await expect(selector).not.toHaveText(label);
    return;
  }

  // The warning appears once per profile; later switches land in the menu directly.
  if (appeared) {
    await confirm.getByTestId("full-access-confirm-enable").click();
  }
  await expect(selector).toHaveText(label);
}

/** Auto mode has no approval dialogs to synchronize on; observe the actual run boundary. */
export async function waitForAutomaticRun(window: Page) {
  const stop = window.getByRole("button", { name: "Stop run", exact: true });
  await expect(stop).toBeVisible();
  await expect(stop).toHaveCount(0, { timeout: 60_000 });
}
