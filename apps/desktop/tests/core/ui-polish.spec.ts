import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  startThreadFromSurface,
} from "../helpers/electron-app";
import {
  startScriptedOpenAiServer,
  type ScriptedChatRequest,
  type ScriptedReply,
} from "../helpers/scripted-openai-server";

async function fixture(
  reply: (request: ScriptedChatRequest) => ScriptedReply | Promise<ScriptedReply>,
) {
  const server = await startScriptedOpenAiServer(reply);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("ui-polish");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "ui-test",
      defaultModel: "scripted",
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false, reserveTokens: 256, keepRecentTokens: 128 },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "ui-test": {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "LOCAL_TEST_CANARY",
          models: [{ id: "scripted", input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        docs: { url: "http://127.0.0.1:9/mcp" },
        disabled: { url: "http://127.0.0.1:9/mcp", enabled: false },
      },
    }),
  );
  await writeFile(join(workspace, "marker.txt"), "READY_GOAL_123");
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  let output = "";
  const capture = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-32000);
  };
  app.electronApp.process().stdout?.on("data", capture);
  app.electronApp.process().stderr?.on("data", capture);
  let appClosed = false;
  const closeApp = async () => {
    if (appClosed) return;
    appClosed = true;
    try {
      await app.close();
    } finally {
      await writeFile(test.info().outputPath("app-output.log"), output);
    }
  };
  return {
    app,
    server,
    workspace,
    profile,
    agentDir,
    closeApp,
    close: async () => {
      try {
        await closeApp();
      } finally {
        await server.close();
      }
    },
  };
}

test("MCP inventory is visible without secrets, Diagnostics or the notification button", async () => {
  const h = await fixture(() => ({ text: "UI_READY" }));
  try {
    const page = await h.app.firstWindow();
    await startThreadFromSurface(page, { prompt: "Say UI_READY" });
    await expect(page.locator(".timeline-item--assistant")).toContainText("UI_READY");
    await expect(page.getByTestId("send")).toHaveAttribute("data-action", "send");
    await expect(
      page.locator(".sidebar").getByRole("button", { name: /Notifications|Activity/ }),
    ).toHaveCount(0);
    await expect(page.getByText("Diagnostics", { exact: true })).toHaveCount(0);
    const mcp = page.getByTestId("mcp-status");
    await mcp.locator("summary").click();
    await expect(mcp).toContainText("docs");
    await expect(mcp).toContainText("disabled");
    await expect(mcp).toContainText("Not loaded");
    await expect(mcp).toContainText("Disabled");
    await expect(mcp).toContainText("not loaded in local-only mode");
    await page.screenshot({ path: test.info().outputPath("mcp-inventory.png") });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "General", exact: true }).click();
    await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ru");
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await page.getByRole("button", { name: "Вернуться в приложение", exact: true }).click();
    await expect(
      page.locator(".sidebar").getByRole("button", { name: "Новый чат", exact: true }),
    ).toBeVisible();
    if ((await mcp.getAttribute("open")) === null) await mcp.locator("summary").click();
    await expect(mcp).toContainText("Не загружен");
    await page.screenshot({ path: test.info().outputPath("mcp-inventory-ru.png") });
  } finally {
    await h.close();
  }
});

test("Stop pauses a goal and reopening waits for explicit resume", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture(async (request) => {
    if (request.toolNames.length) await gate;
    return { text: "GOAL_WAITING" };
  });
  let reopened: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const page = await h.app.firstWindow();
    await startThreadFromSurface(page, {
      prompt: "/goal Wait for verification; do not change files.",
    });
    await expect
      .poll(() => h.server.requests.filter((request) => request.toolNames.length > 0).length)
      .toBe(1);
    const send = page.getByTestId("send");
    await expect(send).toHaveAttribute("data-action", "stop");
    await send.click();
    release();
    const goal = page.locator('[data-card-key="pi-gui.goal"]');
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("paused");
    await expect(send).toHaveAttribute("data-action", "send");
    const requests = h.server.requests.filter((request) => request.toolNames.length > 0).length;
    await h.closeApp();
    reopened = await launchDesktop(h.profile, {
      agentDir: h.agentDir,
      initialWorkspaces: [h.workspace],
      scrubProviderEnv: true,
      envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
      testMode: "foreground",
    });
    const restored = await reopened.firstWindow();
    await expect(
      restored.locator('[data-card-key="pi-gui.goal"] .extension-card__subtitle'),
    ).toHaveText("paused");
    await expect(restored.getByTestId("send")).toHaveAttribute("data-action", "send");
    expect(h.server.requests.filter((request) => request.toolNames.length > 0).length).toBe(
      requests,
    );
    await restored.screenshot({ path: test.info().outputPath("goal-paused-reopened.png") });
  } finally {
    release();
    await reopened?.close();
    await h.close();
  }
});

test("an unsupported final cannot keep a goal looping without tool progress", async () => {
  let calls = 0;
  const h = await fixture((request) => {
    if (!request.toolNames.length) return { text: "Goal proof" };
    calls++;
    if (
      request.messages.some(
        (message) => message.role === "tool" && message.content.includes("Goal blocked."),
      )
    )
      return { text: "Stopped without completing the task." };
    // Keep a broken continuation implementation bounded even when this test fails.
    if (calls >= 4)
      return {
        tool: "goal_status",
        args: {
          action: "blocked",
          reason: "Fixture safety stop: continuation bound was exceeded.",
        },
      };
    return { text: "Done." };
  });
  try {
    const page = await h.app.firstWindow();
    await startThreadFromSurface(page, {
      prompt: "/goal Verify marker.txt before claiming completion.",
    });
    await expect(
      page.locator('[data-card-key="pi-gui.goal"] .extension-card__subtitle'),
    ).toHaveText("blocked");
    expect(calls).toBe(3);
    await page.screenshot({ path: test.info().outputPath("goal-no-progress.png") });
  } finally {
    await h.close();
  }
});

test("a goal waits for a question answer and continues only after the user answers", async () => {
  let criteriaSent = false;
  const h = await fixture((request) => {
    if (!request.toolNames.length) return { text: "Decision goal" };
    if (
      request.messages.some(
        (message) => message.role === "tool" && message.content.includes("Goal complete."),
      )
    )
      return { text: "DECISION_GOAL_DONE Blue" };
    const answered = request.messages.some(
      (message) => message.role === "user" && message.content.trim() === "Blue",
    );
    if (!answered) {
      if (
        request.messages.some(
          (message) =>
            message.role === "tool" &&
            message.content.includes("The question is shown to the user"),
        )
      )
        return { text: "Waiting for your answer." };
      if (!request.toolNames.includes("ask_user"))
        return { tool: "tool_search", args: { query: "ask_user", limit: 1 } };
      return {
        tool: "ask_user",
        args: { question: "Which color should I report?", options: ["Blue", "Red"] },
      };
    }
    if (!criteriaSent) {
      criteriaSent = true;
      return {
        tool: "task_checklist",
        args: {
          criteria: [
            {
              id: "choice",
              check: "Report the user's chosen color without changing files",
              status: "not_applicable",
              reason:
                "This is a user decision and text-only response; no executable build or runtime check applies.",
            },
          ],
        },
      };
    }
    return {
      tool: "goal_status",
      args: { action: "complete", reason: "The user chose Blue and the answer is ready." },
    };
  });
  try {
    const page = await h.app.firstWindow();
    await startThreadFromSurface(page, {
      prompt: "/goal Ask me which color to use and report my choice.",
    });
    const goal = page.locator('[data-card-key="pi-gui.goal"]');
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("blocked");
    await expect(goal).toContainText("Waiting for the user's answer");
    await expect(page.getByTestId("send")).toHaveAttribute("data-action", "send");
    expect(
      h.server.requests.some((request) =>
        request.messages.some((message) => message.content.includes("Goal remains active:")),
      ),
    ).toBe(false);
    await page.getByRole("button", { name: "Blue", exact: true }).click();
    await expect(page.locator(".timeline-item--assistant").last()).toContainText(
      "DECISION_GOAL_DONE Blue",
    );
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("complete");
    await page.screenshot({ path: test.info().outputPath("goal-decision-complete.png") });
  } finally {
    await h.close();
  }
});

test("goal reads real contents, records criteria and completes through native command and tools", async () => {
  let checklistSent = false;
  const h = await fixture((request) => {
    if (!request.toolNames.length) return { text: "Goal proof" };
    if (
      request.messages.some(
        (message) => message.role === "tool" && message.content.includes("Goal complete."),
      )
    )
      return { text: "GOAL_VERIFIED READY_GOAL_123" };
    if (
      !request.messages.some(
        (message) => message.role === "tool" && message.content.includes("READY_GOAL_123"),
      )
    )
      return { tool: "read", args: { path: "marker.txt" } };
    if (!request.toolNames.includes("task_checklist"))
      return { tool: "tool_search", args: { query: "task_checklist", limit: 1 } };
    if (!checklistSent) {
      checklistSent = true;
      return {
        tool: "task_checklist",
        args: {
          criteria: [
            {
              id: "report",
              check: "Report marker.txt contents without changing files",
              status: "not_applicable",
              reason:
                "Read-only inspection; no build or runtime check applies. The marker was read with the read tool.",
            },
          ],
        },
      };
    }
    if (!request.toolNames.includes("goal_status"))
      return { tool: "tool_search", args: { query: "goal_status", limit: 1 } };
    return {
      tool: "goal_status",
      args: { action: "complete", reason: "Read-only marker inspection completed." },
    };
  });
  try {
    const page = await h.app.firstWindow();
    await startThreadFromSurface(page, {
      prompt: "/goal Read marker.txt and report its contents without changing files.",
    });
    await expect(page.getByTestId("transcript")).toContainText("GOAL_VERIFIED READY_GOAL_123");
    await expect(page.getByTestId("transcript")).toContainText("complete");
    await page.screenshot({ path: test.info().outputPath("goal-complete.png") });
  } finally {
    await h.close();
  }
});

test("manual compaction shows its running phase and a native completion notice", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture(async (request) => {
    if (
      request.messages.some(
        (message) =>
          message.role === "system" &&
          message.content.startsWith("You are a context summarization assistant"),
      )
    ) {
      await gate;
      return {
        text: "## Goal\nKeep the user's task.\n## Progress\nTwo replies were completed.\n## Next\nContinue when asked.",
      };
    }
    return { text: "COMPACTION_FIXTURE_REPLY " + "Context detail. ".repeat(80) };
  });
  try {
    const page = await h.app.firstWindow();
    await startThreadFromSurface(page, { prompt: "Record a detailed reply for compaction." });
    await expect(page.getByTestId("transcript")).toContainText("COMPACTION_FIXTURE_REPLY");
    const composer = page.getByTestId("composer");
    await composer.fill("Record a second detailed reply for compaction.");
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant")).toHaveCount(2);
    await expect(page.getByTestId("send")).toHaveAttribute("data-action", "send");
    await composer.fill("/compact");
    await composer.press("Enter");
    await expect(page.getByTestId("timeline-working")).toHaveAttribute("data-phase", "compacting");
    await expect(page.getByTestId("timeline-working-pill")).toContainText("Compacting context");
    await page.screenshot({ path: test.info().outputPath("compacting.png") });
    release();
    await expect(page.getByTestId("compaction-status-pill")).toHaveText("Context compacted");
    await expect(page.getByTestId("transcript")).not.toContainText("This operation was aborted");
    await expect(page.locator('[data-phase="compacting"]')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("compacted.png") });
  } finally {
    release();
    await h.close();
  }
});

test("a transient provider failure shows Retrying and clears it after recovery", async () => {
  let calls = 0;
  let release!: () => void;
  const recovered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture(async (request) => {
    if (!request.toolNames.length) return { text: "Retry proof" };
    calls++;
    if (calls === 1) throw new Error("503 temporarily unavailable");
    await recovered;
    return { text: "RETRY_RECOVERED" };
  });
  try {
    const page = await h.app.firstWindow();
    await page.evaluate(() => {
      const samples: unknown[] = [];
      Object.assign(window, { retryStateSamples: samples });
      window.piApp.onStateChanged((state) => {
        const session = state.workspaces
          .flatMap((workspace) => workspace.sessions)
          .find((entry) => entry.id === state.selectedSessionId);
        samples.push({ at: Date.now(), status: session?.status, phase: session?.activityPhase });
      });
    });
    await startThreadFromSurface(page, { prompt: "Check the retry status." });
    await expect(page.getByTestId("timeline-working")).toHaveAttribute("data-phase", "retrying");
    await expect(page.getByTestId("timeline-working")).toHaveAttribute("data-retry-attempt", "1");
    await expect(page.getByTestId("timeline-working")).toHaveAttribute("data-retry-max", "5");
    await expect(page.getByTestId("timeline-working-pill")).toContainText(
      /Reconnecting 1\/5|Переподключение 1\/5/,
    );
    await page.screenshot({ path: test.info().outputPath("retrying.png") });
    release();
    await expect(page.locator(".timeline-item--assistant")).toContainText("RETRY_RECOVERED");
    await expect(page.locator('[data-phase="retrying"]')).toHaveCount(0);
    expect(calls).toBe(2);
  } finally {
    release();
    try {
      const page = await h.app.firstWindow();
      await writeFile(
        test.info().outputPath("retry-state.json"),
        JSON.stringify(
          (await page.evaluate(() => Reflect.get(window, "retryStateSamples") as unknown)) ?? [],
        ),
      );
    } finally {
      await h.close();
    }
  }
});
