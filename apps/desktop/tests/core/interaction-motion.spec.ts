import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { desktopIpc } from "../../contracts/ipc";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
  seedToolResultTreeSessionFixture,
  initGitRepo,
  commitAllInGitRepo,
  selectSidePanel,
  waitForTimelineLayout,
  pasteTinyPng,
} from "../helpers/electron-app";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`interaction feedback and motion respect ${reducedMotion}`, async () => {
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeWorkspace("interaction-motion");
    await seedAgentDir(agentDir);
    const target = await seedNamedTextSessionFixture(agentDir, workspace, {
      title: "Motion sample",
      userText: "Show a small example.",
      assistantText: "```js\nconsole.log('motion sample');\n```",
    });
    const harness = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      testMode: "foreground",
    });
    try {
      const page = await harness.firstWindow();
      await page.emulateMedia({ reducedMotion });
      await harness.focusWindow();
      await selectSession(page, target.title);
      const searchRow = page.locator(`[data-session-id="${target.sessionId}"]`);
      const search = page.getByRole("searchbox", { name: "Search threads", exact: true });
      await search.fill("Motion sample");
      await expect(searchRow).toBeVisible();
      await expect(search).toBeFocused();
      const searchFocus = await search.evaluate((element) => ({
        inputOutline: getComputedStyle(element).outlineStyle,
        inputShadow: getComputedStyle(element).boxShadow,
        fieldShadow: getComputedStyle(element.parentElement!).boxShadow,
      }));
      expect(searchFocus.inputOutline).toBe("none");
      expect(searchFocus.inputShadow).toBe("none");
      expect(searchFocus.fieldShadow).not.toBe("none");
      await search.fill("no-such-thread");
      await expect(page.getByTestId("sidebar-thread-search-empty")).toBeVisible();
      await page.getByRole("button", { name: "Reset search", exact: true }).click();
      await expect(searchRow).toBeVisible();
      await page.getByTestId("sidebar-filter-pinned").click();
      await expect(page.getByTestId("sidebar-thread-search-empty")).toBeVisible();
      await page.getByRole("button", { name: "Reset search", exact: true }).click();
      await expect(searchRow).toBeVisible();
      await expect(page.getByTestId("code-language")).toHaveText("js");
      const wrap = page.getByTestId("code-wrap-toggle");
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".message-code pre")).toHaveClass(/message-code__pre--wrap/);
      const copy = page.getByRole("button", { name: "Copy code", exact: true });
      await copy.click();
      await expect(copy).toHaveAttribute("data-copy-state", "copied");
      expect(await harness.electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(
        "console.log('motion sample');",
      );

      await page.locator(".session-row--active").click({ button: "right" });
      const menu = page.getByRole("menu");
      const animation = await menu.evaluate((element) => getComputedStyle(element).animationName);
      expect(animation).toContain("menu");
      if (reducedMotion === "reduce") {
        const duration = await menu.evaluate(
          (element) => getComputedStyle(element).animationDuration,
        );
        expect(parseFloat(duration)).toBeLessThan(0.01);
      }
      await menu.getByRole("menuitem", { name: "Delete chat…", exact: true }).click();
      const modal = page.getByRole("alertdialog", { name: "Delete chat", exact: true });
      await expect(modal.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
      await modal.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(modal).toHaveCount(0);
      expect((await getDesktopState(page)).selectedSessionId).toBe(target.sessionId);

      const row = page.locator(`[data-session-id="${target.sessionId}"]`);
      const group = page.locator(".project-group__head-main").first();
      await group.click();
      await expect(row).toBeHidden();
      await group.click();
      await expect(row).toBeVisible();
      await row.hover();
      await row.getByRole("button", { name: /^Pin / }).click();
      await expect(row.getByRole("button", { name: /^Unpin / })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await row.hover();
      await row.getByRole("button", { name: /^Archive / }).click();
      await expect(row).toHaveCount(0);
      await page.getByRole("button", { name: /Archived/ }).click();
      await expect(page.locator(".session-list--archived")).toBeVisible();

      await page.locator(".sidebar__footer").getByRole("button", { name: "Settings" }).click();
      const scope = page.getByRole("button", { name: "Per repo", exact: true });
      await scope.click();
      await expect(page.getByTestId("action-feedback")).toContainText("Changes saved");
      await expect(scope).toHaveAttribute("aria-pressed", "true");
      await page.screenshot({ path: test.info().outputPath(`settings-${reducedMotion}.png`) });
    } finally {
      await harness.close();
    }
  });
}

test("tool disclosure, attachments, files, review and resizing keep their user flows", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("interaction-workbench");
  await initGitRepo(workspace);
  await writeFile(join(workspace, "sample.ts"), "export const ready = false;\n");
  await commitAllInGitRepo(workspace, "Initial sample");
  await writeFile(join(workspace, "sample.ts"), "export const ready = true;\n");
  await seedAgentDir(agentDir);
  const target = await seedToolResultTreeSessionFixture(agentDir, workspace);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await selectSession(page, target.title);
    await waitForTimelineLayout(page);
    const tool = page.locator(".timeline-tool").first();
    const toggle = tool.locator(".timeline-tool__header");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const copy = tool.getByRole("button", { name: "Copy", exact: true });
    await copy.click();
    await expect(copy).toHaveAttribute("data-copy-state", "copied");
    await page.screenshot({ path: test.info().outputPath("tool-disclosure.png") });
    await toggle.click();
    await expect(tool.locator(".timeline-tool__body")).toHaveCount(0);
    const composer = page.getByTestId("composer");
    await composer.fill("Keep this draft while opening files");
    await pasteTinyPng(page, "motion.png");
    await expect(page.locator(".composer-attachment")).toBeVisible();
    await expect(composer).toHaveValue("Keep this draft while opening files");
    await selectSidePanel(page, "Files");
    const filter = page.getByTestId("file-workbench-filter");
    await filter.fill("no-such-file");
    await page.getByRole("button", { name: "Clear filter", exact: true }).click();
    await expect(filter).toHaveValue("");
    await page.locator('.file-workbench__tree-row--file[data-file-path="sample.ts"]').click();
    await expect(page.getByTestId("file-workbench-preview")).toContainText("ready = true");
    const workbench = page.getByTestId("workbench");
    const before = await workbench.boundingBox();
    const handle = page.locator(".workbench__resize-handle");
    const rect = await handle.boundingBox();
    expect(before).not.toBeNull();
    expect(rect).not.toBeNull();
    await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + 80);
    await page.mouse.down();
    await expect(handle).toHaveAttribute("data-resizing", "true");
    await page.mouse.move(rect!.x - 40, rect!.y + 80, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => (await workbench.boundingBox())!.width)
      .toBeGreaterThan(before!.width);
    await selectSidePanel(page, "Review");
    await page
      .locator('.diff-panel__file[data-file-path="sample.ts"] .diff-panel__file-name')
      .click();
    await expect(page.locator(".diff-line--added")).toContainText("ready = true");
    await expect(page.locator(".diff-line--removed")).toContainText("ready = false");
    await page.screenshot({ path: test.info().outputPath("review-and-composer.png") });
  } finally {
    await harness.close();
  }
});

test("copy and settings failures never report a successful action", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("interaction-errors");
  await seedAgentDir(agentDir);
  const target = await seedNamedTextSessionFixture(agentDir, workspace, {
    title: "Error feedback",
    userText: "Example",
    assistantText: "```js\n1 + 1\n```",
  });
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await selectSession(page, target.title);
    // Deterministic failure at the clipboard boundary; the action is still a UI click.
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("Clipboard denied"));
    });
    const copy = page.getByRole("button", { name: "Copy code", exact: true });
    await copy.click();
    await expect(copy).toHaveAttribute("data-copy-state", "error");
    await expect(copy).toHaveAttribute("title", "Could not copy");
    await harness.electronApp.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => {
        throw new Error("Save denied");
      });
    }, desktopIpc.setModelSettingsScopeMode);
    await page.locator(".sidebar__footer").getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Per repo", exact: true }).click();
    await expect(page.getByTestId("action-feedback")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("action-feedback")).toContainText("Could not save");
    await expect(page.getByTestId("action-feedback")).not.toContainText("Changes saved");
  } finally {
    await harness.close();
  }
});
