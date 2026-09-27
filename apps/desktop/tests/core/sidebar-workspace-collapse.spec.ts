import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("collapses workspace groups by default and restores them after restart", async () => {
  test.setTimeout(150_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("sidebar-collapse-workspace");
  const otherPath = await makeWorkspace("sidebar-collapse-other");
  let workspaceId = "";

  let harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath, otherPath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    const workspace = await waitForWorkspaceByPath(window, workspacePath);
    const other = await waitForWorkspaceByPath(window, otherPath);
    workspaceId = workspace.id;
    expect(other.id).not.toBe(workspaceId);

    // Nothing stored yet: every group starts folded and renders no session rows.
    await expect(window.locator(".session-list")).toHaveCount(0);
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(2);
    expect((await getDesktopState(window)).collapsedWorkspaces).toEqual({});

    // Creating a thread reveals its group, so the new row is never hidden.
    await createNamedThread(window, "Collapse thread", { workspaceName: basename(workspacePath) });
    await expect(window.locator(".session-list > .session-row")).toHaveCount(1);
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(1);
    await expect
      .poll(async () => (await getDesktopState(window)).collapsedWorkspaces)
      .toEqual({ [workspaceId]: false });
  } finally {
    await harness.close();
  }

  // Reopening restores the expanded group from ui-state.json.
  harness = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await expect(window.locator(".session-list > .session-row")).toHaveCount(1);
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(1);

    // Collapsing the group again is persisted as well.
    await window.locator(".workspace-row__select", { hasText: basename(workspacePath) }).click();
    await expect(window.locator(".session-list")).toHaveCount(0);
    await expect
      .poll(async () => (await getDesktopState(window)).collapsedWorkspaces)
      .toEqual({ [workspaceId]: true });
  } finally {
    await harness.close();
  }

  const uiStateText = await readFile(join(userDataDir, "ui-state.json"), "utf8");
  const persisted = JSON.parse(uiStateText) as { collapsedWorkspaces?: Record<string, boolean> };
  expect(persisted.collapsedWorkspaces).toEqual({ [workspaceId]: true });

  harness = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await expect(window.locator(".session-list")).toHaveCount(0);
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(2);
  } finally {
    await harness.close();
  }
});

test("folds and unfolds workspace groups without moving the selection", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("sidebar-browse-workspace");
  const emptyPath = await makeWorkspace("sidebar-browse-empty");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath, emptyPath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    const workspace = await waitForWorkspaceByPath(window, workspacePath);
    const empty = await waitForWorkspaceByPath(window, emptyPath);

    await createNamedThread(window, "Browsed thread", {
      workspaceName: basename(workspacePath),
    });
    await expect(window.locator(".topbar__session")).toHaveText("Browsed thread");
    // Only the empty workspace is still folded.
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(1);

    // Browsing is not navigation: unfolding a group keeps the open thread.
    const emptyRow = window.locator(".workspace-row__select", { hasText: empty.name });
    await emptyRow.click();
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(0);
    await expect(window.locator(".topbar__workspace")).toHaveText(workspace.name);
    await expect(window.locator(".topbar__session")).toHaveText("Browsed thread");
    expect((await getDesktopState(window)).selectedWorkspaceId).toBe(workspace.id);
    expect((await getDesktopState(window)).selectedSessionId).not.toBe("");

    // Folding it back is equally silent, even for a workspace with no sessions.
    await emptyRow.click();
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(1);
    await expect(window.locator(".topbar__session")).toHaveText("Browsed thread");
    expect((await getDesktopState(window)).selectedWorkspaceId).toBe(workspace.id);
  } finally {
    await harness.close();
  }
});
