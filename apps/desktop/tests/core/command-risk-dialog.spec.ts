import { readFile, writeFile } from "node:fs/promises";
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

test("a destructive sandbox command is named as high risk before approval", async () => {
  test.setTimeout(120_000);
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    step += 1;
    if (step === 1) {
      return { tool: "powershell", args: { command: "Remove-Item -Recurse -Force .\\dist" } };
    }
    return { text: "Command declined." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("command-risk-dialog");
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
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Risk dialog");
    const composer = window.getByTestId("composer");
    await composer.fill("Clean the build folder.");
    await composer.press("Enter");
    const dialog = window.getByTestId("extension-dialog");
    await expect(dialog).toContainText("Run in the Pi sandbox?");
    await expect(dialog).toContainText("High risk: recursive delete");
    await expect(dialog).toContainText("Remove-Item -Recurse -Force");
    await dialog.getByTestId("extension-dialog-cancel").click();
    await expect(window.getByTestId("transcript")).toContainText("Command declined.");

    const audit = (await readFile(join(profile, "audit", "lifecycle.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const denial = audit.find(
      (event) =>
        event.event === "approval" && event.decision === "denied" && event.kind === "command",
    );
    expect(denial?.risk).toBe("high");
    expect(JSON.stringify(denial)).not.toContain("Remove-Item");
  } finally {
    await harness.close();
  }
});
