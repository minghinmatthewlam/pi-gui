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

test("topbar keeps the side panel toggle and thread actions stay in the context menu", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("minimal-topbar");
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
    const topbar = page.getByTestId("topbar");
    await expect(topbar.locator(".chat-header__status")).toHaveCount(0);
    await expect(topbar.getByTestId("thread-header-menu")).toHaveCount(0);
    await expect(topbar.locator(".open-in-editor")).toHaveCount(0);
    await expect(topbar.getByTestId("toggle-side-panel")).toBeVisible();
    const row = page.locator(`[data-session-id="${target.sessionId}"]`);
    await row.click({ button: "right" });
    await expect(
      page.getByRole("menu").getByRole("button", { name: "Rename thread" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("topbar.png") });
  } finally {
    await harness.close();
  }
});
