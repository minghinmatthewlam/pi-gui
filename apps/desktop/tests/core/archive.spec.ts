import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("archives a hovered thread into a restorable sidebar section", async () => {
  const userDataDir = await makeUserDataDir("pi-app-user-data-");
  const workspacePath = await makeWorkspace("archive-sidebar-workspace");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Thread one");
    await createNamedThread(window, "Thread two");
    await expect(window.locator(".chat-header__title")).toHaveText("Thread two");

    const activeRow = window
      .locator(".session-row:not(.session-row--archived)")
      .filter({ hasText: "Thread two" })
      .first();
    const archiveButton = activeRow.getByRole("button", {
      name: /^Archive Thread two(?: in .+)?$/,
      includeHidden: true,
    });
    const timeLabel = activeRow.locator(".session-row__time");

    await expect(archiveButton).toHaveCSS("opacity", "0");
    await expect(timeLabel).toHaveCSS("opacity", "1");

    await activeRow.hover();
    await archiveButton.click();
    await expect(window.locator(".chat-header__title")).toHaveText("Thread one");
    const archivedGroup = window.locator(".archived-thread-group");
    const archivedToggle = archivedGroup.locator(".archived-thread-group__toggle");
    await expect(archivedGroup).toContainText("Archived");
    await expect(archivedToggle).toHaveAttribute("aria-expanded", "false");
    await expect(window.locator(".session-list--archived")).toHaveCount(0);

    await expect
      .poll(async () => {
        const state = await getDesktopState(window);
        return (
          state.workspaces[0]?.sessions.find((session) => session.title === "Thread two")
            ?.archivedAt ?? ""
        );
      })
      .not.toBe("");

    await archivedToggle.click();
    await expect(archivedToggle).toHaveAttribute("aria-expanded", "true");
    await expect(window.locator(".session-list--archived")).toContainText("Thread two");

    const archivedRow = window
      .locator(".session-list--archived .session-row")
      .filter({ hasText: "Thread two" })
      .first();
    const restoreButton = archivedRow.getByRole("button", {
      name: /^Restore Thread two(?: in .+)?$/,
    });
    await archivedRow.hover();
    await restoreButton.click();

    await expect(
      window.locator(".session-row:not(.session-row--archived)").filter({ hasText: "Thread two" }),
    ).toHaveCount(1);
    await expect(window.locator(".archived-thread-group")).toHaveCount(0);

    await expect
      .poll(async () => {
        const state = await getDesktopState(window);
        return (
          state.workspaces[0]?.sessions.find((session) => session.title === "Thread two")
            ?.archivedAt ?? ""
        );
      })
      .toBe("");
  } finally {
    await harness.close();
  }
});
