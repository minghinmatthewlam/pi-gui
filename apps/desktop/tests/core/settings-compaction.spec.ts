import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

test("auto-compaction threshold applies live and persists", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("settings-compaction");
  await seedAgentDir(agentDir);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    if (!(await page.getByTestId("settings-surface").isVisible())) {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
    }
    await page.getByRole("button", { name: "General", exact: true }).click();
    const slider = page.getByTestId("settings-auto-compact-slider");
    await expect(slider).toBeVisible();
    await expect(page.getByTestId("settings-auto-compact-value")).toHaveText("Pi default");
    await expect(page.getByTestId("settings-auto-compact-reset")).toBeDisabled();

    await slider.fill("75");
    await expect(page.getByTestId("settings-auto-compact-value")).toHaveText("75%");
    await expect(page.getByTestId("settings-auto-compact-reset")).toBeEnabled();

    // The choice is persisted for the next launch.
    const persisted = JSON.parse(await readFile(join(profile, "ui-state.json"), "utf8")) as {
      autoCompactThresholdPercent?: number;
    };
    expect(persisted.autoCompactThresholdPercent).toBe(75);

    // Resetting follows pi's own compaction settings again and clears the field.
    await page.getByTestId("settings-auto-compact-reset").click();
    await expect(page.getByTestId("settings-auto-compact-value")).toHaveText("Pi default");
    await expect
      .poll(async () => {
        const afterReset = JSON.parse(await readFile(join(profile, "ui-state.json"), "utf8")) as {
          autoCompactThresholdPercent?: number;
        };
        return afterReset.autoCompactThresholdPercent;
      })
      .toBeUndefined();

    await page.screenshot({ path: test.info().outputPath("settings-compaction.png") });
  } finally {
    await harness.close();
  }
});
