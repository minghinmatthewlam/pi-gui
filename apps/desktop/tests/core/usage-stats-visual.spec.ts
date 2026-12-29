import { expect, test } from "@playwright/test";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { translatorFor } from "../../src/i18n/translate";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

const en = translatorFor("en");

function localDateKey(offsetDays: number): string {
  const d = new Date(Date.now() - offsetDays * 86_400_000);
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

test("usage statistics visual: seeded data renders cards, heatmap and tooltips", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("usage-stats-visual");

  // Seed retired usage so the snapshot has real numbers regardless of session files.
  const day = (offset: number, tokens: number, model: string) => ({
    [localDateKey(offset)]: { tokens, byModel: { [model]: tokens } },
  });
  const now = Date.now();
  await mkdir(userDataDir, { recursive: true });
  await writeFile(
    join(userDataDir, "usage-stats.json"),
    JSON.stringify({
      version: 3,
      files: {},
      sessions: {},
      retired: {
        "seed-1": {
          id: "seed-1",
          days: {
            ...day(0, 12_500, "claude"),
            ...day(1, 31_000, "gpt-5"),
            ...day(3, 8_200, "claude"),
          },
          startAt: now - 3 * 86_400_000,
          endAt: now,
        },
        "seed-2": {
          id: "seed-2",
          days: {
            ...day(2, 54_000, "gpt-5"),
            ...day(5, 22_000, "claude"),
            ...day(9, 15_000, "gpt-5"),
          },
          startAt: now - 9 * 86_400_000,
          endAt: now - 2 * 86_400_000,
        },
      },
    }),
  );

  const harness = await launchDesktop(userDataDir, { initialWorkspaces: [workspacePath] });
  try {
    const window = await harness.firstWindow();
    await window.keyboard.press(desktopShortcut(","));
    const surface = window.getByTestId("settings-surface");
    await expect(surface).toBeVisible();
    await surface.getByRole("button", { name: en("settings.nav.usage") }).click();

    await expect(surface.getByRole("heading", { name: en("settings.nav.usage") })).toBeVisible();
    // Cards must show real seeded numbers, not the empty state.
    await expect(surface.getByText(en("usage.card.total"))).toBeVisible();
    await expect(surface.locator(".usage-stats__empty")).toHaveCount(0);

    // Full panel screenshot with heatmap and chart.
    const shotDir = test.info().outputDir;
    await surface
      .locator(".usage-stats")
      .screenshot({ path: join(shotDir, "usage-panel-full.png") });

    // Hover a stat card to show the Radix tooltip (portaled to document.body).
    const card = surface.locator(".usage-stats__card").first();
    await card.hover();
    await expect(window.getByRole("tooltip").first()).toBeVisible({ timeout: 5_000 });
    await window.screenshot({ path: join(shotDir, "usage-panel-tooltip.png") });

    // Keyboard accessibility: focus a heatmap cell and confirm tooltip appears.
    const cell = surface.locator(".usage-stats__cell").nth(90);
    await cell.focus();
    await expect(window.getByRole("tooltip").first()).toBeVisible({ timeout: 5_000 });
  } finally {
    await harness.close();
  }
});
