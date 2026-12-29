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
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("a claimed edit without a mutation receives a bounded correction through real Pi", async () => {
  const server = await startScriptedOpenAiServer((request) => {
    if (
      request.messages.some((message) =>
        message.content.includes("no successful source change recorded"),
      )
    )
      return {
        text: "CORRECTED_REPORT: Файлы не изменены; прежнее заявление об исправлении не подтверждено.",
      };
    return { text: "Исправил ссылку в файле." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("agent-completion-evidence");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "evidence-test",
      defaultModel: "scripted",
      packages: [],
      compaction: { enabled: false },
      cacheWarming: "off",
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "evidence-test": {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "LOCAL_TEST_CANARY",
          models: [{ id: "scripted", input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await startThreadFromSurface(window, { prompt: "Проверь ссылку. Не меняй файлы." });
    await expect(window.getByTestId("transcript")).toContainText("CORRECTED_REPORT");
    expect(
      server.requests.filter((request) =>
        request.messages.some((message) =>
          message.content.includes("no successful source change recorded"),
        ),
      ).length,
    ).toBe(1);
    await window.screenshot({ path: test.info().outputPath("corrected-report.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
