import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("project retrieval searches, reads, refreshes renamed files and survives restart", async () => {
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    switch (++step) {
      case 1:
        return { tool: "project_pointers", args: { query: "список платежей пользователя" } };
      case 2:
        return { tool: "read", args: { path: "payments/refund.ts", offset: 1, limit: 4 } };
      case 3:
        return { text: "Found refundOrder in payments/refund.ts:1." };
      case 4:
        return { tool: "project_pointers", args: { query: "refundOrder" } };
      case 5:
        return { text: "Now payments/history.ts:1." };
      case 6:
        return { tool: "project_pointers", args: { action: "status" } };
      case 7:
        return { text: "Index checked." };
      case 8:
        return { tool: "project_pointers", args: { query: "refundOrder" } };
      case 9:
        return { text: "After restart: payments/history.ts:1." };
      default:
        return { text: "Unexpected request." };
    }
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("project-search");
  await mkdir(join(workspace, "payments"));
  await mkdir(join(workspace, ".pi"));
  await writeFile(
    join(workspace, ".pi/project-notes.json"),
    JSON.stringify({
      version: 1,
      notes: [
        {
          id: "payments",
          text: "PAYMENT_REFERENCE_MARKER: inspect payment handlers.",
          tags: ["платежей"],
          checkedAt: "2026-11-27T00:00:00.000Z",
          source: { kind: "user", id: "fixture", excerpt: "Payment handlers reference" },
        },
      ],
    }),
  );
  await writeFile(
    join(workspace, "payments/refund.ts"),
    "export function refundOrder() {\n // платёж возвращается клиенту\n return 1;\n}\n",
  );
  await writeFile(join(workspace, ".env"), "SHOULD_NEVER_BE_INDEXED=secret");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: ["lmstudio/scripted"],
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
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const options = {
    agentDir,
    initialWorkspaces: [workspace],
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground" as const,
  };
  let harness = await launchDesktop(profile, options);
  try {
    let window = await harness.firstWindow();
    if (process.env.PI_APP_TEST_DISPLAY === "secondary") {
      expect(
        await harness.electronApp.evaluate(
          ({ screen, BrowserWindow }) =>
            screen.getDisplayMatching(BrowserWindow.getAllWindows()[0]!.getBounds()).id !==
            screen.getPrimaryDisplay().id,
        ),
      ).toBe(true);
    }
    await createNamedThread(window, "Project retrieval");
    let composer = window.getByTestId("composer");
    await composer.fill("Найди обработку платежей и прочитай функцию.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText(
      "Found refundOrder in payments/refund.ts:1.",
    );
    const systemPrompt =
      server.requests[0]?.messages
        .filter((message) => message.role === "system")
        .map((message) => message.content)
        .join("\n") ?? "";
    expect(systemPrompt).toContain("Unknown code location: project_pointers");
    expect(systemPrompt).toContain("transcript_output");
    expect(systemPrompt.split("Multi-step task:").length - 1).toBe(1);
    expect(systemPrompt).not.toContain("PAYMENT_REFERENCE_MARKER");
    expect(
      JSON.stringify(server.requests[0]?.messages.filter((message) => message.role === "user")),
    ).toContain("PAYMENT_REFERENCE_MARKER");
    expect(JSON.stringify(server.requests[1])).toContain("payments/refund.ts:");
    expect(JSON.stringify(server.requests[2])).toContain("return 1;");
    const cachePath = join(workspace, ".pi/cache/project-search-v1.json");
    expect(await readFile(cachePath, "utf8")).not.toContain("SHOULD_NEVER_BE_INDEXED");
    await rename(join(workspace, "payments/refund.ts"), join(workspace, "payments/history.ts"));
    await composer.fill("Продолжи: файл переименован. Найди refundOrder ещё раз.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText("Now payments/history.ts:1.");
    const renameReply = server.requests[4]?.messages
      .filter((message) => message.role === "tool")
      .at(-1)?.content;
    expect(renameReply).toContain("payments/history.ts:1:");
    expect(renameReply).not.toContain("payments/refund.ts");
    const resumedSystem = server.requests[3]?.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n");
    expect(resumedSystem).toBe(systemPrompt);
    expect(JSON.stringify(server.requests[3])).toContain("Workspace recovery");
    expect(JSON.stringify(server.requests[3])).not.toContain("PAYMENT_REFERENCE_MARKER");
    await composer.fill("Проверь состояние индекса.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText("Index checked.");
    expect(JSON.stringify(server.requests[6])).toContain("Coverage: complete");
    await waitForTimelineLayout(window);
    await window.getByRole("button", { name: /Checked project search index/ }).click();
    await expect(window.getByTestId("transcript")).toContainText("lexical BM25");
    await window.screenshot({ path: test.info().outputPath("project-search.png") });
    await harness.close();
    harness = await launchDesktop(profile, options);
    window = await harness.firstWindow();
    composer = window.getByTestId("composer");
    await composer.fill("Снова найди refundOrder.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText(
      "After restart: payments/history.ts:1.",
    );
    expect(server.requests.length).toBe(9);
    await window.screenshot({ path: test.info().outputPath("project-search-reopened.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
