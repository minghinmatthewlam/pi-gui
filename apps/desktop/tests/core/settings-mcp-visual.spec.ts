import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings MCP panel visual: groups render with icons", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-mcp-visual");
  const shotDir = join(test.info().project.outputDir, "settings-mcp");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await window.keyboard.press(desktopShortcut(","));

    const surface = window.getByTestId("settings-surface");
    await expect(surface).toBeVisible({ timeout: 15_000 });
    await window.getByRole("button", { name: "MCP servers", exact: true }).click();

    // Wait for the surface to fully load.
    await window.waitForTimeout(1000);

    // MCP panel has Servers, Code mode, and Add Server groups.
    await expect(surface.getByText("Servers", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(surface.getByText("Code mode", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(surface.getByText("Add Server", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBe(3);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-mcp.png") });
  } finally {
    await harness.close();
  }
});
