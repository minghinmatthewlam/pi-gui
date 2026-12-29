import { expect, test } from "@playwright/test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedForkSessionFixture,
  seedNamedTextSessionFixture,
  selectSession,
} from "../helpers/electron-app";

test("settings is in the sidebar footer and deleting a chat requires confirmation", async () => {
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspace = await makeWorkspace("delete-chat");
  await seedAgentDir(agentDir);
  const target = await seedForkSessionFixture(agentDir, workspace);
  const other = await seedNamedTextSessionFixture(agentDir, workspace, {
    title: "Chat to keep",
    userText: "Keep this chat.",
    assistantText: "This history must survive.",
  });
  const history = () => readdir(join(agentDir, "sessions"), { recursive: true });
  expect((await history()).some((file) => file.endsWith(`${target.sessionId}.jsonl`))).toBe(true);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await harness.focusWindow();
    let nativeDialogs = 0;
    window.on("dialog", async (dialog) => {
      nativeDialogs++;
      await dialog.dismiss();
    });
    await window.locator(".sidebar__footer").getByRole("button", { name: "Settings" }).click();
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await window.getByRole("button", { name: "Back to app", exact: true }).click();
    await selectSession(window, target.title);

    await window.locator(".project-group__head-main").first().click({ button: "right" });
    await window.getByRole("menuitem", { name: "Delete project and chats", exact: true }).click();
    const projectDialog = window.getByRole("alertdialog", { name: "Delete project and chats" });
    await expect(projectDialog).toBeVisible();
    await window.screenshot({ path: test.info().outputPath("project-delete-reference.png") });
    await projectDialog.getByRole("button", { name: "Cancel", exact: true }).click();

    const menu = window.locator(".session-row--active");
    const deleteAction = window.getByRole("menu").getByRole("menuitem", { name: "Delete chat…" });
    await menu.click({ button: "right" });
    await window.screenshot({ path: test.info().outputPath("delete-chat-menu.png") });
    await deleteAction.click();
    const confirmation = window.getByRole("alertdialog", { name: "Delete chat", exact: true });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole("heading")).toHaveText(`Delete ${target.title}?`);
    const cancel = confirmation.getByRole("button", { name: "Cancel", exact: true });
    const confirm = confirmation.getByRole("button", { name: "Delete chat", exact: true });
    await expect(cancel).toBeFocused();
    await window.keyboard.press("Shift+Tab");
    await expect(confirm).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(cancel).toBeFocused();
    await window.screenshot({ path: test.info().outputPath("delete-chat-dialog.png") });
    await cancel.click();
    await expect(confirmation).toHaveCount(0);
    await expect(menu.locator(".session-row__select")).toBeFocused();
    await expect
      .poll(async () => (await getDesktopState(window)).selectedSessionId)
      .toBe(target.sessionId);

    await menu.click({ button: "right" });
    await deleteAction.click();
    await window.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    expect((await history()).some((file) => file.endsWith(`${target.sessionId}.jsonl`))).toBe(true);

    // The shared action must keep the sidebar subject, even when another chat is open.
    await selectSession(window, other.title);
    await window.locator(`[data-session-id="${target.sessionId}"]`).click({ button: "right" });
    await deleteAction.click();
    await expect(confirmation.getByRole("heading")).toHaveText(`Delete ${target.title}?`);
    await confirm.click();
    await expect(confirmation).toHaveCount(0);
    await expect
      .poll(async () =>
        (await getDesktopState(window)).workspaces.some((entry) =>
          entry.sessions.some((session) => session.id === target.sessionId),
        ),
      )
      .toBe(false);
    expect(nativeDialogs).toBe(0);
    expect((await history()).some((file) => file.endsWith(`${other.sessionId}.jsonl`))).toBe(true);
    expect((await history()).some((file) => file.endsWith(`${target.sessionId}.jsonl`))).toBe(
      false,
    );
  } finally {
    await harness.close();
  }
});

test("chat deletion stays pending and keeps the dialog open on a trash error", async () => {
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspace = await makeWorkspace("delete-chat-error");
  await seedAgentDir(agentDir);
  const target = await seedForkSessionFixture(agentDir, workspace);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await selectSession(page, target.title);
    await harness.electronApp.evaluate(({ shell }) => {
      shell.trashItem = async () => {
        await new Promise<void>((resolve) => {
          (globalThis as { releaseChatTrash?: () => void }).releaseChatTrash = resolve;
        });
        throw new Error("Trash is unavailable");
      };
    });
    await page.locator(".session-row--active").click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Delete chat…" }).click();
    const confirmation = page.getByRole("alertdialog", { name: "Delete chat", exact: true });
    await confirmation.getByRole("button", { name: "Delete chat", exact: true }).click();
    await expect(confirmation).toHaveAttribute("aria-busy", "true");
    await expect(confirmation.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
    await expect(confirmation.getByRole("button", { name: "Working…" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeVisible();
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () => typeof (globalThis as { releaseChatTrash?: () => void }).releaseChatTrash,
        ),
      )
      .toBe("function");
    await harness.electronApp.evaluate(() => {
      (globalThis as { releaseChatTrash?: () => void }).releaseChatTrash?.();
    });
    await expect(confirmation.getByRole("alert")).toContainText("Trash is unavailable");
    const cancel = confirmation.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeEnabled();
    await expect(cancel).toBeFocused();
    await page.screenshot({ path: test.info().outputPath("delete-chat-error.png") });
    await cancel.click();
    await expect(confirmation).toHaveCount(0);
    expect((await getDesktopState(page)).selectedSessionId).toBe(target.sessionId);
    expect(
      (await readdir(join(agentDir, "sessions"), { recursive: true })).some((file) =>
        file.endsWith(`${target.sessionId}.jsonl`),
      ),
    ).toBe(true);
  } finally {
    await harness.close();
  }
});
