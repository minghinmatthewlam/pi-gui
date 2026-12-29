import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
  selectSidePanel,
  waitForTimelineLayout,
} from "../helpers/electron-app";

test("profile panel toggles, native resize and zoom on a long conversation", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("motion-profile");
  await writeFile(
    join(workspace, "large.ts"),
    Array.from({ length: 700 }, (_, i) => `export const value${i} = ${i};`).join("\n"),
  );
  await seedAgentDir(agentDir, { withOpenAiAuth: false });
  await seedNamedTextSessionFixture(agentDir, workspace, {
    title: "Motion profile",
    userText: "Inspect the layout",
    assistantText: Array.from(
      { length: 140 },
      (_, i) =>
        `### Section ${i}\n\n${"A realistic paragraph for resize measurements. ".repeat(12)}\n\n- first item\n- second item\n`,
    ).join("\n"),
  });
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await selectSession(page, "Motion profile");
    await selectSidePanel(page, "Files");
    await page.locator('.file-workbench__tree-row[data-file-path="large.ts"]').click();
    await expect(page.getByTestId("file-workbench-preview")).toContainText("value699");
    await waitForTimelineLayout(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const results: Record<string, unknown> = {};
    const measure = async (label: string, action: () => Promise<unknown>) => {
      const before = await cdp.send("Performance.getMetrics");
      await page.evaluate(() => {
        const state = { frames: [] as number[], last: performance.now(), running: true };
        (window as typeof window & { motionSample?: typeof state }).motionSample = state;
        const tick = (now: number) => {
          if (!state.running) return;
          state.frames.push(now - state.last);
          state.last = now;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await action();
      await page.evaluate(async () => {
        for (let i = 0; i < 24; i++) await new Promise(requestAnimationFrame);
      });
      const after = await cdp.send("Performance.getMetrics");
      const frames = await page.evaluate(() => {
        const state = (
          window as typeof window & { motionSample: { frames: number[]; running: boolean } }
        ).motionSample;
        state.running = false;
        return state.frames;
      });
      const metrics: Record<string, number> = {};
      for (const name of [
        "LayoutCount",
        "RecalcStyleCount",
        "LayoutDuration",
        "RecalcStyleDuration",
        "ScriptDuration",
        "TaskDuration",
      ]) {
        metrics[name] =
          (after.metrics.find((m) => m.name === name)?.value ?? 0) -
          (before.metrics.find((m) => m.name === name)?.value ?? 0);
      }
      const sorted = frames.slice(1).sort((a, b) => a - b);
      results[label] = {
        ...metrics,
        p95FrameMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        framesOver33ms: sorted.filter((n) => n > 33).length,
      };
    };
    await measure("sidebar-close", async () => {
      await page.getByTestId("sidebar-toggle").click();
      await expect(page.locator(".sidebar")).toHaveCount(0);
    });
    await measure("sidebar-open", () => page.getByTestId("sidebar-toggle").click());
    await measure("right-close", async () => {
      await page
        .getByTestId("workbench")
        .getByRole("button", { name: "Toggle side panel", exact: true })
        .click();
      await expect(page.getByTestId("workbench")).toHaveCount(0);
    });
    await measure("right-open", () =>
      page.getByTestId("topbar").getByTestId("toggle-side-panel").click(),
    );
    await measure("code-hide", async () => {
      await page.getByRole("button", { name: "Hide code", exact: true }).click();
      await expect(page.getByTestId("file-editor")).toBeHidden();
    });
    await measure("code-show", () =>
      page.getByRole("button", { name: "Show code", exact: true }).click(),
    );
    await measure("native-resize", () =>
      harness.electronApp.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        for (let i = 0; i < 24; i++) {
          window.setContentSize(1200 + (i % 12) * 18, 900);
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
      }),
    );
    await measure("zoom", () =>
      harness.electronApp.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0]!.webContents;
        for (const zoom of [0.9, 1, 1.1, 1]) {
          contents.setZoomFactor(zoom);
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
      }),
    );
    const handle = page.getByRole("separator", { name: "Side panel width", exact: true });
    const bounds = (await handle.boundingBox())!;
    await measure("pane-drag", async () => {
      await page.mouse.move(bounds.x + 2, bounds.y + 120);
      await page.mouse.down();
      await page.mouse.move(bounds.x - 180, bounds.y + 120, { steps: 32 });
      await page.mouse.up();
    });
    await writeFile(testInfo.outputPath("metrics.json"), JSON.stringify(results, null, 2));
    await page.screenshot({ path: testInfo.outputPath("motion.png") });
  } finally {
    await harness.close();
  }
});
