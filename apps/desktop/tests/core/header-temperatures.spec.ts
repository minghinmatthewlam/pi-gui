import { expect, test } from "@playwright/test";
import { join } from "node:path";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

test("topbar shows the GPU temperature chip right of the RAM chip", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("header-temperatures");
  await seedAgentDir(agentDir);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    const temps = page.getByTestId("header-temperatures");
    await expect(temps).toBeVisible();
    await expect(temps).toContainText("GPU");
    // CPU, RAM and SSD chips were removed from the status bar.
    for (const label of ["CPU", "RAM", "SSD"]) {
      await expect(temps).not.toContainText(label);
    }
    // The GPU chip shows either a plausible reading or an explicit em-dash.
    const chips = temps.locator("span");
    await expect(chips).toHaveCount(1);
    await expect(chips.first().locator("strong")).toHaveText(/^(—|\d{1,3}°C)$/);
    // The temperature cluster sits to the right of the RAM status chip.
    const memory = page.getByTestId("header-memory");
    const health = page.getByTestId("header-health");
    await expect(health).toContainText(/RAM \d+%/);
    await expect(health).toContainText(/GPU (—|\d{1,3}°C)/);
    const memoryBox = await memory.boundingBox();
    const tempsBox = await temps.boundingBox();
    const healthBox = await health.boundingBox();
    expect(memoryBox).not.toBeNull();
    expect(tempsBox).not.toBeNull();
    expect(healthBox).not.toBeNull();
    expect(tempsBox!.x).toBeGreaterThanOrEqual(memoryBox!.x + memoryBox!.width);
    expect(healthBox!.x).toBeLessThanOrEqual(memoryBox!.x);
    expect(tempsBox!.x + tempsBox!.width).toBeLessThanOrEqual(healthBox!.x + healthBox!.width + 1);
    await page.screenshot({ path: test.info().outputPath("header-temperatures.png") });
  } finally {
    await harness.close();
  }
});
