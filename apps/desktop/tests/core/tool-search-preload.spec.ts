import { mkdir, writeFile } from "node:fs/promises";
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

async function runPreloadWindow(options: {
  readonly workspaceName: string;
  readonly contextWindow: number;
  readonly config?: string;
}): Promise<void> {
  const server = await startScriptedOpenAiServer(() => ({ text: "Preloaded OK" }));
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace(options.workspaceName);
  if (options.config !== undefined) {
    await mkdir(join(workspacePath, ".pi"), { recursive: true });
    await writeFile(join(workspacePath, ".pi", "tool-search.json"), options.config);
  }
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: ["lmstudio/scripted"],
      compaction: { enabled: false },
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
          models: [
            {
              id: "scripted",
              contextWindow: options.contextWindow,
              maxTokens: 4096,
            },
          ],
        },
      },
    }),
  );
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Preload thread");
    const composer = window.getByTestId("composer");
    await composer.fill("Say hello.");
    await composer.press("Enter");
    await expect(window.locator(".timeline-item--assistant").last()).toContainText("Preloaded OK");
    await expect.poll(() => server.requests.length).toBeGreaterThan(0);
    expect(server.requests[0]?.toolNames).toContain("grep");
  } finally {
    await harness.close();
  }
}

test("tool-search preload activates deferred tools before the first request", async () => {
  test.setTimeout(120_000);
  await runPreloadWindow({
    workspaceName: "tool-preload-window",
    contextWindow: 32768,
    config: '{"preloadPercent": 5}',
  });
});

test("large windows preload deferred built-in tools without project config", async () => {
  test.setTimeout(120_000);
  await runPreloadWindow({
    workspaceName: "tool-preload-large-window",
    contextWindow: 131072,
  });
});
