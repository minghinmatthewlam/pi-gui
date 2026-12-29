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
import { chooseAgentPermissionMode, waitForAutomaticRun } from "../helpers/host-command-approval";

const GUID = "7108fe287d6073ca4a1bd68a4ff06c1b";

test("a repeated search for one literal is blocked instead of looping", async () => {
  test.setTimeout(120000);
  let searched = 0;
  const warmup = 'Write-Output "warmup"';
  const commands = [
    `Select-String -Path search.txt -Pattern ${GUID}`,
    `Get-Content search.txt | Select-String ${GUID}`,
    `Get-ChildItem -Filter search.txt | Select-String -Pattern ${GUID}`,
    `Get-Content search.txt | Select-Object -First 5 | Select-String ${GUID}`,
    `Get-ChildItem -Recurse -Filter *.txt | Select-String ${GUID}`,
  ];
  const blockedCommand = `Select-String -Path search.txt -Pattern ${GUID}; Write-Output "RUN-MARKER-6"`;
  const server = await startScriptedOpenAiServer((request) => {
    if (!request.toolNames.includes("bash")) return { text: "No shell is available." };
    searched += 1;
    // The sandbox prepares the workspace on its first command, which counts as a source
    // change; run it before the searches so that reset cannot hide the loop.
    if (searched === 1) return { tool: "bash", args: { command: warmup } };
    if (searched <= commands.length + 1)
      return { tool: "bash", args: { command: commands[searched - 2] } };
    if (searched === commands.length + 2)
      return { tool: "bash", args: { command: blockedCommand } };
    return { text: "The repeated search is blocked; recording the dead end." };
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("loop-guard");
  await writeFile(join(workspacePath, "search.txt"), "no identifier here\n");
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
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Loop guard");
    await chooseAgentPermissionMode(window, "Approve for me");
    const composer = window.getByTestId("composer");
    await composer.fill("Find which script owns that identifier.");
    await composer.press("Enter");
    await waitForAutomaticRun(window);
    const transcript = window.getByTestId("transcript");
    await expect(transcript).toContainText("The repeated search is blocked");
    // The sixth variant is denied before it runs: the guard reason reaches the model, and
    // the marker that would have printed on execution never does.
    expect(JSON.stringify(server.requests)).toContain("already ran 5 different ways");
    expect(JSON.stringify(server.requests)).not.toContain("RUN-MARKER-6");
    await expect(
      transcript.getByTestId("extension-card").filter({ hasText: "Recovery" }).first(),
    ).toContainText("Blocked; trying another path");
    await window.screenshot({ path: test.info().outputPath("loop-guard.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
