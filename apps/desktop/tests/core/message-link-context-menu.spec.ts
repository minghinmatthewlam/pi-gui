import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
} from "../helpers/electron-app";

const TITLE = "Message link context menu";

async function openHarness() {
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("message-link-menu");
  await mkdir(join(workspacePath, "docs"), { recursive: true });
  await writeFile(join(workspacePath, "docs", "guide.md"), "# Guide\n", "utf8");
  await seedAgentDir(agentDir);
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: TITLE,
    userText: "Show the links",
    assistantText:
      "See `docs/guide.md:1`, folder `docs/`, [Docs](https://example.com/docs), and [Mail](mailto:team@example.com).",
  });
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
  });
  return { harness, workspacePath };
}

test("file and folder links offer copy and reveal in Explorer", async () => {
  test.setTimeout(90_000);
  const { harness, workspacePath } = await openHarness();
  try {
    await harness.electronApp.evaluate(({ shell }) => {
      const globals = globalThis as typeof globalThis & {
        revealedFiles: string[];
        openedFolders: string[];
      };
      globals.revealedFiles = [];
      globals.openedFolders = [];
      shell.showItemInFolder = (path: string) => {
        globals.revealedFiles.push(path);
      };
      shell.openPath = async (path: string) => {
        globals.openedFolders.push(path);
        return "";
      };
    });
    const window = await harness.firstWindow();
    await selectSession(window, TITLE);
    const assistant = window.locator(".timeline-item--assistant");

    const fileLink = assistant.getByRole("button", { name: "docs/guide.md:1", exact: true });
    await fileLink.click({ button: "right" });
    const menu = window.getByRole("menu", { name: "Link actions" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText(["Copy", "Show in Explorer"]);
    await expect(menu.locator(".workspace-menu__label")).toHaveCount(2);
    await menu.screenshot({ path: test.info().outputPath("message-link-menu-file.png") });
    await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect
      .poll(() => harness.electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe("docs/guide.md");
    await expect(window.getByTestId("action-feedback")).toContainText("Copied");

    await fileLink.click({ button: "right" });
    await window
      .getByRole("menu", { name: "Link actions" })
      .getByRole("menuitem", { name: "Show in Explorer" })
      .click();
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () => (globalThis as typeof globalThis & { revealedFiles: string[] }).revealedFiles,
        ),
      )
      .toEqual([join(workspacePath, "docs", "guide.md")]);

    const folderLink = assistant.getByRole("button", { name: "docs/", exact: true });
    await folderLink.click({ button: "right" });
    const folderMenu = window.getByRole("menu", { name: "Link actions" });
    await expect(folderMenu.getByRole("menuitem")).toHaveText(["Copy", "Show in Explorer"]);
    await folderMenu.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect
      .poll(() => harness.electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe("docs");
    await folderLink.click({ button: "right" });
    await window
      .getByRole("menu", { name: "Link actions" })
      .getByRole("menuitem", { name: "Show in Explorer" })
      .click();
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () => (globalThis as typeof globalThis & { openedFolders: string[] }).openedFolders,
        ),
      )
      .toEqual([join(workspacePath, "docs")]);

    // Shift+F10 opens the same menu from the keyboard, positioned inside the viewport.
    await fileLink.focus();
    await window.keyboard.press("Shift+F10");
    const keyboardMenu = window.getByRole("menu", { name: "Link actions" });
    await expect(keyboardMenu).toBeVisible();
    await expect(keyboardMenu.getByRole("menuitem")).toHaveText(["Copy", "Show in Explorer"]);
    await window.keyboard.press("Escape");
    await expect(keyboardMenu).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("web links offer copy link and open link; mail links offer copy link only", async () => {
  test.setTimeout(90_000);
  const { harness } = await openHarness();
  try {
    await harness.electronApp.evaluate(({ shell }) => {
      const globals = globalThis as typeof globalThis & { openedUrls: string[] };
      globals.openedUrls = [];
      shell.openExternal = async (url: string) => {
        globals.openedUrls.push(url);
      };
    });
    const window = await harness.firstWindow();
    await selectSession(window, TITLE);
    const link = window.locator(".timeline-item--assistant").getByRole("link", {
      name: "Docs",
      exact: true,
    });
    await link.click({ button: "right" });
    const menu = window.getByRole("menu", { name: "Link actions" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Copy link", "Open link"]);
    await menu.screenshot({ path: test.info().outputPath("message-link-menu-web.png") });
    await menu.getByRole("menuitem", { name: "Copy link" }).click();
    await expect
      .poll(() => harness.electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe("https://example.com/docs");
    await expect(window.getByTestId("action-feedback")).toContainText("Link copied");

    await link.click({ button: "right" });
    await window
      .getByRole("menu", { name: "Link actions" })
      .getByRole("menuitem", { name: "Open link" })
      .click();
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () => (globalThis as typeof globalThis & { openedUrls: string[] }).openedUrls,
        ),
      )
      .toEqual(["https://example.com/docs"]);

    const mail = window.locator(".timeline-item--assistant").getByRole("link", {
      name: "Mail",
      exact: true,
    });
    await mail.click({ button: "right" });
    const mailMenu = window.getByRole("menu", { name: "Link actions" });
    await expect(mailMenu.getByRole("menuitem")).toHaveText(["Copy link"]);
    await mailMenu.getByRole("menuitem", { name: "Copy link" }).click();
    await expect
      .poll(() => harness.electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe("mailto:team@example.com");

    await window.emulateMedia({ reducedMotion: "reduce" });
  } finally {
    await harness.close();
  }
});
