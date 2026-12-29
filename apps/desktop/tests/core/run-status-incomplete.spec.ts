import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import {
  appendMessagesToSessionFile,
  sessionFilePathFromCatalog,
  type SeededSessionFileMessage,
} from "../helpers/session-file";

const scenarios: ReadonlyArray<{
  readonly name: string;
  readonly messages: readonly SeededSessionFileMessage[];
  readonly prompt: string;
}> = [
  {
    name: "after an earlier reply",
    messages: [
      { role: "assistant", text: "reply before the interrupted run" },
      { role: "user", text: "prompt left unanswered by a crash" },
    ],
    prompt: "prompt left unanswered by a crash",
  },
  {
    name: "before any reply",
    messages: [{ role: "user", text: "first prompt left unanswered by a crash" }],
    prompt: "first prompt left unanswered by a crash",
  },
];

for (const scenario of scenarios) {
  /**
   * A turn cut off outside the app (crash, truncated reply, unanswered prompt) must be
   * visible after relaunch as a terminal status row, not silently shown as an idle session.
   */
  test(`shows a run-status row when the last run did not finish ${scenario.name}`, async () => {
    test.setTimeout(90_000);
    const userDataDir = await makeUserDataDir();
    const workspacePath = await makeWorkspace(
      `run-status-incomplete-${scenario.name.replaceAll(" ", "-")}`,
    );

    const firstRun = await launchDesktop(userDataDir, {
      initialWorkspaces: [workspacePath],
      testMode: "background",
    });

    let workspaceId = "";
    let sessionId = "";
    try {
      const window = await firstRun.firstWindow();
      await createNamedThread(window, "Incomplete session");
      const state = await getDesktopState(window);
      workspaceId = state.selectedWorkspaceId;
      sessionId = state.selectedSessionId;
      expect(workspaceId).toBeTruthy();
      expect(sessionId).toBeTruthy();
    } finally {
      await firstRun.close();
    }

    // Seed what a crash mid-turn leaves in the native pi session file.
    const sessionFilePath = await sessionFilePathFromCatalog(userDataDir, {
      workspaceId,
      sessionId,
    });
    await appendMessagesToSessionFile(sessionFilePath, scenario.messages);

    const secondRun = await launchDesktop(userDataDir, { testMode: "background" });
    try {
      const window = await secondRun.firstWindow();
      await waitForWorkspaceByPath(window, workspacePath);
      await expect(window.getByTestId("transcript")).toContainText(scenario.prompt, {
        timeout: 15_000,
      });
      const status = window.getByTestId("timeline-run-status");
      await expect(status).toBeVisible({ timeout: 15_000 });
      await expect(status).toContainText("Last run did not finish");
    } finally {
      await secondRun.close();
    }
  });
}
