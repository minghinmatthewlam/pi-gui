import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedPiHistorySession,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

interface EditorLaunchRecord {
  readonly editorId: string;
  readonly folderPath: string;
}

/** Matches the renderer's platform-resolved file-manager label (English locale). */
const FILE_MANAGER_LABEL =
  process.platform === "darwin"
    ? "Finder"
    : process.platform === "win32"
      ? "File Explorer"
      : "file manager";
const FILE_MANAGER_ENTRY = `Open in ${FILE_MANAGER_LABEL}`;

const STUB_EDITORS = [
  { id: "vscode", label: "VS Code" },
  { id: "trae", label: "Trae" },
];

/**
 * The launch log is the only honest signal here: probing the real machine would
 * make the spec depend on whichever editors the runner happens to have, so the
 * stub catalog is injected through `PI_APP_TEST_EDITORS` and every open (stub or
 * file manager) is recorded instead of spawned.
 */
async function readEditorLaunches(logPath: string): Promise<readonly EditorLaunchRecord[]> {
  try {
    const content = await readFile(logPath, "utf8");
    return content
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as EditorLaunchRecord);
  } catch {
    return [];
  }
}

/** Expands the pi-history panel and returns the row for `folderPath`. */
async function openHistoryRow(window: Page, folderPath: string) {
  const history = window.getByTestId("pi-history");
  await expect(history.locator(".pi-history__count")).toHaveText("1", { timeout: 15_000 });
  await history.locator(".pi-history__toggle").click();
  const row = window
    .getByTestId("pi-history-list")
    .locator(".pi-history__row")
    .filter({ hasText: basename(folderPath) });
  await expect(row).toHaveCount(1);
  return { history, row };
}

test("opens a repo and a pi-history folder in the detected editors", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const workspacePath = await makeWorkspace("editor-open-workspace");
  const historyPath = await makeWorkspace("editor-open-history");
  await seedPiHistorySession(agentDir, historyPath);
  const launchLogPath = join(userDataDir, "editor-launches.jsonl");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: {
      PI_APP_TEST_EDITORS: JSON.stringify(STUB_EDITORS),
      PI_APP_EDITOR_LAUNCH_LOG: launchLogPath,
    },
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Editor target thread");

    // Workspace rows are the repos, so they own the "open with" entries.
    const repoRow = window.locator(".workspace-row").first();
    await repoRow.click({ button: "right" });
    const repoMenu = window.locator(".workspace-menu");
    await expect(repoMenu.getByRole("button", { name: "Open folder" })).toBeVisible();
    await expect(
      repoMenu.getByRole("button", { name: "Open in VS Code", exact: true }),
    ).toBeVisible();
    await expect(
      repoMenu.getByRole("button", { name: "Re-detect editors", exact: true }),
    ).toBeVisible();

    // Portalled to the body (top layer) and placed inside the window, so neither
    // the sidebar's scroll box nor the pane next to it can clip the menu.
    await expect(window.locator("body > .workspace-menu")).toHaveCount(1);
    const viewportHeight = await window.evaluate(() => window.innerHeight);
    const menuBox = await repoMenu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(viewportHeight + 1);

    // The catalog is cached in main, so an editor that appears while the app runs
    // only shows up after the menu's re-detect entry asks for a fresh probe.
    await harness.electronApp.evaluate(() => {
      process.env.PI_APP_TEST_EDITORS = JSON.stringify([
        { id: "vscode", label: "VS Code" },
        { id: "trae", label: "Trae" },
        { id: "zed", label: "Zed" },
      ]);
    });
    await expect(repoMenu.getByRole("button", { name: "Open in Zed", exact: true })).toHaveCount(
      0,
    );
    await repoMenu.getByRole("button", { name: "Re-detect editors", exact: true }).click();
    await expect(repoMenu.getByRole("button", { name: "Open in Zed", exact: true })).toBeVisible();

    await repoMenu.getByRole("button", { name: "Open in Trae", exact: true }).click();
    await expect.poll(async () => readEditorLaunches(launchLogPath)).toEqual([
      { editorId: "trae", folderPath: workspacePath },
    ]);
    await expect(window.locator(".workspace-menu")).toHaveCount(0);

    // Session rows are threads, not repos: no "open with" entries, and nothing
    // gets launched from them.
    const sessionRow = window.locator(".session-row").first();
    await sessionRow.click({ button: "right" });
    const sessionMenu = window.locator(".workspace-menu");
    await expect(sessionMenu.getByRole("button", { name: "Rename thread" })).toBeVisible();
    await expect(sessionMenu.getByRole("button", { name: "Copy session id" })).toBeVisible();
    await expect(sessionMenu.getByRole("button", { name: /^Open in / })).toHaveCount(0);
    await expect(
      sessionMenu.getByRole("button", { name: "Re-detect editors", exact: true }),
    ).toHaveCount(0);
    await expect.poll(async () => readEditorLaunches(launchLogPath)).toHaveLength(1);
    await window.keyboard.press("Escape");
    await expect(sessionMenu).toHaveCount(0);

    // pi-history rows are repos the sidebar does not show yet, so they keep it.
    const { history, row: historyRow } = await openHistoryRow(window, historyPath);
    await historyRow.click({ button: "right" });
    const historyMenu = window.locator(".workspace-menu");
    await expect(
      historyMenu.getByRole("button", { name: "Open in Trae", exact: true }),
    ).toBeVisible();
    await historyMenu.getByRole("button", { name: FILE_MANAGER_ENTRY, exact: true }).click();
    await expect.poll(async () => readEditorLaunches(launchLogPath)).toEqual([
      { editorId: "trae", folderPath: workspacePath },
      { editorId: "file-manager", folderPath: historyPath },
    ]);

    // The row still adds the folder on a plain click; right-click only added the menu.
    await historyRow.locator(".pi-history__item").click();
    await waitForWorkspaceByPath(window, historyPath);
    await expect(history.locator(".pi-history__count")).toHaveText("0");
  } finally {
    await harness.close();
  }
});

test("offers only the file-manager entry when no editor is installed", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const historyPath = await makeWorkspace("editor-open-none");
  await seedPiHistorySession(agentDir, historyPath);
  const launchLogPath = join(userDataDir, "editor-launches.jsonl");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    testMode: "background",
    envOverrides: {
      PI_APP_TEST_EDITORS: JSON.stringify([]),
      PI_APP_EDITOR_LAUNCH_LOG: launchLogPath,
    },
  });

  try {
    const window = await harness.firstWindow();
    const { history, row } = await openHistoryRow(window, historyPath);
    await row.click({ button: "right" });

    const menu = window.locator(".workspace-menu");
    await expect(menu).toContainText("No editors detected");
    await expect(menu.getByRole("button", { name: FILE_MANAGER_ENTRY, exact: true })).toBeVisible();

    await menu.getByRole("button", { name: FILE_MANAGER_ENTRY, exact: true }).click();
    await expect.poll(async () => readEditorLaunches(launchLogPath)).toEqual([
      { editorId: "file-manager", folderPath: historyPath },
    ]);
    // Opening the menu never adds the folder; that stays the plain click's job.
    await expect(history.locator(".pi-history__count")).toHaveText("1");
  } finally {
    await harness.close();
  }
});
