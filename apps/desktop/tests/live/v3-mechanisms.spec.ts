import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TimelineToolCall, TranscriptMessage } from "../../contracts/timeline-types";
import {
  createNamedThread,
  getDesktopState,
  getRealAuthConfig,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  type DesktopHarness,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

/**
 * Live verification for the v3 mechanism work (docs/opencode-task-completion-v3-tests.md):
 * argument repair wiring, the edit already-applied hint, and the no-hint negative case,
 * against the real local endpoint configured in the auth source's models.json.
 * PI_APP_TEST_DISPLAY=secondary per the repo instruction for visible checks on this host.
 *
 * The workspace defaults to an isolated temp directory; set PI_APP_TEST_WORKSPACE
 * to run against an existing project instead (its files are modified by the scenarios).
 */

const HINT_TEXT = "already present in the file";
const LAB_SUBDIR = "pi-gui-v3-lab";

async function launchV3(): Promise<{
  harness: DesktopHarness;
  window: Page;
  workspacePath: string;
}> {
  const realAuth = getRealAuthConfig();
  const provider = process.env.PI_GUI_PROVIDER?.trim() || "strata";
  const model = process.env.PI_GUI_MODEL?.trim() || "inkling-2-mini-gsq-rco-iq3_s";
  const workspacePath =
    process.env.PI_APP_TEST_WORKSPACE?.trim() || (await makeWorkspace("v3-mechanisms"));
  const userDataDir = await makeUserDataDir();
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
    realAuthSourceDir: realAuth.sourceDir,
    enabledModels: [`${provider}/${model}`],
  });
  const window = await harness.firstWindow();
  return { harness, window, workspacePath };
}

async function labFile(workspacePath: string, name: string, content: string) {
  const labDir = join(workspacePath, LAB_SUBDIR);
  await mkdir(labDir, { recursive: true });
  await writeFile(join(labDir, name), content, "utf8");
}

function toolItems(
  transcript: Awaited<ReturnType<typeof getSelectedTranscript>>,
): TimelineToolCall[] {
  return (
    transcript?.transcript.flatMap((item: TranscriptMessage) =>
      item.kind === "tool" ? [item] : [],
    ) ?? []
  );
}

function toolText(item: TimelineToolCall): string {
  return JSON.stringify({ input: item.input, output: item.output, status: item.status });
}

async function waitUntilIdle(window: Page, timeoutMs = 200_000) {
  await expect
    .poll(
      async () => {
        const state = await getDesktopState(window);
        const sessions = state.workspaces.flatMap((workspace) => workspace.sessions);
        return sessions.length > 0 && sessions.every((session) => session.status === "idle")
          ? "idle"
          : "busy";
      },
      { timeout: timeoutMs, intervals: [2_000, 5_000] },
    )
    .toBe("idle");
}

async function transcriptLength(window: Page): Promise<number> {
  return (await getSelectedTranscript(window))?.transcript.length ?? 0;
}

/**
 * Enter can land while the previous run is idle and the next one has not been
 * picked up yet, so "idle" alone proves nothing. Wait for the run to visibly
 * start (running status or transcript growth), then for idle, then for the
 * transcript to actually carry the new turn.
 */
async function sendAndFinish(window: Page, text: string) {
  const composer = window.getByTestId("composer");
  const before = await transcriptLength(window);
  await composer.fill(text);
  await composer.press("Enter");
  await expect
    .poll(
      async () => {
        const state = await getDesktopState(window);
        const running = state.workspaces
          .flatMap((workspace) => workspace.sessions)
          .some((session) => session.status !== "idle");
        return running || (await transcriptLength(window)) > before ? "started" : "pending";
      },
      { timeout: 30_000, intervals: [500, 1_000] },
    )
    .toBe("started");
  await waitUntilIdle(window);
  await expect
    .poll(async () => (await transcriptLength(window)) > before, {
      timeout: 30_000,
      intervals: [500, 1_000],
    })
    .toBe(true);
}

test("task_checklist records and verifies criteria without validation errors (S1 analog)", async () => {
  test.setTimeout(420_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3();
  try {
    await createNamedThread(window, "V3 checklist");
    await chooseAgentPermissionMode(window, "Full access");
    await sendAndFinish(
      window,
      `Use the task_checklist tool (load it via tool_search if needed) to record one criterion: {"id":"write","check":"hello-ui.txt exists with content CHECKPOINT-UI","status":"pending"}. Then create file ${LAB_SUBDIR}/hello-ui.txt with content CHECKPOINT-UI. Do not use code mode, scripts or any tool named "code": you must call the write tool directly. Then use task_checklist again to set that criterion to status "verified" with evidence set to the tool call ID of the successful write. Reply DONE when finished.`,
    );

    const transcript = await getSelectedTranscript(window);
    const tools = toolItems(transcript);
    const checklists = tools.filter((item) => item.toolName === "task_checklist");
    const flattened = JSON.stringify(transcript);
    expect(checklists.length, "expected a task_checklist call").toBeGreaterThanOrEqual(1);
    expect(flattened).not.toContain("Validation failed for tool");
    const verified = JSON.stringify(checklists.at(-1));
    expect(verified, "the checklist must end verified with evidence").toContain("verified");
    expect(verified).toContain("evidence");
    // The strongest proof of the tool path is the real file effect.
    const written = await readFile(join(workspacePath, LAB_SUBDIR, "hello-ui.txt"), "utf8");
    expect(written.trim()).toBe("CHECKPOINT-UI");
  } finally {
    await harness.close();
  }
});

test("re-applying an applied edit surfaces the already-applied hint (S7)", async () => {
  test.setTimeout(420_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3();
  try {
    await labFile(workspacePath, "note-hint.txt", "alpha beta gamma\n");
    await createNamedThread(window, "V3 hint");
    await chooseAgentPermissionMode(window, "Full access");
    await sendAndFinish(
      window,
      `In file ${LAB_SUBDIR}/note-hint.txt use the edit tool to replace 'alpha' with 'ALPHA'. Reply DONE after the edit succeeds.`,
    );

    await sendAndFinish(
      window,
      `Do not read any file and do not check anything first. Immediately call the edit tool on ${LAB_SUBDIR}/note-hint.txt with oldText 'alpha' and newText 'ALPHA'. After the tool returns, report the tool result text verbatim in your reply.`,
    );

    const transcript = await getSelectedTranscript(window);
    const tools = toolItems(transcript);
    const failedEdits = tools.filter((item) => item.toolName === "edit" && item.status === "error");
    expect(failedEdits.length, "expected the second edit to fail").toBeGreaterThanOrEqual(1);
    const hinted = failedEdits.filter((item) => toolText(item).includes(HINT_TEXT));
    expect(hinted.length, "expected the hint on the failed edit").toBeGreaterThanOrEqual(1);
    expect(toolText(hinted[0])).toContain("Do not re-apply");
  } finally {
    await harness.close();
  }
});

test("a genuinely missing replacement does not get the hint (S8)", async () => {
  test.setTimeout(420_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3();
  try {
    await labFile(workspacePath, "note-plain.txt", "delta epsilon zeta\n");
    await createNamedThread(window, "V3 no-hint");
    await chooseAgentPermissionMode(window, "Full access");
    await sendAndFinish(
      window,
      `In file ${LAB_SUBDIR}/note-plain.txt use the edit tool to replace 'iota' with 'IOTA'. Report the tool result verbatim in your reply and stop.`,
    );

    const transcript = await getSelectedTranscript(window);
    const tools = toolItems(transcript);
    const failedEdits = tools.filter((item) => item.toolName === "edit" && item.status === "error");
    expect(failedEdits.length, "expected the edit to fail").toBeGreaterThanOrEqual(1);
    expect(toolText(failedEdits[0])).toContain("Could not find");
    expect(JSON.stringify(transcript)).not.toContain(HINT_TEXT);
  } finally {
    await harness.close();
  }
});

test("read-only codemode preserves verified readiness on the real local model", async () => {
  test.setTimeout(420_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3();
  try {
    await mkdir(join(workspacePath, ".pi"), { recursive: true });
    await writeFile(
      join(workspacePath, ".pi", "tool-search.json"),
      '{"preloadPercent":100}',
      "utf8",
    );
    await labFile(workspacePath, "codemode-keep.txt", "KEEP-ME\n");
    await createNamedThread(window, "Read-only codemode readiness");
    await chooseAgentPermissionMode(window, "Full access");
    await sendAndFinish(
      window,
      `Use project_verify (load it via tool_search if needed) with {"check":"files","files":[{"path":"${LAB_SUBDIR}/codemode-keep.txt","contains":"KEEP-ME"}]}. Then call task_checklist (load it via tool_search if needed) with resume:true and criteria [{"id":"keep","check":"${LAB_SUBDIR}/codemode-keep.txt exists with content KEEP-ME","status":"verified","evidence":"the tool call ID of that successful project_verify call"}]. Reply CHECKLIST_DONE when finished.`,
    );
    const tasksChip = window.getByTestId("goal-tasks-chip");
    await expect(tasksChip).toContainText(/1\/1/);
    await expect(window.locator('[data-card-key^="readiness-"]')).toHaveCount(0);

    await sendAndFinish(
      window,
      `Use codemode (load it via tool_search if needed) to run a read-only script: return ALL_TOOLS.length; do not call any tools.* functions and do not change any files. Reply CODEMODE_READ_ONLY_DONE.`,
    );
    const transcript = await getSelectedTranscript(window);
    const tools = toolItems(transcript);
    expect(tools.some((item) => item.toolName === "codemode")).toBe(true);
    await expect(tasksChip).toContainText(/1\/1/);
    await expect(window.locator('[data-card-key^="readiness-"]')).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("an interrupted goal resumes on the next user turn on the real local model", async () => {
  test.setTimeout(180_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window } = await launchV3();
  try {
    await createNamedThread(window, "Interrupted goal resume");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    const send = window.getByTestId("send");
    const goal = window.locator('[data-card-key="pi-gui.goal"]');
    await composer.fill(
      "/goal Wait for my verification; do not change files and do not call goal_status.",
    );
    await composer.press("Enter");
    await expect(send).toHaveAttribute("data-action", "stop", { timeout: 20_000 });
    await send.click();
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("paused", {
      timeout: 20_000,
    });
    await expect(send).toHaveAttribute("data-action", "send", { timeout: 20_000 });
    await composer.fill(
      "Continue the same goal. Reply CONTINUED only and do not call goal_status.",
    );
    await composer.press("Enter");
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("active", {
      timeout: 20_000,
    });
  } finally {
    await harness.close();
  }
});
