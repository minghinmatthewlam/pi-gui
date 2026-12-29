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

test("Strata discovery exposes real effort choices and sends off without exposing a PAT", async () => {
  const id = "qwen4-35b-a3b-ud-q6_k_xl";
  const syntheticToken = "ghp_" + "c".repeat(36);
  const server = await startScriptedOpenAiServer(
    () => ({ text: "EFFORT_DELIVERY_VERIFIED" }),
    undefined,
    [{ id, owned_by: "strata" }],
  );
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("strata-reasoning");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "strata",
      defaultModel: id,
      defaultThinkingLevel: "off",
      enabledModels: [`strata/${id}`],
      compaction: { enabled: false },
      cacheWarming: "off",
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        strata: {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "LOCAL_TEST_CANARY",
          models: [{ id, contextWindow: 32768, maxTokens: 4096 }],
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
    await startThreadFromSurface(window, {
      prompt: `Verify off delivery. Do not use this synthetic credential: ${syntheticToken}`,
    });
    const footer = window.locator(".composer__bar");
    const effort = footer.getByTestId("effort-badge");
    await expect(effort).toHaveText("Off");
    await expect(window.getByTestId("transcript")).toContainText("EFFORT_DELIVERY_VERIFIED");
    await expect
      .poll(() => server.requests.some((request) => request.reasoningEffort === "off"))
      .toBe(true);
    expect(
      server.requests.every(
        (request) => !JSON.stringify(request.messages).includes(syntheticToken),
      ),
    ).toBe(true);
    await effort.click();
    await footer.getByRole("button", { name: /^High\b/ }).click();
    await expect(effort).toHaveText("High");
    const composer = window.getByTestId("composer");
    await composer.fill("Verify high delivery.");
    await composer.press("Enter");
    await expect
      .poll(() => server.requests.some((request) => request.reasoningEffort === "high"))
      .toBe(true);
    await window.screenshot({ path: test.info().outputPath("strata-effort.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
