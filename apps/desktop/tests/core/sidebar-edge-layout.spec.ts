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

test("project plus buttons and chat dates fit the sidebar at its minimum width", async ({}, testInfo) => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("AgentTestServices");
  await seedAgentDir(agentDir, { withOpenAiAuth: false });
  for (const title of [
    "New thread",
    "A very long thread title that must truncate before the date",
  ]) {
    await seedNamedTextSessionFixture(agentDir, workspace, {
      title,
      userText: "Check the sidebar",
      assistantText: "прочитать/перечислить, модели/провайдера; model/provider.",
    });
  }
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await selectSession(page, "New thread");
    if (!(await page.locator(".project-group").count())) {
      await page.getByRole("button", { name: "Customize Sidebar" }).click();
      await page.getByRole("menuitem", { name: "Grouping", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Projects", exact: true }).click();
    }
    const group = page.locator(".project-group").first();
    const header = group.locator(".project-group__head-main");
    if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
    const handle = page.getByRole("separator", { name: "Sidebar width" });
    await handle.focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => Math.round((await page.locator(".sidebar").boundingBox())!.width))
      .toBe(200);
    await page.locator(".timeline-item--assistant").hover();
    await page.screenshot({ path: testInfo.outputPath("sidebar-200.png") });
    const sidebarBox = (await page.locator(".sidebar").boundingBox())!;
    for (const selector of [".project-group__new", ".project-group__time", ".session-row__time"]) {
      const items = page.locator(`.sidebar ${selector}`);
      expect(await items.count()).toBeGreaterThan(0);
      for (const item of await items.all()) {
        const bounds = (await item.boundingBox())!;
        expect(bounds.x + bounds.width, selector).toBeLessThanOrEqual(
          sidebarBox.x + sidebarBox.width - 4,
        );
      }
    }
    const assistant = page.locator(".timeline-item--assistant");
    await expect(assistant.getByTestId("workspace-file-link")).toHaveCount(0);
    const toggle = page.getByTestId("sidebar-toggle");
    const cornerInset = process.platform === "darwin" ? 86 : 12;
    expect((await toggle.boundingBox())!.x).toBeLessThanOrEqual(cornerInset + 4);
    await toggle.click();
    await expect(page.locator(".sidebar")).toHaveCount(0);
    expect((await toggle.boundingBox())!.x).toBeLessThanOrEqual(cornerInset + 4);
    const title = (await page.getByTestId("topbar").boundingBox())!;
    const button = (await toggle.boundingBox())!;
    expect(title.x).toBeGreaterThanOrEqual(button.x + button.width);
    await toggle.click();
    await expect(page.locator(".sidebar")).toBeVisible();
    await page.getByRole("button", { name: "New chat in AgentTestServices", exact: true }).click();
    await expect(group.locator(".session-row")).toHaveCount(3);
  } finally {
    await harness.close();
  }
});
