import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("switching to full access uses the in-app confirmation", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("pi-full-access-dialog");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Full access session");
    const selector = window.getByTestId("agent-permission-selector");
    const previous = (await selector.textContent()) ?? "";

    await selector.click();
    await window.getByRole("menuitemradio", { name: /Full access/ }).click();
    const dialog = window.getByTestId("full-access-confirm");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Full access");
    await dialog.locator(".full-access-confirm__card").evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    await window.screenshot({ path: test.info().outputPath("full-access-confirm.png") });

    await window.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(selector).toHaveText(previous);

    await selector.click();
    await window.getByRole("menuitemradio", { name: /Full access/ }).click();
    await dialog.getByTestId("full-access-confirm-enable").click();
    await expect(dialog).toHaveCount(0);
    await expect(selector).toHaveText("Full access");
  } finally {
    await harness.close();
  }
});
