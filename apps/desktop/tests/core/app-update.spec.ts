import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("the sidebar shows a green update action only while an update exists", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("pi-update-button");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Update session");

    const button = window.getByTestId("app-update-button");
    await expect(button).toHaveCount(0);

    const emit = (state: unknown) =>
      harness.electronApp.evaluate((_electron, next) => {
        (
          globalThis as {
            __PI_APP_TEST_HOOKS?: { emitAppUpdateState(state: unknown): void };
          }
        ).__PI_APP_TEST_HOOKS?.emitAppUpdateState(next);
      }, state);

    await emit({ status: "available", version: "9.9.9" });
    await expect(button).toBeVisible();
    await expect(button).toHaveText("Update");
    await button.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    await window.screenshot({ path: test.info().outputPath("app-update-button.png") });
    expect(await button.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      "rgb(31, 136, 61)",
    );

    await emit({ status: "downloading", version: "9.9.9", percent: 42 });
    await expect(button).toHaveText("42%");
    await expect(button).toBeDisabled();

    await emit({ status: "ready", version: "9.9.9" });
    await expect(button).toHaveText("Restart");
    await button.click();
    const dialog = window.getByTestId("app-update-restart-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("9.9.9");
    await window.screenshot({ path: test.info().outputPath("app-update-restart.png") });
    await dialog.getByTestId("app-update-restart-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeVisible();

    await emit({ status: "idle" });
    await expect(button).toHaveCount(0);
  } finally {
    await harness.close();
  }
});
