import { expect, test } from "@playwright/test";
import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import {
  createSessionViaIpc,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import { sessionFilePathFromCatalog } from "../helpers/session-file";

test("project header exposes context actions", async () => {
  const workspace = await makeWorkspace("project-actions");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await waitForWorkspaceByPath(page, workspace);
    await page.locator(".project-group__head-main").first().click({ button: "right" });
    await expect(page.getByRole("menu", { name: "Project actions" })).toBeVisible();
    for (const name of [
      "Pin project",
      "Rename project",
      process.platform === "win32" ? "Open in Explorer" : "Open in file manager",
      "Delete project and chats",
    ])
      await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "Project actions" })).toHaveCount(0);
    await page.locator(".project-group__head-main").first().press("Shift+F10");
    await expect(page.getByRole("menu", { name: "Project actions" })).toBeVisible();
  } finally {
    await harness.close();
  }
});

test("project actions persist, target the folder, cancel deletion and remove only their chats", async () => {
  test.setTimeout(120_000);
  const profile = await makeUserDataDir();
  const folder = await makeWorkspace("z-project-actions");
  const other = await makeWorkspace("a-unrelated-project");
  await writeFile(join(folder, "keep.txt"), "Project source must survive.\n");
  let harness = await launchDesktop(profile, {
    initialWorkspaces: [folder, other],
    testMode: "foreground",
  });
  try {
    let page = await harness.firstWindow();
    await waitForWorkspaceByPath(page, folder);
    let state = await getDesktopState(page);
    const ws = state.workspaces.find((entry) => entry.path === folder)!;
    const otherWs = state.workspaces.find((entry) => entry.path === other)!;
    const project = state.projects.find((entry) => entry.folderPaths.includes(folder))!;
    await createSessionViaIpc(page, ws.id, "Project chat");
    await createSessionViaIpc(page, ws.id, "Archived project chat");
    state = await getDesktopState(page);
    const archived = state.workspaces
      .find((w) => w.id === ws.id)!
      .sessions.find((s) => s.title === "Archived project chat")!;
    await page.evaluate((target) => window.piApp!.archiveSession(target), {
      workspaceId: ws.id,
      sessionId: archived.id,
    });
    await createSessionViaIpc(page, otherWs.id, "Unrelated chat");
    const targetGroup = () => page.locator(`.project-group[data-project-id="${project.id}"]`);
    const openMenu = async () => {
      await targetGroup().locator(".project-group__head-main").click({ button: "right" });
      await expect(page.getByRole("menu", { name: "Project actions" })).toBeVisible();
    };
    await openMenu();
    await page.getByRole("menuitem", { name: "Pin project", exact: true }).click();
    await expect(page.locator(".project-group").first()).toHaveAttribute(
      "data-project-id",
      project.id,
    );
    await openMenu();
    await page.getByRole("menuitem", { name: "Rename project", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename project" });
    await rename.getByRole("textbox", { name: "Project name" }).fill("Renamed project");
    await rename.getByRole("button", { name: "Save", exact: true }).click();
    await expect(targetGroup().locator(".project-group__name")).toHaveText("Renamed project");
    await harness.electronApp.evaluate(({ shell }) => {
      shell.openPath = async (path) => {
        (globalThis as { openedProjectFolder?: string }).openedProjectFolder = path;
        return "";
      };
    });
    await openMenu();
    await page.screenshot({ path: test.info().outputPath("project-menu.png") });
    await page.getByRole("menuitem", { name: /Open in (Explorer|file manager)/ }).click();
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () => (globalThis as { openedProjectFolder?: string }).openedProjectFolder,
        ),
      )
      .toBe(folder);
    await openMenu();
    await page.getByRole("menuitem", { name: "Delete project and chats", exact: true }).click();
    const confirmation = () => page.getByRole("alertdialog", { name: "Delete project and chats" });
    await expect(confirmation().getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await confirmation().getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(targetGroup()).toBeVisible();
    expect(
      (await getDesktopState(page)).workspaces.find((w) => w.id === ws.id)!.sessions,
    ).toHaveLength(2);
    await harness.close();
    harness = await launchDesktop(profile, { testMode: "foreground" });
    page = await harness.firstWindow();
    await expect(page.locator(".project-group").first()).toHaveAttribute(
      "data-project-id",
      project.id,
    );
    await expect(targetGroup().locator(".project-group__name")).toHaveText("Renamed project");
    await openMenu();
    await expect(page.getByRole("menuitem", { name: "Unpin project", exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: "Unpin project", exact: true }).click();
    await expect(page.locator(".project-group").first()).not.toHaveAttribute(
      "data-project-id",
      project.id,
    );
    // Creating over an already-covered folder renames the existing project
    // (one project per folder) instead of stacking a duplicate group.
    const renamed = await page.evaluate(
      (path) =>
        window.piApp!.createProject({ name: "Shared folder duplicate", folderPaths: [path] }),
      folder,
    );
    const normalize = (value: string) => value.replaceAll("\\", "/").toLowerCase();
    const covering = renamed.projects.filter((entry) =>
      entry.folderPaths.some((entryPath) => normalize(entryPath) === normalize(folder)),
    );
    expect(covering).toHaveLength(1);
    expect(covering[0]!.id).toBe(project.id);
    expect(covering[0]!.name).toBe("Shared folder duplicate");
    state = await getDesktopState(page);
    expect(state.workspaces.find((w) => w.id === ws.id)!.sessions).toHaveLength(2);
    const current = state.workspaces
      .find((w) => w.id === ws.id)!
      .sessions.find((s) => !s.archivedAt)!;
    const historyFiles = await Promise.all(
      state.workspaces
        .find((w) => w.id === ws.id)!
        .sessions.map((session) =>
          sessionFilePathFromCatalog(profile, { workspaceId: ws.id, sessionId: session.id }),
        ),
    );
    const timestamp = new Date().toISOString();
    const sessionRef = { workspaceId: ws.id, sessionId: current.id };
    await page.evaluate((target) => window.piApp!.selectSession(target), sessionRef);
    const snapshot = {
      ref: sessionRef,
      workspace: { workspaceId: ws.id, path: folder, displayName: ws.name },
      title: current.title,
      updatedAt: timestamp,
    };
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp,
      snapshot: { ...snapshot, status: "running", runningRunId: "guard-test" },
    });
    await openMenu();
    await page.getByRole("menuitem", { name: "Delete project and chats", exact: true }).click();
    await confirmation()
      .getByRole("button", { name: "Delete project and chats", exact: true })
      .click();
    await expect(confirmation().getByRole("alert")).toContainText("Stop the project's chats");
    for (const file of historyFiles) await access(file);
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp,
      snapshot: { ...snapshot, status: "idle" },
    });
    await confirmation()
      .getByRole("button", { name: "Delete project and chats", exact: true })
      .click();
    await expect(targetGroup()).toHaveCount(0);
    expect((await getDesktopState(page)).selectedWorkspaceId).not.toBe(ws.id);
    expect(await readFile(join(folder, "keep.txt"), "utf8")).toBe("Project source must survive.\n");
    for (const file of historyFiles) await expect(access(file)).rejects.toThrow();
    expect(
      (await getDesktopState(page)).workspaces
        .find((w) => w.id === otherWs.id)
        ?.sessions.some((s) => s.title === "Unrelated chat"),
    ).toBe(true);
    await harness.close();
    harness = await launchDesktop(profile, { testMode: "foreground" });
    page = await harness.firstWindow();
    await expect(targetGroup()).toHaveCount(0);
    expect((await getDesktopState(page)).projects.some((p) => p.id === project.id)).toBe(false);
  } finally {
    await harness.close();
  }
});
