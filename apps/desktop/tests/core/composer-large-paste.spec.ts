import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  resolveDeferredComposerSuggestion,
  setDeferredComposerSuggestionMode,
  waitForDeferredComposerSuggestionRequest,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("a large pasted draft with a suggestion keeps the composer bounded", async () => {
  test.setTimeout(90_000);
  const workspacePath = await makeWorkspace("composer-large-paste");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Large paste");
    await setDeferredComposerSuggestionMode(harness);
    const state = await getDesktopState(window);
    const workspace = state.workspaces.find((entry) => entry.id === state.selectedWorkspaceId);
    const session = workspace?.sessions.find((entry) => entry.id === state.selectedSessionId);
    if (!workspace || !session) throw new Error("Expected a selected session");
    const sessionRef = { workspaceId: workspace.id, sessionId: session.id };
    const workspaceRef = {
      workspaceId: workspace.id,
      path: workspace.path,
      displayName: workspace.name,
    };
    const now = new Date().toISOString();
    await emitTestSessionEvent(harness, {
      type: "transcriptItemAppended",
      sessionRef,
      timestamp: now,
      item: { kind: "message", id: "paste-user-1", role: "user", text: "Готово?", createdAt: now },
    });
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp: now,
      runId: "paste-run-1",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "running",
        updatedAt: now,
        runningRunId: "paste-run-1",
        config: { provider: "test-provider", modelId: "test-model" },
      },
    });
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: now,
      runId: "paste-run-1",
      text: "Сборка исправлена.",
    });
    await emitTestSessionEvent(harness, {
      type: "runCompleted",
      sessionRef,
      timestamp: now,
      runId: "paste-run-1",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "idle",
        updatedAt: now,
        lastRunOutcome: "completed",
        config: { provider: "test-provider", modelId: "test-model" },
      },
    });
    await waitForDeferredComposerSuggestionRequest(harness);
    await resolveDeferredComposerSuggestion(
      harness,
      "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
    );
    const composer = window.getByTestId("composer");
    await expect(composer).toHaveValue("");
    const ghost = window.getByTestId("composer-suggestion");
    await expect(ghost).toBeVisible();
    const big = Array.from(
      { length: 30 },
      (_, index) => `строка ${index + 1} очень длинного вставленного текста для проверки`,
    ).join("\n");
    await composer.fill(big);
    await composer.press("End");
    const measure = () =>
      window.evaluate(() => {
        const surface = document.querySelector(".composer__surface") as HTMLElement;
        const ghostElement = document.querySelector(".composer__ghost") as HTMLElement | null;
        const input = document.querySelector(".composer__input") as HTMLElement;
        const textarea = document.querySelector('[data-testid="composer"]') as HTMLTextAreaElement;
        return {
          surfaceHeight: Math.round(surface.getBoundingClientRect().height),
          inputHeight: Math.round(input.getBoundingClientRect().height),
          textareaHeight: Math.round(textarea.getBoundingClientRect().height),
          ghostHeight: ghostElement ? Math.round(ghostElement.getBoundingClientRect().height) : 0,
          ghostClientHeight: ghostElement?.clientHeight ?? 0,
        };
      });
    await expect.poll(async () => (await measure()).ghostHeight).toBeGreaterThan(0);
    const atEnd = await measure();
    expect(atEnd.textareaHeight).toBeLessThanOrEqual(220);
    expect(atEnd.ghostHeight).toBeLessThanOrEqual(220);
    expect(atEnd.inputHeight).toBeLessThanOrEqual(220);
    expect(atEnd.surfaceHeight).toBeLessThanOrEqual(400);
    // Moving the caret away hides the suggestion; the composer must stay compact.
    await composer.press("ArrowLeft");
    await expect(ghost).toHaveCount(0);
    const afterCaretMove = await measure();
    expect(afterCaretMove.surfaceHeight).toBeLessThanOrEqual(400);
  } finally {
    await harness.close();
  }
});
