import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

test("scripted local agent sees piped PowerShell failure and completion gate", async () => {
  test.setTimeout(120_000);
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    step += 1;
    switch (step) {
      case 1:
        return { tool: "write", args: { path: "app.txt", content: "v1" } };
      case 2:
        return { text: "Готово, интерфейс исправлен." };
      case 3:
        return { tool: "tool_search", args: { query: "task_checklist", limit: 1 } };
      case 4:
        return {
          tool: "task_checklist",
          args: {
            stage: "Checking build",
            next: "Run the piped build check",
            criteria: [
              {
                id: "build",
                check: "The piped build check exits zero",
                status: "pending",
              },
            ],
          },
        };
      case 5:
        return {
          tool: "bash",
          args: {
            command:
              'node -e "process.exit(7)" 2>&1 | Select-Object -Last 1; Write-Output "BUILD_EXIT=$LASTEXITCODE"',
            timeout: 20,
          },
        };
      case 6:
        return { text: "Сборка завершилась с кодом 7; интерфейс не подтверждён." };
      default:
        return { text: "Неожиданное продолжение сценария." };
    }
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("agent-regressions");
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
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Agent regression");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill("Исправь интерфейс и проверь сборку.");
    await composer.press("Enter");
    const transcript = window.getByTestId("transcript");
    await expect(transcript).toContainText("Готово, интерфейс исправлен.", { timeout: 30_000 });
    await expect.poll(() => server.requests.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    await expect(transcript).toContainText("Сборка завершилась с кодом 7", { timeout: 30_000 });
    const serialized = JSON.stringify(server.requests);
    expect(serialized).toContain("You changed source files without recording a task_checklist");
    expect(serialized).toContain("Command exited with code 7");
    expect(serialized).toContain("BUILD_EXIT=7");
  } finally {
    await harness.close();
    await server.close();
  }
});
