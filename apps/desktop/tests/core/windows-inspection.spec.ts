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
import { chooseAgentPermissionMode, waitForAutomaticRun } from "../helpers/host-command-approval";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("Windows inspection uses PowerShell through both shell names and gives actionable missing-path hints", async () => {
  test.skip(process.platform !== "win32");
  const workspace = await makeWorkspace("windows-inspection");
  const source = "export const inspectionEntry = 42;\n";
  await writeFile(join(workspace, "entry.ts"), source);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    switch (++step) {
      case 1:
        return { tool: "bash", args: { command: "Get-ChildItem -File -Name" } };
      case 2:
        return { tool: "read", args: { path: "missing-readme.md" } };
      case 3:
        return { tool: "powershell", args: { command: "Get-ChildItem -File -Name" } };
      case 4:
        return { tool: "project_pointers", args: { query: "inspectionEntry" } };
      case 5:
        return { tool: "read", args: { path: "entry.ts" } };
      default:
        return {
          text: "Inspection completed: entry.ts contains inspectionEntry; source unchanged.",
        };
    }
  });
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
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Windows inspection");
    await chooseAgentPermissionMode(window, "Full access");
    await window
      .getByTestId("composer")
      .fill(
        "Inspect the project, identify its entry and checks with file references. Do not change any files.",
      );
    await window.getByTestId("composer").press("Enter");
    await waitForAutomaticRun(window);
    await expect(window.getByTestId("transcript")).toContainText("Inspection completed:");
    const results = server.requests
      .at(-1)!
      .messages.filter((message) => message.role === "tool")
      .map((message) => message.content);
    expect(results[0]).toContain("entry.ts");
    expect(results[1]).toContain("powershell (Get-ChildItem -Force)");
    expect(results[2]).toContain("entry.ts");
    expect(results[3]).toContain("entry.ts:1:");
    expect(results[4]).toContain("inspectionEntry");
    expect(JSON.stringify(results)).not.toMatch(/wsl\.exe|Command exited with code/);
    expect(await readFile(join(workspace, "entry.ts"), "utf8")).toBe(source);
    expect(step).toBe(6);
    await window.screenshot({ path: test.info().outputPath("windows-inspection.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
