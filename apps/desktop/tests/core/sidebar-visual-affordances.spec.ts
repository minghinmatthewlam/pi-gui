import { expect, test } from "@playwright/test";
import { join } from "node:path";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedForkSessionFixture,
  selectSession,
} from "../helpers/electron-app";

test("sidebar menus show icons, row actions are centered and settings keeps resource navigation", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("sidebar-visuals");
  await seedAgentDir(agentDir);
  const target = await seedForkSessionFixture(agentDir, workspace);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await selectSession(page, target.title);
    const sidebar = page.locator(".sidebar");
    const sectionTools = sidebar.locator(".section__head .section__tools");
    await expect(
      sectionTools.getByRole("button", { name: "Open folder", exact: true }),
    ).toHaveCount(0);
    await sectionTools.getByRole("button", { name: "New project", exact: true }).click();
    const createProject = page.getByRole("dialog", { name: "Create project", exact: true });
    await expect(createProject).toBeVisible();
    await createProject.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(createProject).toHaveCount(0);
    for (const name of ["Threads", "Skills", "Extensions"]) {
      await expect
        .soft(sidebar.getByRole("button", { name, exact: true }))
        .toHaveCount(0, { timeout: 500 });
    }

    const row = page.locator(`[data-session-id="${target.sessionId}"]`);
    await row.hover();
    await row.locator(".session-row__pin-action").focus();
    for (const name of [/^Pin /, /^Archive /]) {
      const button = row.getByRole("button", { name });
      await expect(button).toBeVisible();
      await expect
        .soft(async () => {
          const offset = await button.evaluate((element) => {
            const outer = element.getBoundingClientRect();
            const icon = element.querySelector("svg")!.getBoundingClientRect();
            return Math.max(
              Math.abs(icon.x + icon.width / 2 - outer.x - outer.width / 2),
              Math.abs(icon.y + icon.height / 2 - outer.y - outer.height / 2),
            );
          });
          expect(offset).toBeLessThan(0.75);
        })
        .toPass({ timeout: 2000 });
    }
    await page.screenshot({ path: test.info().outputPath("row-actions.png") });

    await page.locator(".session-row--active").click({ button: "right" });
    const threadMenu = page.getByRole("menu");
    for (const item of await threadMenu.getByRole("menuitem").all()) {
      await expect.soft(item.locator("svg")).toHaveCount(1, { timeout: 500 });
    }
    await page.screenshot({ path: test.info().outputPath("chat-menu.png") });
    await page.keyboard.press("Escape");
    await row.click({ button: "right" });
    await expect(async () => {
      const bounds = await page.getByRole("menu").boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(8);
      expect(bounds!.y).toBeGreaterThanOrEqual(8);
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width - 8);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8);
    }).toPass({ timeout: 2000 });
    await page.screenshot({ path: test.info().outputPath("sidebar-context-menu.png") });
    await expect
      .soft(page.getByRole("menu").locator("button svg"))
      .toHaveCount(await page.getByRole("menu").getByRole("menuitem").count(), { timeout: 500 });
    await page
      .getByRole("menu")
      .getByRole("menuitem", { name: "Rename thread", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", { name: `Rename thread ${target.title}` }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator(".project-group__head-main").first().click({ button: "right" });
    const projectMenu = page.getByRole("menu", { name: "Project actions" });
    for (const item of await projectMenu.getByRole("menuitem").all()) {
      await expect.soft(item.locator("svg")).toHaveCount(1, { timeout: 500 });
    }
    await page.screenshot({ path: test.info().outputPath("project-menu.png") });
    await page.keyboard.press("Escape");

    await page.getByTestId("composer").hover();
    const settings = sidebar.getByRole("button", { name: "Settings", exact: true });
    const normalBackground = await settings.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await settings.hover();
    await expect
      .poll(() => settings.evaluate((element) => getComputedStyle(element).backgroundColor))
      .not.toBe(normalBackground);
    await expect
      .poll(() => settings.evaluate((element) => getComputedStyle(element).transitionDuration))
      .not.toBe("0s");
    await page.screenshot({ path: test.info().outputPath("settings-hover.png") });
    await settings.click();
    await page.getByRole("button", { name: "Skills and extensions", exact: true }).click();
    await expect(page.getByTestId("skills-surface")).toBeVisible();
    await page.getByRole("tab", { name: /Extensions/ }).click();
    await expect(page.getByTestId("extensions-surface")).toBeVisible();
  } finally {
    await harness.close();
  }
});
