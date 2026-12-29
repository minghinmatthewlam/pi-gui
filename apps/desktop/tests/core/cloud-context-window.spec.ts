import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("OpenCode DeepSeek shows its catalog window and refreshes an existing cloud chat", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspace = await makeWorkspace("cloud-context-window");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      defaultProvider: "friends-opencode",
      defaultModel: "deepseek-v4-pro",
      enabledModels: ["friends-opencode/*"],
      cacheWarming: "off",
    }),
  );
  const modelsPath = join(agentDir, "models.json");
  await writeFile(
    modelsPath,
    JSON.stringify({
      providers: {
        "friends-opencode": {
          api: "openai-completions",
          apiKey: "unused",
          baseUrl: "https://opencode.ai/zen/go/v1",
          piGuiCustomEndpoint: true,
          models: [{ id: "deepseek-v4-pro" }, { id: "hy3" }],
        },
      },
    }),
  );
  const harness = await launchDesktop(userDataDir, { agentDir, initialWorkspaces: [workspace] });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Cloud context");
    const ring = window.locator(".context-meter__ring");
    await ring.hover();
    await expect(window.locator(".context-meter__headline")).toContainText("1M");
    await window.screenshot({ path: test.info().outputPath("cloud-context-million.png") });
    await window.evaluate(async () => {
      const app = globalThis.window.piApp!;
      const state = await app.getState();
      await app.setSessionModel(
        state.selectedWorkspaceId!,
        state.selectedSessionId!,
        "friends-opencode",
        "hy3",
      );
    });
    await ring.hover();
    await expect(window.locator(".context-meter__headline")).toContainText("256k");
    await window.evaluate(async () => {
      const app = globalThis.window.piApp!;
      const state = await app.getState();
      await app.setSessionModel(
        state.selectedWorkspaceId!,
        state.selectedSessionId!,
        "friends-opencode",
        "deepseek-v4-pro",
      );
    });
    await ring.hover();
    await expect(window.locator(".context-meter__headline")).toContainText("1M");
    const config = JSON.parse(await readFile(modelsPath, "utf8")) as {
      providers: Record<string, { models: { contextWindow: number }[] }>;
    };
    config.providers["friends-opencode"].models[0].contextWindow = 200_000;
    await writeFile(modelsPath, JSON.stringify(config));
    await window.evaluate(async () => {
      await globalThis.window.piApp!.refreshRuntime();
    });
    await ring.hover();
    await expect(window.locator(".context-meter__headline")).toContainText("200k");
  } finally {
    await harness.close();
  }
});
