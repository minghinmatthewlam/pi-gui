import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  openNewThread,
  seedAgentDir,
} from "../helpers/electron-app";

test("the home screen keeps its aurora wash clipped so no scrollbar appears", async () => {
  test.setTimeout(90_000);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("home-scroll");
  await seedAgentDir(agentDir);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
  });
  try {
    const window = await harness.firstWindow();
    await openNewThread(window);
    // Jump the slow aurora animation to its widest frame (translate 2% + scale 1.05).
    await window.addStyleTag({
      content:
        ".new-thread::before { animation-delay: -13s !important; animation-play-state: paused !important; }",
    });
    await window.waitForTimeout(200);
    const metrics = await window.evaluate(() => {
      const canvas = document.querySelector(".canvas--new-thread") as HTMLElement;
      const wash = document.querySelector(".new-thread") as HTMLElement;
      return {
        canvas: {
          scrollWidth: canvas.scrollWidth,
          clientWidth: canvas.clientWidth,
          scrollHeight: canvas.scrollHeight,
          clientHeight: canvas.clientHeight,
          overflowX: getComputedStyle(canvas).overflowX,
          overflowY: getComputedStyle(canvas).overflowY,
        },
        washOverflow: getComputedStyle(wash).overflow,
      };
    });
    expect(metrics.canvas.scrollWidth).toBeLessThanOrEqual(metrics.canvas.clientWidth);
    expect(metrics.canvas.scrollHeight).toBeLessThanOrEqual(metrics.canvas.clientHeight);
    expect(metrics.washOverflow).not.toBe("visible");
  } finally {
    await harness.close();
  }
});
