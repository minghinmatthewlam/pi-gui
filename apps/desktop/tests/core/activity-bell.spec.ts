import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  desktopShortcut,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("the sidebar omits the activity button and tray", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("activity-bell");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const page = await harness.firstWindow();
    await createNamedThread(page, "Activity bell session");
    const bell = page.getByTestId("activity-bell");
    await expect(bell).toHaveCount(0);
    const popover = page.getByTestId("activity-popover");
    await expect(popover).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("activity history records a finished run, survives reopening and clears", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("activity-history");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const page = await harness.firstWindow();
    await createNamedThread(page, "History session");
    const state = await getDesktopState(page);
    if (!state.selectedWorkspaceId || !state.selectedSessionId) {
      throw new Error("Expected a selected session");
    }
    const target = {
      workspaceId: state.selectedWorkspaceId,
      sessionId: state.selectedSessionId,
    };

    // Removing the entry point must not change the existing opt-in storage contract.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await page.getByTestId("activity-history-open").click();
    const dialog = page.getByTestId("activity-history");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("activity-history-enabled").check();
    await expect(dialog.getByTestId("activity-history-empty")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await emitTestSessionEvent(harness, {
      type: "runCompleted",
      sessionRef: target,
      timestamp: new Date().toISOString(),
      runId: "history-run",
      snapshot: {
        ref: target,
        workspace: { workspaceId: target.workspaceId, path: workspacePath },
        title: "Recorded history run",
        status: "idle",
        updatedAt: new Date().toISOString(),
      },
    });

    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.piApp.getActivityHistory())).entries[0]?.title,
      )
      .toBe("Recorded history run");
  } finally {
    await harness.close();
  }
  const reopened = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const page = await reopened.firstWindow();
    const history = await page.evaluate(() => window.piApp.getActivityHistory());
    expect(history.enabled).toBe(true);
    expect(history.entries[0]?.title).toBe("Recorded history run");
    await page.keyboard.press(desktopShortcut(","));
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await page.getByTestId("activity-history-open").click();
    const dialog = page.getByTestId("activity-history");
    await expect(dialog.getByTestId("activity-history-entry").first()).toContainText(
      "Recorded history run",
    );
    await page.screenshot({ path: test.info().outputPath("history-in-settings.png") });
    await dialog.getByTestId("activity-history-entry").first().click();
    await expect(page.getByTestId("settings-surface")).toHaveCount(0);
    await page.keyboard.press(desktopShortcut(","));
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await page.getByTestId("activity-history-open").click();
    await dialog.getByTestId("activity-history-clear").click();
    await expect(dialog.getByTestId("activity-history-empty")).toBeVisible();
    await dialog.getByTestId("activity-history-enabled").uncheck();
    await expect
      .poll(async () => (await page.evaluate(() => window.piApp.getActivityHistory())).enabled)
      .toBe(false);
    await expect(page.getByTestId("activity-bell")).toHaveCount(0);
  } finally {
    await reopened.close();
  }
});
