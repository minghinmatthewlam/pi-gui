import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  startThreadFromSurface,
} from "../helpers/electron-app";

test("a transient provider failure shows reconnect attempt 1 of 5 and clears after recovery", async () => {
  let calls = 0;
  let release!: () => void;
  const recovered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startScriptedOpenAiServer(async (request) => {
    if (!request.toolNames.length) return { text: "Retry proof" };
    calls += 1;
    if (calls === 1) throw new Error("503 temporarily unavailable");
    await recovered;
    return { text: "RECONNECTED_OK" };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("reconnect-status");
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
    await startThreadFromSurface(page, { prompt: "Check reconnect status." });
    const working = page.getByTestId("timeline-working");
    const pill = page.getByTestId("timeline-working-pill");
    await expect(working).toHaveAttribute("data-phase", "retrying");
    await expect(working).toHaveAttribute("data-retry-attempt", "1");
    await expect(working).toHaveAttribute("data-retry-max", "5");
    await expect(pill).toContainText(/Reconnecting 1\/5|Переподключение 1\/5/);
    await expect(page.getByTestId("timeline-working-detail")).toContainText(
      /server error|ошибка.*провайдера/i,
    );
    await page.screenshot({ path: test.info().outputPath("reconnecting.png") });
    release();
    await expect(page.locator(".timeline-item--assistant")).toContainText("RECONNECTED_OK");
    await expect(page.locator('[data-phase="retrying"]')).toHaveCount(0);
    expect(calls).toBe(2);
  } finally {
    release();
    await app.close();
    await server.close();
  }
});
