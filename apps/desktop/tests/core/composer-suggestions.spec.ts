import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  openNewThread,
  rejectDeferredComposerSuggestion,
  resolveDeferredComposerSuggestion,
  selectSession,
  setDeferredComposerSuggestionMode,
  waitForDeferredComposerSuggestionRequest,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("model ghost suggestion wraps without clipping in a narrow window", async () => {
  test.setTimeout(60_000);
  const workspacePath = await makeWorkspace("composer-suggestions-narrow");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Narrow suggestions");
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
      item: {
        kind: "message",
        id: "narrow-user-1",
        role: "user",
        text: "Исправь падающий тест",
        createdAt: now,
      },
    });
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp: now,
      runId: "narrow-run-1",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "running",
        updatedAt: now,
        runningRunId: "narrow-run-1",
        config: { provider: "test-provider", modelId: "test-model" },
      },
    });
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: now,
      runId: "narrow-run-1",
      text: "Нашёл причину в разборе аргументов.",
    });
    await emitTestSessionEvent(harness, {
      type: "runCompleted",
      sessionRef,
      timestamp: now,
      runId: "narrow-run-1",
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
    await harness.electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(560, 700);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBeLessThan(400);
    const longSuggestion =
      "Поправь парсинг пустых строк в composer-suggestion-generator.ts и сохрани ограничение длины ответа. После правки добавь регрессионный тест на пустой ввод и прогони composer-suggestion-generator.test.mts, чтобы убедиться, что все проверки проходят.";
    expect(longSuggestion.length).toBeGreaterThan(240);
    expect(longSuggestion.length).toBeLessThanOrEqual(400);
    await resolveDeferredComposerSuggestion(harness, longSuggestion);
    const ghost = window.getByTestId("composer-suggestion");
    const ghostTail = window.getByTestId("composer-suggestion-tail");
    await expect(ghost).toBeVisible();
    await expect(ghostTail).toHaveText(longSuggestion);
    await expect
      .poll(async () => ghost.evaluate((element) => element.getBoundingClientRect().height))
      .toBeGreaterThan(30);
    const clip = await ghost.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(clip.scrollHeight).toBeLessThanOrEqual(clip.clientHeight + 1);
  } finally {
    await harness.close();
  }
});

test("composer shows one contextual next-step ghost after a completed turn and clears it on the next run", async () => {
  test.setTimeout(60_000);
  const workspacePath = await makeWorkspace("composer-contextual-suggestion");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Contextual suggestions");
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
    const composer = window.getByTestId("composer");
    const ghost = window.getByTestId("composer-suggestion");
    const ghostTail = window.getByTestId("composer-suggestion-tail");
    const suggestion = "Запусти проверки и покажи результат. Убедись, что все тесты проходят.";

    await emitTestSessionEvent(harness, {
      type: "transcriptItemAppended",
      sessionRef,
      timestamp: now,
      item: {
        kind: "message",
        id: "user-context-1",
        role: "user",
        text: "Исправь падающий тест",
        createdAt: now,
      },
    });
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp: now,
      runId: "context-run-1",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "running",
        updatedAt: now,
        runningRunId: "context-run-1",
        config: { provider: "test-provider", modelId: "test-model" },
      },
    });
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: now,
      runId: "context-run-1",
      text: "Нашёл причину в разборе аргументов.",
    });
    await emitTestSessionEvent(harness, {
      type: "runCompleted",
      sessionRef,
      timestamp: now,
      runId: "context-run-1",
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

    const request = await waitForDeferredComposerSuggestionRequest(harness);
    expect(request.model).toEqual({ provider: "test-provider", modelId: "test-model" });
    expect(request.language).toBe("ru");
    expect(request.contextLength).toBeGreaterThan(0);
    expect(request.contextLength).toBeLessThanOrEqual(1600);
    await resolveDeferredComposerSuggestion(harness, suggestion);
    await expect(ghostTail).toHaveText(suggestion);
    await expect(composer).toHaveValue("");

    await composer.press("Tab");
    await expect(composer).toHaveValue(suggestion);
    await expect(ghost).toHaveCount(0);

    await composer.fill("");
    await expect(ghostTail).toHaveText(suggestion);
    await composer.fill("/goal начинай реализацию игры");
    await expect(window.getByTestId("applied-slash-command")).toHaveText("/goal");
    await expect(ghost).toBeVisible();
    await expect(ghostTail).toHaveText(suggestion);
    await composer.press("Tab");
    await expect(composer).toHaveValue(`/goal начинай реализацию игры ${suggestion}`);
    await expect(ghost).toHaveCount(0);

    await composer.fill("");
    await expect(ghostTail).toHaveText(suggestion);
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp: new Date().toISOString(),
      runId: "context-run-2",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "running",
        updatedAt: new Date().toISOString(),
        runningRunId: "context-run-2",
        config: { provider: "test-provider", modelId: "test-model" },
      },
    });
    await expect(ghost).toHaveCount(0);

    await emitTestSessionEvent(harness, {
      type: "runFailed",
      sessionRef,
      timestamp: new Date().toISOString(),
      runId: "context-run-2",
      error: { message: "Provider unavailable" },
    });
    const failedRequest = await waitForDeferredComposerSuggestionRequest(harness);
    expect(failedRequest.model).toEqual({ provider: "test-provider", modelId: "test-model" });
    await rejectDeferredComposerSuggestion(harness);
    await expect(ghost).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("composer shows hints for drafts and skips stopped turns and failed turns without a reply", async () => {
  test.setTimeout(60_000);
  const workspacePath = await makeWorkspace("composer-contextual-skip");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Skipped hints");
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
    const config = { provider: "test-provider", modelId: "test-model" };
    const now = new Date().toISOString();
    const composer = window.getByTestId("composer");
    const emitRunning = async (runId: string) => {
      await emitTestSessionEvent(harness, {
        type: "sessionUpdated",
        sessionRef,
        timestamp: new Date().toISOString(),
        runId,
        snapshot: {
          ref: sessionRef,
          workspace: workspaceRef,
          title: session.title,
          status: "running",
          updatedAt: new Date().toISOString(),
          runningRunId: runId,
          config,
        },
      });
    };
    const emitCompleted = async (runId: string, outcome: "completed" | "stopped") => {
      await emitTestSessionEvent(harness, {
        type: "runCompleted",
        sessionRef,
        timestamp: new Date().toISOString(),
        runId,
        snapshot: {
          ref: sessionRef,
          workspace: workspaceRef,
          title: session.title,
          status: "idle",
          updatedAt: new Date().toISOString(),
          lastRunOutcome: outcome,
          config,
        },
      });
    };

    await composer.fill("черновик");
    await expect.poll(async () => (await getDesktopState(window)).composerDraft).toBe("черновик");
    await emitTestSessionEvent(harness, {
      type: "transcriptItemAppended",
      sessionRef,
      timestamp: now,
      item: {
        kind: "message",
        id: "skip-user-1",
        role: "user",
        text: "Исправь сборку",
        createdAt: now,
      },
    });
    await emitRunning("skip-run-1");
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: now,
      runId: "skip-run-1",
      text: "Сборка исправлена.",
    });
    await emitCompleted("skip-run-1", "completed");
    const draftRequest = await waitForDeferredComposerSuggestionRequest(harness);
    expect(draftRequest.model).toEqual({ provider: "test-provider", modelId: "test-model" });
    await resolveDeferredComposerSuggestion(harness, "Запусти проверки и покажи результат");
    const draftGhost = window.getByTestId("composer-suggestion");
    const draftGhostTail = window.getByTestId("composer-suggestion-tail");
    await expect(draftGhost).toBeVisible();
    await expect(draftGhostTail).toHaveText("Запусти проверки и покажи результат");
    await expect(composer).toHaveValue("черновик");

    await composer.fill("");
    await expect.poll(async () => (await getDesktopState(window)).composerDraft).toBe("");
    await emitRunning("skip-run-2");
    await emitCompleted("skip-run-2", "stopped");
    await expect(waitForDeferredComposerSuggestionRequest(harness, 1500)).rejects.toThrow();

    await emitTestSessionEvent(harness, {
      type: "transcriptItemAppended",
      sessionRef,
      timestamp: now,
      item: {
        kind: "message",
        id: "skip-user-2",
        role: "user",
        text: "Повтори сборку",
        createdAt: now,
      },
    });
    await emitRunning("skip-run-3");
    await emitTestSessionEvent(harness, {
      type: "runFailed",
      sessionRef,
      timestamp: new Date().toISOString(),
      runId: "skip-run-3",
      error: { message: "Provider unavailable" },
    });
    await expect(waitForDeferredComposerSuggestionRequest(harness, 1500)).rejects.toThrow();
    await expect(window.getByTestId("composer-suggestion")).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("composer shows no built-in suggestions for empty or drafted composers", async () => {
  test.setTimeout(60_000);
  const workspacePath = await makeWorkspace("composer-no-builtin-suggestions");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "No built-in suggestions");
    const composer = window.getByTestId("composer");
    const ghost = window.getByTestId("composer-suggestion");

    await expect(composer).toHaveAttribute(
      "placeholder",
      /Ask pi to inspect the repo, run a fix, or continue the current thread/,
    );
    await expect(ghost).toHaveCount(0);
    await composer.fill("исправь");
    await expect(ghost).toHaveCount(0);
    await composer.fill("исп");
    await expect(ghost).toHaveCount(0);
    await composer.press("Tab");
    await expect(composer).toHaveValue("исп");

    await openNewThread(window);
    const newThreadComposer = window.getByTestId("new-thread-composer");
    const newThreadGhost = window.getByTestId("new-thread-composer-suggestion");
    await expect(newThreadComposer).toHaveAttribute(
      "placeholder",
      "Ask pi anything, use / for commands and skills",
    );
    await newThreadComposer.fill("добавь");
    await expect(newThreadGhost).toHaveCount(0);
    await newThreadComposer.press("Tab");
    await expect(newThreadComposer).toHaveValue("добавь");
  } finally {
    await harness.close();
  }
});

test("composer keeps a hint for a chat that finishes while another chat is selected", async () => {
  test.setTimeout(60_000);
  const workspacePath = await makeWorkspace("composer-suggestions-background");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Background work");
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

    await createNamedThread(window, "Other chat");
    await setDeferredComposerSuggestionMode(harness);
    const composer = window.getByTestId("composer");
    await composer.fill("черновик в другом чате");
    await expect
      .poll(async () => (await getDesktopState(window)).composerDraft)
      .toBe("черновик в другом чате");

    const now = new Date().toISOString();
    const config = { provider: "test-provider", modelId: "test-model" };
    await emitTestSessionEvent(harness, {
      type: "transcriptItemAppended",
      sessionRef,
      timestamp: now,
      item: {
        kind: "message",
        id: "background-user-1",
        role: "user",
        text: "Исправь сборку",
        createdAt: now,
      },
    });
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp: now,
      runId: "background-run-1",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "running",
        updatedAt: now,
        runningRunId: "background-run-1",
        config,
      },
    });
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: now,
      runId: "background-run-1",
      text: "Сборка исправлена.",
    });
    await emitTestSessionEvent(harness, {
      type: "runCompleted",
      sessionRef,
      timestamp: now,
      runId: "background-run-1",
      snapshot: {
        ref: sessionRef,
        workspace: workspaceRef,
        title: session.title,
        status: "idle",
        updatedAt: now,
        lastRunOutcome: "completed",
        config,
      },
    });

    const request = await waitForDeferredComposerSuggestionRequest(harness);
    expect(request.model).toEqual({ provider: "test-provider", modelId: "test-model" });
    const suggestion = "Запусти проверки и покажи результат. Убедись, что все тесты проходят.";
    await expect(window.getByTestId("composer-suggestion")).toHaveCount(0);
    await resolveDeferredComposerSuggestion(harness, suggestion);
    await expect(window.getByTestId("composer-suggestion")).toHaveCount(0);

    await selectSession(window, "Background work");
    await expect(window.getByTestId("composer-suggestion")).toBeVisible();
    await expect(window.getByTestId("composer-suggestion-tail")).toHaveText(suggestion);
  } finally {
    await harness.close();
  }
});

test("disabling composer suggestions stops model hint requests", async () => {
  test.setTimeout(60_000);
  const workspacePath = await makeWorkspace("composer-suggestions-disabled");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Disabled suggestions");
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
    const emitCompletedTurn = async (runId: string) => {
      await emitTestSessionEvent(harness, {
        type: "transcriptItemAppended",
        sessionRef,
        timestamp: now,
        item: {
          kind: "message",
          id: `disabled-user-${runId}`,
          role: "user",
          text: "Исправь падающий тест",
          createdAt: now,
        },
      });
      await emitTestSessionEvent(harness, {
        type: "sessionUpdated",
        sessionRef,
        timestamp: now,
        runId,
        snapshot: {
          ref: sessionRef,
          workspace: workspaceRef,
          title: session.title,
          status: "running",
          updatedAt: now,
          runningRunId: runId,
          config: { provider: "test-provider", modelId: "test-model" },
        },
      });
      await emitTestSessionEvent(harness, {
        type: "assistantDelta",
        sessionRef,
        timestamp: now,
        runId,
        text: "Нашёл причину в разборе аргументов.",
      });
      await emitTestSessionEvent(harness, {
        type: "runCompleted",
        sessionRef,
        timestamp: now,
        runId,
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
    };

    await window.evaluate(() => {
      const app = globalThis.window.piApp as {
        setComposerSuggestionsEnabled?: (enabled: boolean) => Promise<unknown>;
      };
      return app.setComposerSuggestionsEnabled?.(false);
    });
    await expect
      .poll(async () => (await getDesktopState(window)).composerSuggestionsEnabled)
      .toBe(false);
    await emitCompletedTurn("disabled-run-1");
    await expect(waitForDeferredComposerSuggestionRequest(harness, 1500)).rejects.toThrow();
    await expect(window.getByTestId("composer-suggestion")).toHaveCount(0);

    await window.evaluate(() => {
      const app = globalThis.window.piApp as {
        setComposerSuggestionsEnabled?: (enabled: boolean) => Promise<unknown>;
      };
      return app.setComposerSuggestionsEnabled?.(true);
    });
    await expect
      .poll(async () => (await getDesktopState(window)).composerSuggestionsEnabled)
      .toBe(true);
    await emitCompletedTurn("disabled-run-2");
    const request = await waitForDeferredComposerSuggestionRequest(harness);
    expect(request.model).toEqual({ provider: "test-provider", modelId: "test-model" });
    await resolveDeferredComposerSuggestion(harness, "Запусти проверки и покажи результат");
    await expect(window.getByTestId("composer-suggestion")).toBeVisible();
  } finally {
    await harness.close();
  }
});
