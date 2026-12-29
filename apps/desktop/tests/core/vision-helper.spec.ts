import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  stubNextOpenDialog,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("text-only chat receives real local vision descriptions and retains original images", async () => {
  test.skip(
    process.env.PI_APP_VISION_HELPER_LIVE !== "1",
    "Explicit opt-in: runs the LFM450M CPU helper",
  );
  test.setTimeout(120_000);
  const server = await startScriptedOpenAiServer(() => ({ text: "Image description received." }));
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspace = await makeWorkspace("vision-helper");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      defaultProvider: "text-fixture",
      defaultModel: "plain",
      enabledModels: ["text-fixture/*"],
      cacheWarming: "off",
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "text-fixture": {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "test-key",
          models: [
            {
              id: "plain",
              input: ["text"],
              reasoning: false,
              contextWindow: 32768,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    envOverrides: { PI_GUI_VISION_DIR: process.env.PI_GUI_VISION_DIR },
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Vision fallback");
    await stubNextOpenDialog(harness, [resolve("apps/desktop/tests/fixtures/vision-helper.png")]);
    await window.getByRole("button", { name: "Attach files" }).click();
    const composer = window.getByTestId("composer");
    await composer.fill("Describe the attached picture.");
    await composer.press("Enter");
    await expect(window.locator(".timeline-item--assistant").last()).toContainText(
      "Image description received.",
      { timeout: 90_000 },
    );
    const sent = server.requests.flatMap((r) => r.messages);
    expect(sent.reduce((n, m) => n + (m.imageCount ?? 0), 0)).toBe(0);
    const text = sent.map((m) => m.content).join("\n");
    expect(text).toContain("Local image analysis by LFM2.5-VL-450M");
    expect(text).toMatch(/red/i);
    expect(text).toMatch(/blue/i);
    expect(text).toContain("42");
    const files = await readdir(join(agentDir, "sessions"), { recursive: true });
    const logs = await Promise.all(
      files
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => readFile(join(agentDir, "sessions", f), "utf8")),
    );
    expect(logs.join("\n")).toContain('"type":"image"');
    await window.screenshot({ path: test.info().outputPath("vision-helper.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
