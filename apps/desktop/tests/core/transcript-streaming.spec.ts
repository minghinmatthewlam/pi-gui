import { expect, test } from "@playwright/test";
import type { SessionDriverEvent } from "@pi-gui/session-driver";
import {
  createNamedThread,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

/**
 * Guards the transcript identity reuse in the renderer: pushes that only change
 * the tail of the transcript must still repaint the rows they touch, so the
 * memoized timeline cannot go stale.
 */
test("renders streamed deltas and tool results as they arrive", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("transcript-streaming-workspace");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Streaming proof thread");
    const state = await getDesktopState(window);
    const sessionRef = {
      workspaceId: state.selectedWorkspaceId,
      sessionId: state.selectedSessionId,
    };
    const transcript = window.getByTestId("transcript");

    const firstDelta: SessionDriverEvent = {
      type: "assistantDelta",
      sessionRef,
      timestamp: new Date().toISOString(),
      text: "STREAM-ALPHA",
    };
    await emitTestSessionEvent(harness, firstDelta);
    await expect(transcript).toContainText("STREAM-ALPHA");

    // A second delta appends to the same message, so that row must repaint.
    const secondDelta: SessionDriverEvent = {
      type: "assistantDelta",
      sessionRef,
      timestamp: new Date().toISOString(),
      text: " STREAM-BETA",
    };
    await emitTestSessionEvent(harness, secondDelta);
    await expect(transcript).toContainText("STREAM-ALPHA STREAM-BETA");

    const toolStarted: SessionDriverEvent = {
      type: "toolStarted",
      sessionRef,
      timestamp: new Date().toISOString(),
      toolName: "read_file",
      callId: "call-stream-1",
      input: { path: "docs/streaming-proof.md" },
    };
    await emitTestSessionEvent(harness, toolStarted);

    const toolRow = window.locator(".timeline-tool").first();
    await expect(toolRow).toBeVisible();
    await expect(toolRow.locator(".timeline-tool__meta-inline")).toContainText("running");

    // Expanding the row renders the tool input.
    await toolRow.locator(".timeline-tool__header").click();
    await expect(toolRow.locator(".timeline-tool__body")).toContainText(
      "docs/streaming-proof.md",
    );

    // Finishing the tool changes status and output, so the same row must repaint.
    const toolFinished: SessionDriverEvent = {
      type: "toolFinished",
      sessionRef,
      timestamp: new Date().toISOString(),
      callId: "call-stream-1",
      success: true,
      output: { stdout: "STREAM-TOOL-OUTPUT" },
    };
    await emitTestSessionEvent(harness, toolFinished);

    await expect(toolRow.locator(".timeline-tool__meta-inline")).toContainText("done");
    await expect(toolRow.locator(".timeline-tool__body")).toContainText("STREAM-TOOL-OUTPUT");
  } finally {
    await harness.close();
  }
});
