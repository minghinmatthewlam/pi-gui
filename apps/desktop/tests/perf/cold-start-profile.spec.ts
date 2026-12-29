/**
 * Cold-start diagnostic: measures launch-to-ready-composer with a persisted
 * thread and verifies the terminal and syntax-highlighting chunks are not
 * fetched for the shell before any code/terminal surface opens.
 */
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("cold start reaches a ready composer without loading lazy terminal or syntax chunks", async ({}, info) => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("perf-cold-start");
  const testMode = process.platform === "win32" ? "foreground" : "background";

  // Seed one selected thread once, so the measured launch is a real cold start
  // that restores the user's conversation instead of stopping at onboarding.
  const setup = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode,
  });
  try {
    const window = await setup.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Cold start thread");
    await expect(window.getByTestId("composer")).toBeVisible({ timeout: 15_000 });
  } finally {
    await setup.close();
  }

  const launchStarted = performance.now();
  const harness = await launchDesktop(userDataDir, { testMode });
  try {
    const window = await harness.firstWindow();
    const composer = window.getByTestId("composer");
    await expect(composer).toBeVisible({ timeout: 15_000 });
    await expect(composer).toBeEditable({ timeout: 15_000 });
    const readyMs = performance.now() - launchStarted;
    const rendererReadyMs = await window.evaluate(() => performance.now());
    const loadedResources = await window.evaluate(() =>
      performance.getEntriesByType("resource").map((entry) => entry.name),
    );
    const terminalLoaded = loadedResources.some((name) => name.includes("terminal-panel"));
    const syntaxLoaded = loadedResources.some((name) =>
      /syntax-highlight-engine|syntax-themes|shiki|assets\/wasm-/.test(name),
    );
    const result = {
      launchToReadyComposerMs: Number(readyMs.toFixed(0)),
      rendererPerformanceNowMs: Number(rendererReadyMs.toFixed(0)),
      terminalLoaded,
      syntaxLoaded,
      loadedResources: loadedResources.length,
    };
    console.log("COLD_START_RESULT " + JSON.stringify(result));
    await info.attach("cold-start.json", {
      body: Buffer.from(JSON.stringify(result, null, 2)),
      contentType: "application/json",
    });
    expect(terminalLoaded, "terminal chunk must load only when opened").toBe(false);
    expect(syntaxLoaded, "syntax highlighting chunks must load only on first code view").toBe(
      false,
    );
  } finally {
    await harness.close();
  }
});
