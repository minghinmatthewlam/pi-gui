import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("shows response metrics and regenerates a reply in the same thread", async () => {
  const server = await startScriptedOpenAiServer(
    () => ({ text: "Fixture response." }),
    ["scripted", "new-local-model"],
  );
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("message-actions");
  await writeFile(
    join(userDataDir, "ui-state.json"),
    JSON.stringify({ composerSuggestionsEnabled: false }),
  );
  const modelPattern = "lmstudio/scripted";
  await seedAgentDir(agentDir, {
    withOpenAiAuth: false,
    withDefaultModel: false,
    enabledModels: [modelPattern],
  });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: [modelPattern],
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [{ id: "scripted" }],
        },
      },
    }),
  );

  let harnessClosed = false;
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Message actions");
    await expect(window.getByTestId("header-memory")).toContainText(/RAM \d+%/);
    const composer = window.getByTestId("composer");
    const transcript = window.getByTestId("transcript");
    await composer.fill("Give me a fixture response.");
    await composer.press("Enter");

    const answer = transcript.locator(".timeline-item--assistant", {
      hasText: "Fixture response.",
    });
    const actions = answer.locator(".timeline-message-actions");
    await expect(actions).toContainText(/Worked for .* s/);
    await expect(actions).toContainText(/· \d+ input · \d+ output ·/);
    // The metrics row was slimmed deliberately: model name and first-text
    // latency no longer render (see journal: «Метрики итогового ответа»).
    await expect(actions).not.toContainText("scripted");
    await expect(actions).not.toContainText("First text");
    await expect(actions.locator("time")).toBeVisible();
    const tools = server.requests[0]?.toolNames;
    expect(tools).toEqual(expect.arrayContaining(["read", "bash", "edit", "write"]));
    expect(
      tools?.filter((name) =>
        /child_thread|list_threads|read_thread|send_message_to_thread/.test(name),
      ),
    ).toEqual([]);

    await waitForTimelineLayout(window);
    const beforeReplay = await getDesktopState(window);
    const sessionCount = beforeReplay.workspaces.reduce(
      (count, workspace) => count + workspace.sessions.length,
      0,
    );
    await answer.hover();
    await answer.getByRole("button", { name: "Regenerate response" }).click();
    await expect.poll(() => server.requests.length).toBe(2);
    const afterReplay = await getDesktopState(window);
    expect(afterReplay.selectedSessionId).toBe(beforeReplay.selectedSessionId);
    expect(
      afterReplay.workspaces.reduce((count, workspace) => count + workspace.sessions.length, 0),
    ).toBe(sessionCount);
    expect(
      server.requests
        .at(-1)
        ?.messages.filter(({ role }) => role === "user")
        .map(({ content }) => content),
    ).toEqual(["Give me a fixture response."]);
    await expect(actions).toContainText(/Worked for .* s/);

    await window.keyboard.press(desktopShortcut(","));
    const settings = window.getByTestId("settings-surface");
    await settings.getByRole("button", { name: "Models", exact: true }).click();
    const defaultModel = settings.getByRole("combobox", { name: "Default model" });
    const discovered = defaultModel.getByRole("option", { name: "lmstudio · new-local-model" });
    await expect(discovered).toHaveCount(0);
    await settings.getByRole("button", { name: "Refresh model list" }).click();
    await expect(
      settings.getByRole("status").filter({ hasText: "Model list refreshed" }),
    ).toBeVisible();
    await expect(discovered).toHaveCount(1);
    await expect(defaultModel).toHaveValue("lmstudio:scripted");
    await window.getByRole("button", { name: "Back to app", exact: true }).click();
    await expect(actions).toContainText(/· \d+ input · \d+ output ·/);

    await waitForTimelineLayout(window);
    const userMessage = transcript.locator(".timeline-item--user", {
      hasText: "Give me a fixture response.",
    });
    await userMessage.hover();
    await userMessage.getByRole("button", { name: "Edit message" }).click();
    await expect(composer).toHaveValue("Give me a fixture response.");
    await composer.fill("Edit the fixture response request.");
    await composer.press("Enter");
    await expect.poll(() => server.requests.length).toBe(3);
    await expect(transcript.locator(".timeline-item--assistant")).toHaveCount(1);
    await expect(transcript.locator(".timeline-item--assistant")).toContainText(
      "Fixture response.",
    );
    const afterEdit = await getDesktopState(window);
    expect(afterEdit.selectedSessionId).toBe(beforeReplay.selectedSessionId);
    expect(afterEdit.workspaces.flatMap((workspace) => workspace.sessions)).toHaveLength(
      sessionCount,
    );
    expect(
      server.requests
        .at(-1)
        ?.messages.filter(({ role }) => role === "user")
        .map(({ content }) => content),
    ).toEqual(["Edit the fixture response request."]);
    await expect
      .poll(async () => {
        const tree = await window.evaluate(
          async (target) => {
            const app = globalThis.window.piApp;
            if (!app) throw new Error("piApp unavailable");
            return app.getSessionTree(target);
          },
          { workspaceId: afterEdit.selectedWorkspaceId!, sessionId: afterEdit.selectedSessionId! },
        );
        return tree.nodes.filter((node) => node.kind === "message" && node.role === "assistant")
          .length;
      })
      .toBeGreaterThanOrEqual(3);

    await harness.close();
    harnessClosed = true;
    const reopened = await launchDesktop(userDataDir, {
      agentDir,
      initialWorkspaces: [workspacePath],
      scrubProviderEnv: true,
      envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
      testMode: "background",
    });
    try {
      const reopenedWindow = await reopened.firstWindow();
      const restored = reopenedWindow.locator(
        ".timeline-item--assistant .timeline-message-actions",
      );
      await expect(restored).toContainText(/Worked for .* s/);
      await expect(restored).toContainText(/· \d+ input · \d+ output ·/);
    } finally {
      await reopened.close();
    }
  } finally {
    if (!harnessClosed) await harness.close();
    await server.close();
  }
});
