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

test("working-state orbit animation does not shift the timeline scroll area (no breathing)", async () => {
  // Delayed replies keep the working pill (and its orbit animation) on screen long
  // enough to sample the orbit across more than one full 3.6s cycle.
  const server = await startScriptedOpenAiServer(async () => {
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    return { text: "OK" };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("agent-status-overflow");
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
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await startThreadFromSurface(page, { prompt: "Say OK" });
    const icon = page.getByTestId("agent-status-icon");
    await expect(icon).toBeVisible();
    // Orbiting digits that overflow the 22px icon extend the timeline pane's scroll
    // region and make the chat breathe. Sample the pane across more than one orbit
    // cycle: its scrollHeight must stay perfectly constant.
    const pane = page.getByTestId("timeline-pane");
    let minScrollHeight = Number.POSITIVE_INFINITY;
    let maxScrollHeight = 0;
    for (let i = 0; i < 30; i += 1) {
      const scrollHeight = await pane.evaluate((el) => el.scrollHeight);
      minScrollHeight = Math.min(minScrollHeight, scrollHeight);
      maxScrollHeight = Math.max(maxScrollHeight, scrollHeight);
      await page.waitForTimeout(150);
    }
    expect(maxScrollHeight - minScrollHeight).toBe(0);
  } finally {
    await app.close();
    await server.close();
  }
});
