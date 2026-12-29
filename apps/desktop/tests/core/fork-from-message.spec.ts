import { expect, test } from "@playwright/test";
import { join } from "node:path";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedForkSessionFixture,
  selectSession,
  waitForTimelineLayout,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("forks a thread from an assistant response into a new sidebar session", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("fork-from-message-workspace");
  await seedAgentDir(agentDir);
  await seedForkSessionFixture(agentDir, workspacePath);

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await selectSession(window, "Fork fixture session");

    const transcript = window.getByTestId("transcript");
    await expect(transcript).toContainText("Third fork question");

    const workspace = await waitForWorkspaceByPath(window, workspacePath);
    const before = await getDesktopState(window);
    const beforeWorkspace = before.workspaces.find((entry) => entry.id === workspace.id);
    const beforeSessionCount = beforeWorkspace?.sessions.length ?? 0;
    const beforeSelectedSessionId = before.selectedSessionId;

    // Fork after the second assistant response (codex-style); history up to and including it branches off.
    const secondAnswer = transcript.locator(".timeline-item--assistant", {
      hasText: "Second fork answer",
    });
    await secondAnswer.hover();
    await secondAnswer.getByTestId("fork-from-message").click();

    const forkModal = window.getByTestId("fork-modal");
    await expect(forkModal).toBeVisible();
    await expect(window.getByTestId("fork-modal-preview")).toContainText("Second fork answer");
    await expect(window.getByTestId("fork-environment-local")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await window.getByTestId("fork-modal-confirm").click();
    await expect(forkModal).toHaveCount(0);

    // A new session is created and selected.
    await expect
      .poll(async () => {
        const state = await getDesktopState(window);
        const ws = state.workspaces.find((entry) => entry.id === workspace.id);
        return ws?.sessions.length ?? 0;
      })
      .toBe(beforeSessionCount + 1);

    const after = await getDesktopState(window);
    expect(after.selectedSessionId).not.toBe(beforeSelectedSessionId);
    expect(after.selectedWorkspaceId).toBe(workspace.id);

    // The composer starts empty so the forked thread continues from the existing history (codex-style).
    await expect(window.getByTestId("composer")).toHaveValue("");

    // The branched transcript keeps the full history up to and including the forked response.
    await expect(transcript).toContainText("First fork answer");
    await expect(transcript).toContainText("Second fork question");
    await expect(transcript).toContainText("Second fork answer");
    // Everything after the fork point is dropped.
    await expect(transcript).not.toContainText("Third fork question");

    const originalPrompt = transcript.locator(".timeline-item--user", {
      hasText: "Second fork question",
    });
    await expect(originalPrompt.locator("time")).toBeVisible();
    await expect(originalPrompt.getByRole("button", { name: "Copy message" })).toBeVisible();
    await waitForTimelineLayout(window);
    const beforeEdit = await getDesktopState(window);
    await originalPrompt.hover();
    await originalPrompt.getByRole("button", { name: "Edit message" }).click();
    await expect(window.getByTestId("composer")).toHaveValue("Second fork question");
    await expect(transcript).toContainText("First fork answer");
    await expect(transcript).not.toContainText("Second fork answer");
    const afterEdit = await getDesktopState(window);
    expect(afterEdit.selectedSessionId).toBe(beforeEdit.selectedSessionId);
    expect(afterEdit.workspaces.flatMap((workspace) => workspace.sessions)).toHaveLength(
      beforeEdit.workspaces.flatMap((workspace) => workspace.sessions).length,
    );
  } finally {
    await harness.close();
  }
});
