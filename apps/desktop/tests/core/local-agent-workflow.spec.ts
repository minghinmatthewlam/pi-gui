import { readFile, writeFile, mkdir } from "node:fs/promises";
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("local workflow loads scoped context, saves notes, journals duration and stops commands", async () => {
  test.setTimeout(120000);
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    step++;
    switch (step) {
      case 1:
        return { tool: "tool_search", args: { query: "task_checklist", limit: 1 } };
      case 2:
        return {
          tool: "task_checklist",
          args: {
            criteria: [{ id: "build", check: "The build passes" }],
            stage: "Implementing",
            next: "Check the build",
          },
        };
      case 3:
        return { tool: "read", args: { path: "src/input.txt" } };
      case 4:
        return { tool: "write", args: { path: "src/result.txt", content: "checked result" } };
      case 5:
        return { tool: "tool_search", args: { query: "project_verify", limit: 1 } };
      case 6:
        return { tool: "project_verify", args: { check: "build" } };
      case 7:
        return {
          tool: "task_checklist",
          args: {
            criteria: [
              {
                id: "build",
                check: "The build passes",
                status: "verified",
                evidence: "scripted-call-6",
              },
            ],
            stage: "Verified",
            next: "",
          },
        };
      case 8:
        return { tool: "tool_search", args: { query: "project_notes", limit: 1 } };
      case 9:
        return {
          tool: "project_notes",
          args: {
            action: "save",
            id: "build",
            text: "Use npm run build to check this project.",
            tags: ["build"],
            evidence: "scripted-call-6",
          },
        };
      case 10:
        return { tool: "project_notes", args: { action: "search", query: "build" } };
      case 11:
        return {
          tool: "bash",
          args: {
            command:
              "node -e \"require('fs').writeFileSync('timeout-pid.txt',String(process.pid));setInterval(()=>{},1000)\"",
            // Include native AppContainer/PowerShell startup before testing process-tree expiry.
            timeout: 8,
          },
        };
      case 12:
        return { text: "Checks and notes saved." };
      case 13:
        return {
          tool: "task_checklist",
          args: { resume: true, stage: "Checking follow-up", next: "Finish" },
        };
      case 14:
        return { text: "Resumed with build note." };
      case 15:
        return { tool: "project_verify", args: { check: "test" } };
      default:
        return { text: "Unexpected continuation." };
    }
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("local-agent-workflow");
  await mkdir(join(workspacePath, ".pi", "rules"), { recursive: true });
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await writeFile(join(workspacePath, "src", "input.txt"), "Source input");
  await writeFile(
    join(workspacePath, ".pi", "rules", "source.md"),
    "---\npaths: 'src/**'\n---\nWORKFLOW_RULE: preserve the exported name.",
  );
  await writeFile(
    join(workspacePath, "package.json"),
    JSON.stringify({
      scripts: {
        build: 'node -e "process.exit(0)"',
        test: "node -e \"require('fs').writeFileSync('stop-pid.txt',String(process.pid));setInterval(()=>{},1000)\"",
      },
    }),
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
  const options = {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1", PI_GUI_DEV_DIAGNOSTICS: "1" },
    testMode: "foreground" as const,
  };
  let harness = await launchDesktop(userDataDir, options);
  let stopPid: number | undefined;
  try {
    let window = await harness.firstWindow();
    const display = await harness.electronApp.evaluate(({ screen, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      return {
        actual: screen.getDisplayMatching(window.getBounds()).id,
        primary: screen.getPrimaryDisplay().id,
      };
    });
    if (process.env.PI_APP_TEST_DISPLAY === "secondary")
      expect(display.actual).not.toBe(display.primary);
    await createNamedThread(window, "Local workflow");
    await chooseAgentPermissionMode(window, "Approve for me");
    let composer = window.getByTestId("composer");
    await composer.fill("Implement the sample and check its build.");
    await composer.press("Enter");
    await waitForAutomaticRun(window);
    await expect(window.getByTestId("transcript")).toContainText("Checks and notes saved.");
    const tasksChip = window.getByTestId("goal-tasks-chip");
    await expect(tasksChip).toContainText(/0\/1/);
    await expect(window.locator('[data-card-key^="readiness-"]')).toHaveCount(0);
    await tasksChip.click();
    const taskList = window.getByTestId("goal-task-list");
    await expect(taskList).toContainText("Verified");
    await expect(taskList).toContainText("The build passes");
    await expect(taskList.locator('[data-status="pending"]')).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("tool-duration").first()).toBeVisible();
    expect(JSON.stringify(server.requests)).toContain("WORKFLOW_RULE");
    expect(JSON.stringify(server.requests)).toMatch(/timed out|timeout/i);
    const timedPid = Number(await readFile(join(workspacePath, "timeout-pid.txt"), "utf8"));
    await expect.poll(() => alive(timedPid)).toBe(false);
    const notes = JSON.parse(
      await readFile(join(workspacePath, ".pi", "project-notes.json"), "utf8"),
    ) as { notes: { source: { id: string } }[] };
    expect(notes.notes[0]?.source.id).toBe("scripted-call-6");
    const diagnostics = window.getByTestId("task-diagnostics");
    // The strip is dev-only (PI_GUI_DEV_DIAGNOSTICS=1): users never see it, while this test
    // still exercises the real component and its export path.
    await expect(diagnostics).toBeVisible();
    await diagnostics.locator("summary").click();
    await expect(diagnostics).toContainText("1 errors");
    const requestCount = server.requests.length;
    await harness.electronApp.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
    });
    await diagnostics.getByRole("button", { name: "Export diagnostic report…" }).click();
    await expect(diagnostics).toContainText("Save cancelled.");
    await harness.electronApp.evaluate(
      ({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      },
      test.info().outputPath("missing-directory", "report.json"),
    );
    await diagnostics.getByRole("button", { name: "Export diagnostic report…" }).click();
    await expect(diagnostics).toContainText("Report could not be saved:");
    const reportPath = test.info().outputPath("diagnostic-report.json");
    await harness.electronApp.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, reportPath);
    await diagnostics.getByRole("button", { name: "Export diagnostic report…" }).click();
    await expect(diagnostics).toContainText("Report saved.");
    const report = JSON.parse(await readFile(reportPath, "utf8")) as {
      statistics: { errors: number };
      operations: { tool: string; status: string }[];
    };
    expect(report.statistics.errors).toBe(1);
    expect(report.operations).toContainEqual(
      expect.objectContaining({ tool: "project_verify", status: "success" }),
    );
    expect(server.requests.length).toBe(requestCount);
    expect(server.requests[0]?.toolNames).not.toContain("project_verify");
    await window.screenshot({ path: test.info().outputPath("workflow-journal.png") });
    await harness.close();
    harness = await launchDesktop(userDataDir, options);
    window = await harness.firstWindow();
    composer = window.getByTestId("composer");
    await expect(window.getByTestId("tool-duration").first()).toBeVisible();
    const requestsBefore = server.requests.length;
    await composer.fill("Continue the task with the saved build note.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText("Resumed with build note.");
    // A restarted session may first run a recovery continuation; target the request that
    // carries the user's resume prompt instead of assuming it is the first new one.
    const resumedMessages =
      server.requests.find((request) =>
        JSON.stringify(request.messages).includes("Continue the task with the saved build note."),
      )?.messages ?? [];
    // The recovery continuation becomes the last message, so select the message that
    // actually carries the turn reference instead of assuming it is last.
    const resumed = JSON.stringify(
      resumedMessages.filter(
        (message) =>
          message.role === "system" || JSON.stringify(message).includes("Project reference data"),
      ),
    );
    // The timeout command created a source file after saving the note: retain it
    // on disk, but don't silently inject an outdated tool-derived fact.
    expect(resumed).not.toContain("Use npm run build to check this project.");
    expect(resumed).not.toContain("WORKFLOW_RULE");
    expect(resumed).toContain("Workspace recovery");
    const resumedTasksChip = window.getByTestId("goal-tasks-chip");
    await expect(resumedTasksChip).toBeVisible();
    await resumedTasksChip.click();
    await expect(window.getByTestId("goal-task-list")).toContainText("Checking follow-up");
    await window.keyboard.press("Escape");
    await composer.fill("Start the cancellable command.");
    await composer.press("Enter");
    await expect
      .poll(async () => {
        try {
          return await readFile(join(workspacePath, "stop-pid.txt"), "utf8");
        } catch {
          return "";
        }
      })
      .toMatch(/^\d+$/);
    stopPid = Number(await readFile(join(workspacePath, "stop-pid.txt"), "utf8"));
    await window.getByRole("button", { name: "Stop run", exact: true }).click();
    await expect.poll(() => alive(stopPid!)).toBe(false);
    await expect(window.getByRole("button", { name: "Stop run", exact: true })).toHaveCount(0);
    expect(server.requests.length).toBe(requestsBefore + 3);
    await window.screenshot({ path: test.info().outputPath("command-cancelled.png") });
  } finally {
    if (stopPid && alive(stopPid)) process.kill(stopPid);
    await harness.close();
    await server.close();
  }
});
