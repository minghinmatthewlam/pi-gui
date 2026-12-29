import { expect, test } from "@playwright/test";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createNamedThread,
  getDesktopState,
  getRealAuthConfig,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";
import { launchNativeWindowFixture } from "../helpers/native-window-fixture";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";
import {
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";

interface TimingEntry {
  kind: "phases" | "provider" | "tool" | "vision-helper";
  [key: string]: unknown;
}
interface SessionEntry {
  type?: string;
  timestamp?: string;
  id?: string;
  message?: {
    role?: string;
    toolName?: string;
    toolCallId?: string;
    isError?: boolean;
    content?: { type: string; text?: string }[];
  };
}

function parseTiming(stderr: string): TimingEntry[] {
  return stderr
    .split(/\r?\n/)
    .filter((line) => line.includes("[computer-use timing]"))
    .flatMap((line) => {
      const index = line.indexOf("[computer-use timing]");
      try {
        return [
          JSON.parse(line.slice(index + "[computer-use timing]".length).trim()) as TimingEntry,
        ];
      } catch {
        return [];
      }
    });
}

test("real provider round-trip and Computer Use phases for one native action", async () => {
  test.setTimeout(240_000);
  const auth = getRealAuthConfig();
  test.skip(!auth.enabled, auth.skipReason);
  if (!auth.sourceDir) throw new Error("Real provider configuration is required.");
  const provider = process.env.PI_GUI_PROVIDER ?? "opencode1";
  const model = process.env.PI_GUI_MODEL ?? "deepseek-v4.1-flash";
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("computer-use-latency");
  const fixture = await launchNativeWindowFixture();
  const stderr: string[] = [];
  let harness: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    harness = await launchDesktop(profile, {
      initialWorkspaces: [workspace],
      realAuthSourceDir: auth.sourceDir,
      enabledModels: [`${provider}/${model}`],
      testMode: "foreground",
      scrubProviderEnv: true,
      envOverrides: {
        PI_APP_TEST_DISPLAY: "secondary",
        PI_GUI_LOCAL_ONLY: "0",
        PI_GUI_COMPUTER_USE_TIMING: "1",
      },
    });
    harness.electronApp.process().stderr?.on("data", (chunk: Buffer) => {
      stderr.push(chunk.toString("utf8"));
    });
    harness.electronApp.process().stdout?.on("data", (chunk: Buffer) => {
      stderr.push(chunk.toString("utf8"));
    });
    const page = await harness.firstWindow();
    await createNamedThread(page, "CU latency");
    await chooseAgentPermissionMode(page, "Full access");
    const prompt = [
      "Operate exactly one application window with computer_use; do not use other tools.",
      `1) Call list with query "Pi any-window fixture" and remember the application window id.`,
      "2) Call start for that window_id (approval is on-screen; the test confirms it).",
      "3) In ONE computer_use call use action=batch with steps: first click the element labelled 'Fixture text' (coordinates from the start result), then type 'latency ok'. Do not split these into separate calls.",
      "4) Call finish in a separate call.",
      "Do not request images: text-only elements are enough. Reply DONE when finished.",
    ].join(" ");
    await page.getByTestId("composer").fill(prompt);
    await page.getByTestId("composer").press("Enter");
    const deadline = Date.now() + 200_000;
    while (Date.now() < deadline) {
      const dialog = page.getByTestId("extension-dialog");
      if (await dialog.isVisible()) {
        const text = await dialog.innerText();
        if (!text.includes("Computer Use") || !text.includes("application:"))
          throw new Error(`Unexpected approval dialog: ${text.slice(0, 300)}`);
        await dialog.getByTestId("extension-dialog-confirm").click();
      }
      const state = await getDesktopState(page);
      const session = state.workspaces
        .flatMap((w) => w.sessions)
        .find((entry) => entry.id === state.selectedSessionId);
      if (session?.status !== "running") break;
      await page.waitForTimeout(200);
    }
    const assistant = page.locator(".timeline-item--assistant .message__content").last();
    await expect(assistant).toContainText(/DONE/i, { timeout: 30_000 });
    await expect
      .poll(async () => readFile(fixture.output, "utf8").catch(() => ""), { timeout: 10_000 })
      .toBe("latency ok");

    const timing = parseTiming(stderr.join(""));
    const entries = (
      await Promise.all(
        (await readdir(join(profile, "agent", "sessions"), { recursive: true }))
          .filter((file) => file.endsWith(".jsonl"))
          .map((file) =>
            readFile(join(profile, "agent", "sessions", file), "utf8").catch(() => ""),
          ),
      )
    ).flatMap((log) =>
      log
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as SessionEntry),
    );
    const toolResults = entries.filter(
      (entry) => entry.message?.role === "toolResult" && entry.message.toolName === "computer_use",
    );
    const assistantMessages = entries.filter((entry) => entry.message?.role === "assistant");
    const payloads = toolResults.flatMap((entry) =>
      (entry.message?.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => {
          try {
            return JSON.parse(part.text ?? "") as Record<string, unknown>;
          } catch {
            return undefined;
          }
        })
        .filter((value): value is Record<string, unknown> => Boolean(value)),
    );
    const evidence = { timing, payloads, toolResults: toolResults.length };
    await writeFile(
      test.info().outputPath("latency-evidence.json"),
      JSON.stringify(evidence, null, 2),
    );
    console.log("LATENCY_EVIDENCE", JSON.stringify(evidence));
    // Local vision-helper latency on a real frame: cold start and warm call.
    const { defaultVisionAnalyzer, VISION_DESCRIPTION_PROMPT } =
      await import("@pi-gui/pi-sdk-driver/vision-helper");
    process.env.PI_GUI_VISION_DIR = join(auth.sourceDir, "vision-helper");
    const analyze = defaultVisionAnalyzer(auth.sourceDir);
    const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
    const frame = parseNativeComputerWindow(
      await nativeComputerRequest(helper, {
        action: "inspect",
        handle: fixture.info.handle,
        identity: fixture.info.identity,
        includeImage: true,
      }),
    );
    const visionTimings: number[] = [];
    let description = "";
    for (let run = 0; run < 2; run++) {
      const started = performance.now();
      description = await analyze(
        { type: "image", data: frame.image!, mimeType: "image/png" },
        VISION_DESCRIPTION_PROMPT,
      );
      visionTimings.push(Math.round((performance.now() - started) * 10) / 10);
    }
    const visionEvidence = { visionTimings, descriptionBytes: description.length };
    await writeFile(
      test.info().outputPath("vision-evidence.json"),
      JSON.stringify(visionEvidence, null, 2),
    );
    console.log("VISION_EVIDENCE", JSON.stringify(visionEvidence));
    expect(description.trim().length).toBeGreaterThan(0);

    expect(assistantMessages.length).toBeGreaterThanOrEqual(2);
    const providerPhase = timing.filter(
      (entry) => entry.kind === "provider" && entry.phase === "assistant_message_end",
    );
    expect(providerPhase.length).toBeGreaterThanOrEqual(1);
    expect(
      providerPhase.some(
        (entry) => typeof entry.requestToMessageMs === "number" && entry.requestToMessageMs > 0,
      ),
    ).toBe(true);
    const phases = timing.filter(
      (entry) => entry.kind === "phases" && typeof entry.action === "string",
    );
    expect(phases.length).toBeGreaterThanOrEqual(1);
    const batchPhase = phases.find((entry) => String(entry.action).startsWith("batch"));
    console.log(
      "LATENCY_SUMMARY",
      JSON.stringify({
        providerRounds: providerPhase.length,
        toolCalls: toolResults.length,
        phases: phases.map((entry) => ({ action: entry.action, totalMs: entry.totalMs })),
        batchPhase,
      }),
    );
    expect(batchPhase, "Model must use action=batch for click+type").toBeTruthy();
    const actionStarts = timing.filter((entry) => entry.kind === "tool" && entry.phase === "start");
    console.log(
      "LATENCY_ROUNDS",
      JSON.stringify(providerPhase.map((entry) => entry.requestToMessageMs)),
    );
    expect(payloads.length).toBeGreaterThanOrEqual(3);
    expect(payloads.some((payload) => Array.isArray(payload.changedElements))).toBe(true);
    expect(payloads.every((payload) => !("image" in payload))).toBe(true);
  } finally {
    await harness?.close();
    fixture.close();
  }
});
