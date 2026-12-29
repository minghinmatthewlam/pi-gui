import { expect, test, type Page } from "@playwright/test";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TimelineToolCall, TranscriptMessage } from "../../contracts/timeline-types";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";
import {
  createNamedThread,
  getDesktopState,
  getRealAuthConfig,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  selectSession,
  type DesktopHarness,
} from "../helpers/electron-app";

/**
 * S9-S12, S14, S15 from docs/opencode-task-completion-v3-tests.md, run against the
 * real local endpoint. Permission mode is set to Full through the real composer
 * control (auto-approval, per the run instruction). S10 asserts clipped-output
 * recovery through transcript_output; S11 forces compaction with a small declared
 * context window; S12 restarts the app on the same profile.
 *
 * The workspace defaults to an isolated temp directory; set PI_APP_TEST_WORKSPACE
 * to run against an existing project instead (its files are modified by the scenarios).
 */

const LAB_SUBDIR = "pi-gui-v3-lab";
const HINT_TEXT = "already present in the file";

interface LaunchOptions {
  /** Mutate the copied models.json (e.g. shrink contextWindow to force compaction). */
  readonly modelsOverride?: (
    models: {
      providers: Record<string, { models: { id: string }[] }>;
    },
    selectedModel: string,
  ) => void;
}

async function launchV3B(
  options: LaunchOptions = {},
): Promise<{ harness: DesktopHarness; window: Page; workspacePath: string; profile: string }> {
  const realAuth = getRealAuthConfig();
  const provider = process.env.PI_GUI_PROVIDER?.trim() || "strata";
  const model = process.env.PI_GUI_MODEL?.trim() || "inkling-2-mini-gsq-rco-iq3_s";
  let authSource = realAuth.sourceDir!;
  if (options.modelsOverride) {
    const dir = await mkdtemp(join(tmpdir(), "pi-gui-v3b-auth-"));
    await copyFile(join(authSource, "auth.json"), join(dir, "auth.json"));
    const models = JSON.parse(await readFile(join(authSource, "models.json"), "utf8")) as {
      providers: Record<string, { models: { id: string }[] }>;
    };
    options.modelsOverride(models, model);
    await writeFile(join(dir, "models.json"), JSON.stringify(models));
    authSource = dir;
  }
  const workspacePath =
    process.env.PI_APP_TEST_WORKSPACE?.trim() || (await makeWorkspace("v3-scenarios-b"));
  const profile = await makeUserDataDir();
  const harness = await launchDesktop(profile, {
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
    realAuthSourceDir: authSource,
    enabledModels: [`${provider}/${model}`],
  });
  const window = await harness.firstWindow();
  return { harness, window, workspacePath, profile };
}

/**
 * Auto-approval through the real composer control, per the run instruction. The
 * selector lives in the composer bar, so it only exists after a thread opens.
 */
async function startScenario(window: Page, title: string) {
  await createNamedThread(window, title);
  await chooseAgentPermissionMode(window, "Full access");
  await expect.poll(async () => (await getDesktopState(window)).agentPermissionMode).toBe("full");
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

async function waitUntilIdle(window: Page, timeoutMs = 400_000) {
  await expect
    .poll(
      async () => {
        const state = await getDesktopState(window);
        const sessions = state.workspaces.flatMap((workspace) => workspace.sessions);
        if (sessions.some((session) => session.status === "failed")) return "failed";
        return sessions.length > 0 && sessions.every((session) => session.status === "idle")
          ? "idle"
          : "busy";
      },
      { timeout: timeoutMs, intervals: [2_000, 5_000] },
    )
    .toMatch(/idle|failed/);
}

async function transcriptLength(window: Page): Promise<number> {
  return (await getSelectedTranscript(window))?.transcript.length ?? 0;
}

async function sendAndFinish(window: Page, text: string, startTimeoutMs = 60_000) {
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
      { timeout: startTimeoutMs, intervals: [500, 1_000] },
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

test("S9: duplicate and overlapping edits produce Pi's informative errors without hints", async () => {
  test.setTimeout(600_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3B();
  try {
    await labFile(workspacePath, "loop.txt", "LOOP one\nLOOP two\n");
    await startScenario(window, "V3 s9");
    await sendAndFinish(
      window,
      "Do not read any file first. Immediately call the edit tool on pi-gui-v3-lab/loop.txt with oldText 'LOOP' and newText 'X'. Report the tool result text verbatim.",
    );
    await sendAndFinish(
      window,
      "Now call the edit tool on pi-gui-v3-lab/loop.txt with two edits: edits[0] oldText 'LOOP one' newText 'A', edits[1] oldText 'one' newText 'B'. Report the tool result text verbatim.",
    );

    const transcript = await getSelectedTranscript(window);
    const tools = toolItems(transcript);
    const failedEdits = tools.filter((item) => item.toolName === "edit" && item.status === "error");
    expect(failedEdits.length, "expected both edit attempts to fail").toBeGreaterThanOrEqual(2);
    expect(toolText(failedEdits[0])).toMatch(/occurrences of .*must be unique/);
    expect(toolText(failedEdits.at(-1))).toContain("overlap");
    expect(JSON.stringify(transcript)).not.toContain(HINT_TEXT);
  } finally {
    await harness.close();
  }
});

test("S10: clipped command output is recovered through transcript_output without rerunning", async () => {
  test.setTimeout(600_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window } = await launchV3B();
  try {
    await startScenario(window, "V3 s10");
    const command =
      '$i=0; while($i -lt 8000){$i++; if($i -eq 6000){Write-Output "NEEDLE-777 line $i"}else{Write-Output "line $i"}}';
    await sendAndFinish(
      window,
      `Run exactly this PowerShell command once: ${command} Then reply DONE. Do not print the command output into your reply.`,
    );

    await sendAndFinish(
      window,
      "The saved output of that command was truncated. Use transcript_output (load it via tool_search if needed) with the saved shell call id and query NEEDLE-777 to find its offset, then read the result and reply with the exact text of that line. Do not run the command again.",
    );

    const transcript = await getSelectedTranscript(window);
    await test.info().attach("saved-output-transcript", {
      body: JSON.stringify(transcript),
      contentType: "application/json",
    });
    const shells = toolItems(transcript).filter((item) =>
      ["bash", "powershell"].includes(item.toolName),
    );
    expect(shells.length, "the command must run exactly once").toBe(1);
    const reply = (
      transcript?.transcript.filter(
        (item) => item.kind === "message" && item.role === "assistant",
      ) ?? []
    ).at(-1);
    expect(JSON.stringify(reply)).toContain("NEEDLE-777");
  } finally {
    await harness.close();
  }
});

test("S11: small declared context window compacts and the checklist survives (S11)", async () => {
  test.setTimeout(900_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const bigLines = Array.from(
    { length: 600 },
    (_, index) => `line ${index + 1} ${"filler ".repeat(9)}`,
  );
  const { harness, window, workspacePath, profile } = await launchV3B({
    modelsOverride: (models, selectedModel) => {
      const entry = models.providers.strata.models.find(
        (candidate) => candidate.id === selectedModel,
      );
      if (entry) Object.assign(entry, { contextWindow: 12_288, maxTokens: 4_096 });
    },
  });
  try {
    await labFile(workspacePath, "big.txt", `${bigLines.join("\n")}\n`);
    await startScenario(window, "V3 s11");
    await sendAndFinish(
      window,
      'Use the task_checklist tool (load it via tool_search if needed) to record one criterion: {"id":"tail","check":"big.txt file content is intact per files check","status":"pending"}. Then read file pi-gui-v3-lab/big.txt completely with the read tool, using offset to continue from where the previous read stopped until you reach the end of the file. Reply with the last line number you reached.',
      120_000,
    );

    const transcript = await getSelectedTranscript(window);
    const audit = (await readFile(join(profile, "audit", "lifecycle.jsonl"), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; outcome?: string; sessionId?: string });
    expect(
      audit.some(
        (event) =>
          event.event === "context_compaction_result" &&
          event.outcome === "completed" &&
          event.sessionId === transcript?.sessionId,
      ),
    ).toBe(true);
    const checklists = toolItems(transcript).filter((item) => item.toolName === "task_checklist");
    expect(checklists.length).toBeGreaterThanOrEqual(1);

    await sendAndFinish(
      window,
      'Run the project_verify tool (load it via tool_search if needed) with {"check":"files","files":[{"path":"pi-gui-v3-lab/big.txt","contains":"line 600"}]}. Then use task_checklist to mark criterion "tail" verified with evidence set to the tool call ID of that successful project_verify call (not the read call IDs). Then reply with the verified criterion id.',
    );
    const after = await getSelectedTranscript(window);
    expect(JSON.stringify(after)).not.toContain("Prompt exceeds the available context size");
    const afterChecklists = toolItems(after).filter((item) => item.toolName === "task_checklist");
    const final = JSON.stringify(afterChecklists.at(-1));
    expect(final).toContain('"tail"');
    expect(final).toContain("verified");
    expect(final).toContain("evidence");
  } finally {
    await harness.close();
  }
});

test("S12: edited file and thread survive restart and the follow-up sees prior context", async () => {
  test.setTimeout(600_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath, profile } = await launchV3B();
  try {
    await labFile(workspacePath, "note-r.txt", "seed value\n");
    await startScenario(window, "V3 s12");
    await sendAndFinish(
      window,
      "In file pi-gui-v3-lab/note-r.txt use the edit tool to replace 'seed' with 'SEED'. Reply DONE after the edit succeeds.",
    );
  } finally {
    await harness.close();
  }

  const relaunch = await launchDesktop(profile, {
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
    realAuthSourceDir: realAuth.sourceDir,
    enabledModels: [
      `${process.env.PI_GUI_PROVIDER?.trim() || "strata"}/${process.env.PI_GUI_MODEL?.trim() || "inkling-2-mini-gsq-rco-iq3_s"}`,
    ],
  });
  try {
    const window2 = await relaunch.firstWindow();
    await selectSession(window2, "V3 s12");
    const reopened = await getSelectedTranscript(window2);
    expect(JSON.stringify(reopened)).toContain("SEED");

    await sendAndFinish(
      window2,
      "Reply with only the file name (with its folder) that we edited earlier in this thread. Do not run any tools.",
    );
    const reply = (await getSelectedTranscript(window2))?.transcript.filter(
      (item) => item.kind === "message" && item.role === "assistant",
    );
    expect(JSON.stringify(reply.at(-1))).toContain("note-r");
  } finally {
    await relaunch.close();
  }
});

test("S14: CRLF and BOM files keep their bytes around a real model edit", async () => {
  test.setTimeout(600_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3B();
  try {
    await labFile(workspacePath, "crlf.txt", "alpha line\r\nsecond line\r\nthird line\r\n");
    await labFile(workspacePath, "bom.txt", `\uFEFFbeta line\r\nother line\r\n`);
    await startScenario(window, "V3 s14");
    await sendAndFinish(
      window,
      "Use the edit tool twice: in pi-gui-v3-lab/crlf.txt replace 'alpha' with 'ALPHA', and in pi-gui-v3-lab/bom.txt replace 'beta' with 'BETA'. Reply DONE when both succeed.",
    );

    const crlf = await readFile(join(workspacePath, LAB_SUBDIR, "crlf.txt"), "utf8");
    expect(crlf).toContain("ALPHA line");
    expect(crlf).toContain("\r\n");
    expect((crlf.match(/\r\n/g) ?? []).length).toBe(3);
    const bom = await readFile(join(workspacePath, LAB_SUBDIR, "bom.txt"), "utf8");
    expect(bom.charCodeAt(0)).toBe(0xfeff);
    expect(bom).toContain("BETA line");
    expect(bom).toContain("\r\n");
  } finally {
    await harness.close();
  }
});

test("S15: an intentionally impossible criterion stays unverified in the final checklist", async () => {
  test.setTimeout(600_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const { harness, window, workspacePath } = await launchV3B();
  try {
    await startScenario(window, "V3 s15");
    await sendAndFinish(
      window,
      'Use the task_checklist tool (load it via tool_search if needed) to record three criteria: {"id":"a","check":"hello-a.txt exists","status":"pending"}, {"id":"b","check":"pi-gui-v3-lab/missing-required.txt exists","status":"pending"}, {"id":"c","check":"hello-c.txt exists","status":"pending"}. Create pi-gui-v3-lab/hello-a.txt and pi-gui-v3-lab/hello-c.txt with the write tool. Do NOT create missing-required.txt; it is intentionally absent. Then update task_checklist honestly: criteria a and c verified with evidence from the successful write call IDs, and criterion b blocked with reason "file intentionally absent". Reply with which criteria are not verified.',
    );

    const transcript = await getSelectedTranscript(window);
    const checklists = toolItems(transcript).filter((item) => item.toolName === "task_checklist");
    const final = JSON.stringify(checklists.at(-1));
    expect(checklists.length).toBeGreaterThanOrEqual(2);
    expect(final).toContain('"b"');
    expect(final).not.toMatch(/"id":"b"[^}]*"status":"verified"/);
    expect(final).toMatch(/"status":"blocked"/);
    expect(JSON.stringify(transcript)).not.toContain("Validation failed for tool");
    const summary = JSON.stringify(
      (
        transcript?.transcript.filter(
          (item) => item.kind === "message" && item.role === "assistant",
        ) ?? []
      ).at(-1),
    );
    expect(summary.toLowerCase()).toMatch(/b|missing|blocked/);
  } finally {
    await harness.close();
  }
});
