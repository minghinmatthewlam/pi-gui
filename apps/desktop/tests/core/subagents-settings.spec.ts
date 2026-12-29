import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DesktopAppState } from "../../contracts/desktop-state";
import {
  createNamedThread,
  desktopShortcut,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  runOrchestrationRuntimeTool,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

async function openSubagentSettings(window: Page) {
  await window.keyboard.press(desktopShortcut(","));
  await expect(window.getByTestId("settings-surface")).toBeVisible();
  await window.getByRole("button", { name: "Subagents", exact: true }).click();
  await expect(window.locator(".view-header__title")).toHaveText("Subagents");
}

async function seedSubagentModels(agentDir: string, baseUrlLocal: string, baseUrlCloud: string) {
  await writeFile(join(agentDir, "auth.json"), "{}\n");
  await writeFile(
    join(agentDir, "settings.json"),
    `${JSON.stringify(
      {
        defaultProvider: "cloud-parent",
        defaultModel: "cloud-model",
        enabledModels: ["cloud-parent/*", "local-sub/*"],
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(agentDir, "models.json"),
    `${JSON.stringify(
      {
        providers: {
          "local-sub": {
            baseUrl: baseUrlLocal,
            apiKey: "local-key",
            api: "openai-completions",
            models: [
              {
                id: "local-model",
                reasoning: true,
                thinkingLevelMap: { minimal: null, xhigh: null, max: null },
                compat: { supportsReasoningEffort: true },
              },
            ],
          },
          "cloud-parent": {
            baseUrl: baseUrlCloud,
            apiKey: "cloud-key",
            api: "openai-completions",
            models: [
              {
                id: "cloud-model",
                reasoning: true,
                thinkingLevelMap: { minimal: null, xhigh: null, max: null },
                compat: { supportsReasoningEffort: true },
              },
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
  );
}

test("Settings -> Subagents edits model, effort and parallel limit and persists them", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("subagents-settings");
  const agentDir = join(userDataDir, "agent");
  await mkdir(agentDir, { recursive: true });
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await seedSubagentModels(agentDir, "http://127.0.0.1:9/v1", "https://api.example.invalid/v1");
  const options = {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background" as const,
  };
  let harness = await launchDesktop(userDataDir, options);
  try {
    let window = await harness.firstWindow();
    await openSubagentSettings(window);
    const surface = window.getByTestId("settings-surface");
    const modelSelect = surface.getByRole("combobox", { name: "Subagent model" });
    const effortSelect = surface.getByRole("combobox", { name: "Subagent effort" });
    const parallelSelect = surface.getByRole("combobox", { name: "Max parallel subagents" });

    await expect(modelSelect).toHaveValue("default");
    await expect(effortSelect).toHaveValue("default");
    await expect(parallelSelect).toHaveValue("1");
    await modelSelect.selectOption("model:local-sub:local-model");
    await effortSelect.selectOption("high");
    await parallelSelect.selectOption("2");
    await expect
      .poll(async () => {
        const raw = JSON.parse(await readFile(join(userDataDir, "ui-state.json"), "utf8")) as {
          subagentSettings?: unknown;
        };
        return raw.subagentSettings;
      })
      .toEqual({
        modelMode: "model",
        provider: "local-sub",
        modelId: "local-model",
        effort: "high",
        maxParallel: 2,
      });
    const state = (await getDesktopState(window)) as DesktopAppState;
    expect(state.subagentSettings).toEqual({
      modelMode: "model",
      provider: "local-sub",
      modelId: "local-model",
      effort: "high",
      maxParallel: 2,
    });

    await harness.close();
    harness = await launchDesktop(userDataDir, options);
    window = await harness.firstWindow();
    await openSubagentSettings(window);
    const restarted = window.getByTestId("settings-surface");
    await expect(restarted.getByRole("combobox", { name: "Subagent model" })).toHaveValue(
      "model:local-sub:local-model",
    );
    await expect(restarted.getByRole("combobox", { name: "Subagent effort" })).toHaveValue("high");
    await expect(restarted.getByRole("combobox", { name: "Max parallel subagents" })).toHaveValue(
      "2",
    );
  } finally {
    await harness.close();
  }
});

test("child threads start with the configured subagent model and effort and respect maxParallel", async () => {
  test.setTimeout(120_000);
  let releaseChild: (() => void) | undefined;
  const heldRequest = new Promise<void>((resolve) => {
    releaseChild = resolve;
  });
  const server = await startScriptedOpenAiServer((request) => {
    const text = request.messages.map((message) => message.content).join("\n");
    if (text.includes("hold this child")) {
      return heldRequest.then(() => ({ text: "held child finished" }));
    }
    return { text: "quick child finished" };
  });
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("subagents-child-run");
  const agentDir = join(userDataDir, "agent");
  await mkdir(agentDir, { recursive: true });
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await seedSubagentModels(agentDir, server.baseUrl, server.baseUrl);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await openSubagentSettings(window);
    const surface = window.getByTestId("settings-surface");
    await surface
      .getByRole("combobox", { name: "Subagent model" })
      .selectOption("model:local-sub:local-model");
    await surface.getByRole("combobox", { name: "Subagent effort" }).selectOption("high");
    await surface.getByRole("combobox", { name: "Max parallel subagents" }).selectOption("1");
    await expect
      .poll(async () => {
        const state = (await getDesktopState(window)) as DesktopAppState;
        return state.subagentSettings.modelId;
      })
      .toBe("local-model");
    await window.getByRole("button", { name: "Back to app" }).click();

    await createNamedThread(window, "Subagent parent");
    const state = (await getDesktopState(window)) as DesktopAppState;
    const parentRef = {
      workspaceId: state.selectedWorkspaceId,
      sessionId: state.selectedSessionId,
    };
    const parentSession = state.workspaces
      .find((workspace) => workspace.id === parentRef.workspaceId)
      ?.sessions.find((session) => session.id === parentRef.sessionId);
    expect(parentSession?.config?.provider).toBe("cloud-parent");
    expect(parentSession?.config?.modelId).toBe("cloud-model");
    const result = await runOrchestrationRuntimeTool(harness, {
      toolName: "create_child_thread",
      toolCallId: "subagent-child-1",
      sessionRef: parentRef,
      params: { prompt: "hold this child until released" },
    });
    expect(result.details?.childThreadId).toBeTruthy();
    await expect.poll(() => server.requests.length).toBeGreaterThan(0);
    const childRequest = server.requests.find((request) =>
      request.messages.some((message) => message.content.includes("hold this child")),
    );
    expect(childRequest?.model).toBe("local-model");
    expect(childRequest?.reasoningEffort).toBe("high");

    const afterChild = (await getDesktopState(window)) as DesktopAppState;
    const child = afterChild.orchestrationChildren.find(
      (entry) => entry.sourceToolCallId === "subagent-child-1",
    );
    expect(child?.childSessionId).toBeTruthy();
    const childSession = afterChild.workspaces
      .find((workspace) => workspace.id === child?.childWorkspaceId)
      ?.sessions.find((session) => session.id === child?.childSessionId);
    expect(childSession?.config?.provider).toBe("local-sub");
    expect(childSession?.config?.modelId).toBe("local-model");

    await expect(
      runOrchestrationRuntimeTool(harness, {
        toolName: "create_child_thread",
        toolCallId: "subagent-child-2",
        sessionRef: parentRef,
        params: { prompt: "second child while first is running" },
      }),
    ).rejects.toThrow(/Parallel subagent limit reached \(max 1\)/);

    releaseChild?.();
    await expect
      .poll(async () => {
        const next = (await getDesktopState(window)) as DesktopAppState;
        return next.orchestrationChildren.find(
          (entry) => entry.sourceToolCallId === "subagent-child-1",
        )?.status;
      })
      .not.toBe("running");

    const quick = await runOrchestrationRuntimeTool(harness, {
      toolName: "create_child_thread",
      toolCallId: "subagent-child-3",
      sessionRef: parentRef,
      params: { prompt: "quick child after release" },
    });
    expect(quick.details?.childThreadId).toBeTruthy();
  } finally {
    releaseChild?.();
    await harness.close();
    await server.close();
  }
});
