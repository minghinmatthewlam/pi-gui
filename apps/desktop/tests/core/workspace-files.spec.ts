import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  selectSidePanel,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
} from "../helpers/electron-app";

async function expectConversationFileExplorerSplit(window: Page): Promise<void> {
  const conversation = window.locator(".canvas--thread");
  const editor = window.getByTestId("file-editor");
  const explorer = window.getByTestId("file-explorer");
  await expect(conversation).toBeVisible();
  await expect(editor).toBeVisible();
  await expect(explorer).toBeVisible();

  const conversationBox = await conversation.boundingBox();
  const editorBox = await editor.boundingBox();
  const explorerBox = await explorer.boundingBox();
  expect(conversationBox).not.toBeNull();
  expect(editorBox).not.toBeNull();
  expect(explorerBox).not.toBeNull();
  if (!conversationBox || !editorBox || !explorerBox) {
    throw new Error("Expected conversation, editor, and explorer boxes");
  }

  expect(conversationBox.x + conversationBox.width).toBeLessThanOrEqual(explorerBox.x + 2);
  expect(explorerBox.x + explorerBox.width).toBeLessThanOrEqual(editorBox.x + 2);
  expect(Math.abs(editorBox.y - explorerBox.y)).toBeLessThan(8);
  await expect(window.locator(".diff-panel")).toHaveCount(0);
}

test("Files workbench keeps the tree left, restores panes, and reveals files from context menus", async ({}, testInfo) => {
  test.setTimeout(45_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("plain-files-workspace");
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await writeFile(join(workspacePath, "src", "app.ts"), "export const ready = true;\n", "utf8");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Plain folder files");
    await selectSidePanel(window, "Files");

    const workbench = window.getByTestId("file-workbench");
    await expect(workbench).toBeVisible();
    await expect(window.locator(".diff-panel")).toHaveCount(0);
    await expect(window.getByTestId("file-workbench-filter")).toHaveAttribute(
      "placeholder",
      "Filter files…",
    );
    await expectConversationFileExplorerSplit(window);

    const tree = window.getByTestId("file-workbench-tree");
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="README.md"]'),
    ).toBeVisible();
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="src/app.ts"]'),
    ).toHaveCount(0);

    await tree.locator(".file-workbench__tree-row--dir", { hasText: "src" }).click();
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="src/app.ts"]'),
    ).toBeVisible();
    const explorer = window.getByTestId("file-explorer");
    const editor = window.getByTestId("file-editor");
    await tree.locator('[data-file-path="src/app.ts"]').click();
    await expect(editor.getByTestId("file-workbench-preview")).toContainText("export const ready");
    await workbench.getByRole("button", { name: "Hide file tree", exact: true }).click();
    await expect(explorer).toBeHidden();
    await expect(editor).toBeVisible();
    await expect(workbench.getByRole("button", { name: "Hide code", exact: true })).toBeDisabled();
    await workbench.getByRole("button", { name: "Show file tree", exact: true }).click();
    await expect(explorer).toBeVisible();
    await workbench.getByRole("button", { name: "Hide code", exact: true }).click();
    await expect(editor).toBeHidden();
    await window.screenshot({ path: testInfo.outputPath("files-tree-only.png") });
    await expect(
      workbench.getByRole("button", { name: "Hide file tree", exact: true }),
    ).toBeDisabled();
    await workbench.getByRole("button", { name: "Show code", exact: true }).click();
    await expect(editor).toBeVisible();
    await workbench.getByRole("button", { name: "Hide code", exact: true }).click();
    await expect(editor).toBeHidden();
    await tree.locator('[data-file-path="src/app.ts"]').click();
    await expect(editor).toBeVisible();
    await expect(editor.getByTestId("file-workbench-preview")).toContainText("export const ready");
    await expectConversationFileExplorerSplit(window);
    await expect(editor.getByRole("button", { name: "Show in Explorer" })).toHaveCount(0);
    // Stub only the native file manager launch; exercise renderer → preload → main.
    await harness.electronApp.evaluate(({ shell }) => {
      (globalThis as typeof globalThis & { revealedFiles: string[] }).revealedFiles = [];
      shell.showItemInFolder = (path) => {
        (globalThis as typeof globalThis & { revealedFiles: string[] }).revealedFiles.push(path);
      };
    });
    for (const target of [
      tree.locator('[data-file-path="src/app.ts"]'),
      editor.getByTestId("file-workbench-tab"),
    ]) {
      await target.click({ button: "right" });
      const menu = window.getByRole("menu", { name: "File actions" });
      await expect(menu.getByRole("menuitem")).toHaveCount(1);
      await menu.getByRole("menuitem", { name: "Show in Explorer" }).click();
      await expect(menu).toHaveCount(0);
    }
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () => (globalThis as typeof globalThis & { revealedFiles: string[] }).revealedFiles,
        ),
      )
      .toEqual([join(workspacePath, "src", "app.ts"), join(workspacePath, "src", "app.ts")]);
    await editor.getByTestId("file-workbench-tab").click({ button: "right" });
    await window.keyboard.press("Escape");
    await expect(window.getByRole("menu", { name: "File actions" })).toHaveCount(0);
    await window.screenshot({ path: testInfo.outputPath("files-split.png") });
    // Reveal errors stay separate from the loaded file, as on the previous toolbar.
    await harness.electronApp.evaluate(({ shell }) => {
      shell.showItemInFolder = () => {
        throw new Error("File manager unavailable");
      };
    });
    const activeTab = editor.locator(".file-editor__tab-button");
    await activeTab.focus();
    await window.keyboard.press("Shift+F10");
    await window.getByRole("menuitem", { name: "Show in Explorer" }).click();
    await expect(workbench.getByRole("alert")).toContainText("File manager unavailable");
    await expect(editor.getByTestId("file-workbench-preview")).toContainText("export const ready");
    await window.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() =>
        workbench
          .locator(".file-workbench--split")
          .evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration)),
      )
      .toBeLessThan(0.001);
    await tree.locator('.file-workbench__tree-row--file[data-file-path="src/app.ts"]').click();

    await expect(editor.getByTestId("file-workbench-tab")).toContainText("app.ts");
    await expect(editor.getByTestId("file-editor-breadcrumb")).toContainText("src");
    await expect(editor.getByTestId("file-workbench-preview")).toContainText("export const ready");
    await expect(
      window.getByTestId("file-explorer").getByTestId("file-workbench-preview"),
    ).toHaveCount(0);

    await window.getByTestId("file-workbench-filter").fill("app.ts");
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="README.md"]'),
    ).toHaveCount(0);
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="src/app.ts"]'),
    ).toBeVisible();
  } finally {
    await harness.close();
  }
});

test("Files keeps deep tree selections and linked source lines in view", async ({}, testInfo) => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("deep-files");
  await mkdir(join(workspace, "nested"));
  await Promise.all(
    Array.from({ length: 60 }, (_, index) =>
      writeFile(
        join(workspace, "nested", `file-${String(index).padStart(2, "0")}.ts`),
        Array.from({ length: 250 }, (_, line) => `// source line ${line + 1}`).join("\n"),
      ),
    ),
  );
  await seedAgentDir(agentDir, { withOpenAiAuth: false });
  await seedNamedTextSessionFixture(agentDir, workspace, {
    title: "Deep files",
    userText: "Inspect the last file",
    assistantText: "See nested/file-59.ts:220.",
  });
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await selectSession(page, "Deep files");
    await page
      .locator(".timeline-item--assistant")
      .getByRole("button", { name: "nested/file-59.ts:220", exact: true })
      .click();
    const row = page.locator('[data-file-path="nested/file-59.ts"].file-workbench__tree-row');
    const marked = page.getByTestId("file-line-mark");
    await expect(marked).toContainText("source line 220");
    for (const [inner, outer] of [
      [row, page.getByTestId("file-workbench-tree")],
      [marked, page.locator(".file-editor__body")],
    ]) {
      await expect
        .poll(async () => {
          const item = await inner.boundingBox();
          const container = await outer.boundingBox();
          return Boolean(
            item &&
            container &&
            item.y >= container.y - 2 &&
            item.y + item.height <= container.y + container.height + 2,
          );
        })
        .toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath("files-deep-link.png") });
  } finally {
    await harness.close();
  }
});

test("Files explorer drops the previous workspace tree after a folder switch", async () => {
  test.setTimeout(45_000);
  const userDataDir = await makeUserDataDir();
  const alphaPath = await makeWorkspace("alpha-files-workspace");
  const bravoPath = await makeWorkspace("bravo-files-workspace");
  await writeFile(join(alphaPath, "alpha-only.md"), "# alpha\n", "utf8");
  await writeFile(join(bravoPath, "bravo-only.md"), "# bravo\n", "utf8");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [alphaPath, bravoPath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Alpha files", { workspaceName: "alpha-files-workspace" });
    await createNamedThread(window, "Bravo files", { workspaceName: "bravo-files-workspace" });
    await window.locator(".session-row__select", { hasText: "Alpha files" }).click();
    await selectSidePanel(window, "Files");
    const tree = window.getByTestId("file-workbench-tree");
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="alpha-only.md"]'),
    ).toBeVisible();
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="bravo-only.md"]'),
    ).toHaveCount(0);

    await window.locator(".session-row__select", { hasText: "Bravo files" }).click();
    const workbench = window.getByTestId("file-workbench");
    if ((await workbench.count()) === 0) {
      await selectSidePanel(window, "Files");
    }
    await expect(workbench).toBeVisible();
    await expect(
      workbench.locator('.file-workbench__tree-row--file[data-file-path="bravo-only.md"]'),
    ).toBeVisible();
    await expect(
      workbench.locator('.file-workbench__tree-row--file[data-file-path="alpha-only.md"]'),
    ).toHaveCount(0);
  } finally {
    await harness.close();
  }
});
