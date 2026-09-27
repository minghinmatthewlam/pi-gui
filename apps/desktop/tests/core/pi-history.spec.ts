import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedPiHistorySession,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("lists folders from pi's history and opens one on demand", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const projectPath = await makeWorkspace("pi-history-project");
  const gonePath = await makeWorkspace("pi-history-gone");
  await seedPiHistorySession(agentDir, projectPath);
  await seedPiHistorySession(agentDir, gonePath);
  // A folder pi once used can be gone by the time the app scans again.
  await rm(gonePath, { recursive: true, force: true });

  const harness = await launchDesktop(userDataDir, { agentDir, testMode: "background" });

  try {
    const window = await harness.firstWindow();
    const history = window.getByTestId("pi-history");
    await expect(history).toBeVisible();

    // Only the folder that still exists is offered.
    await expect(history.locator(".pi-history__count")).toHaveText("1", { timeout: 15_000 });

    await history.locator(".pi-history__toggle").click();
    const list = window.getByTestId("pi-history-list");
    const item = list.locator(".pi-history__item");
    await expect(item).toHaveCount(1);
    await expect(item.locator(".pi-history__item-name")).toHaveText(basename(projectPath));
    await expect(item).toHaveAttribute("title", projectPath);
    await expect(item.locator(".pi-history__item-meta")).toContainText("1 session");

    // Opening it adds a regular, folded workspace group and clears the entry.
    await item.click();
    await waitForWorkspaceByPath(window, projectPath);
    await expect(item).toHaveCount(0);
    await expect(history.locator(".pi-history__count")).toHaveText("0");
    await expect(window.locator(".workspace-row__icon[data-collapsed]")).toHaveCount(1);
  } finally {
    await harness.close();
  }
});

test("does not offer folders that are already in the sidebar", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const workspacePath = await makeWorkspace("pi-history-known");
  await seedPiHistorySession(agentDir, workspacePath);

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    const history = window.getByTestId("pi-history");
    await expect(history.locator(".pi-history__count")).toHaveText("0", { timeout: 15_000 });

    await history.locator(".pi-history__toggle").click();
    await expect(window.getByTestId("pi-history-list")).toContainText("No unopened folders found.");
  } finally {
    await harness.close();
  }
});
