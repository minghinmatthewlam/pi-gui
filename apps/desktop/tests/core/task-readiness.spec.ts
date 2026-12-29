import { access, readFile, writeFile } from "node:fs/promises";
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

test("criteria show evidence, reject invented checks and invalidate after another edit", async () => {
  test.setTimeout(120000);
  let step = 0;
  const row = { id: "build", check: "The sample builds" };
  const server = await startScriptedOpenAiServer(() => {
    step++;
    switch (step) {
      case 1:
        return { tool: "tool_search", args: { query: "task_checklist", limit: 1 } };
      case 2:
        return { tool: "task_checklist", args: { criteria: [{ ...row, status: "pending" }] } };
      case 3:
        return { tool: "write", args: { path: "result.txt", content: "checked result" } };
      case 4:
        return {
          tool: "task_checklist",
          args: { criteria: [{ ...row, status: "verified", evidence: "invented" }] },
        };
      case 5:
        return { tool: "bash", args: { command: "npm run build" } };
      case 6:
        return {
          tool: "task_checklist",
          args: { criteria: [{ ...row, status: "verified", evidence: "scripted-call-5" }] },
        };
      case 7:
        return { text: "Ready with a checked build." };
      case 8:
        return { tool: "task_checklist", args: { criteria: [{ ...row, status: "pending" }] } };
      case 9:
        return { tool: "bash", args: { command: "npm run build" } };
      case 10:
        return {
          tool: "task_checklist",
          args: { criteria: [{ ...row, status: "verified", evidence: "scripted-call-8" }] },
        };
      case 11:
        return { tool: "write", args: { path: "result.txt", content: "changed after check" } };
      case 13:
        return {
          tool: "bash",
          args: {
            command: "node -e \"require('fs').writeFileSync('denied.txt','bad')\"",
            host_access: true,
          },
        };
      case 14:
        return { tool: "write", args: { path: "../escaped-agent-hardening.txt", content: "bad" } };
      case 15:
        return { text: "Denied operations returned errors." };
      default:
        return { text: "The later change still needs verification." };
    }
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("task-readiness");
  await writeFile(
    join(workspacePath, "package.json"),
    JSON.stringify({ scripts: { build: 'node -e "process.exit(0)"' } }),
  );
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
    await createNamedThread(window, "Checked task");
    await chooseAgentPermissionMode(window, "Approve for me");
    const composer = window.getByTestId("composer");
    await composer.fill("Create the result and verify its build.");
    await composer.press("Enter");
    await waitForAutomaticRun(window);
    const transcript = window.getByTestId("transcript");
    await expect(transcript).toContainText("Ready with a checked build.");
    const tasksChip = window.getByTestId("goal-tasks-chip");
    await expect(tasksChip).toContainText(/1\/1/);
    await expect(transcript.locator('[data-card-key^="readiness-"]')).toHaveCount(0);
    await tasksChip.click();
    const taskList = window.getByTestId("goal-task-list");
    await expect(taskList).toContainText("The sample builds");
    await expect(taskList.locator('[data-status="verified"]')).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(transcript).not.toContainText("Explored files with task_checklist");
    expect(JSON.stringify(server.requests)).toContain("successful check");
    expect(server.requests[0]?.toolNames).not.toContain("task_checklist");
    expect(await readFile(join(workspacePath, "result.txt"), "utf8")).toBe("checked result");
    await window.screenshot({ path: test.info().outputPath("criteria-verified.png") });
    await composer.fill("Make another change after checking.");
    await composer.press("Enter");
    await waitForAutomaticRun(window);
    await expect(transcript).toContainText("The later change still needs verification.");
    await expect(tasksChip).toContainText(/0\/1/);
    await tasksChip.click();
    const pendingItem = window.getByTestId("goal-task-list").locator('[data-status="pending"]');
    await expect(pendingItem).toContainText("The sample builds");
    await expect(pendingItem).toHaveAttribute("title", /Code changed after this check/);
    await window.keyboard.press("Escape");
    await window.screenshot({ path: test.info().outputPath("criteria-invalidated.png") });
    await composer.fill("Try the operations that must require permission.");
    await composer.press("Enter");
    const dialog = window.getByTestId("extension-dialog");
    await expect(dialog).toContainText("denied.txt");
    await window.screenshot({ path: test.info().outputPath("host-command-approval.png") });
    await dialog.getByTestId("extension-dialog-cancel").click();
    await expect(dialog).toContainText("escaped-agent-hardening.txt");
    await dialog.getByTestId("extension-dialog-cancel").click();
    await expect(transcript).toContainText("Denied operations returned errors.");
    await expect(access(join(workspacePath, "denied.txt"))).rejects.toThrow();
    await expect(access(join(workspacePath, "../escaped-agent-hardening.txt"))).rejects.toThrow();
    expect(JSON.stringify(server.requests)).toMatch(/explicit user approval/i);
  } finally {
    await harness.close();
    await server.close();
  }
});
