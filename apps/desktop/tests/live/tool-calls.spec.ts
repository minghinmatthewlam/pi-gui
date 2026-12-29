import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createNamedThread,
  getDesktopState,
  getRealAuthConfig,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

test("renders a real tool call item that expands and collapses from the transcript", async () => {
  test.setTimeout(180_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("tool-call-workspace");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    realAuthSourceDir: realAuth.sourceDir,
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Tool test");
    await chooseAgentPermissionMode(window, "Full access");

    const composer = window.getByTestId("composer");
    await composer.fill(
      "Use your bash or shell tool to run `pwd` before answering. After the tool finishes, reply with exactly TOOL_OK.",
    );
    await composer.press("Enter");

    await expect(
      window.locator(".timeline-item--assistant .message__content").last(),
    ).toContainText("TOOL_OK", { timeout: 150_000 });
    await expect
      .poll(async () => window.locator(".timeline-tool").count(), { timeout: 120_000 })
      .toBeGreaterThan(0);

    const toolItem = window.locator(".timeline-tool").first();
    const toolHeader = toolItem.locator(".timeline-tool__header");
    await expect(toolHeader).toHaveAttribute("aria-expanded", "false");

    await toolHeader.click();
    await expect(toolHeader).toHaveAttribute("aria-expanded", "true");
    await expect(toolItem.locator(".timeline-tool__body")).toBeVisible();
    await expect(toolItem.getByTestId("timeline-tool-output")).not.toHaveText("");

    await toolHeader.click();
    await expect(toolHeader).toHaveAttribute("aria-expanded", "false");
    await expect(toolItem.locator(".timeline-tool__body")).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("recovers clipped tool output after reopening the chat", async () => {
  test.setTimeout(180_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("saved-tool-output");
  const code = "PEARL-7138";
  // The bash tool runs PowerShell on Windows; both forms create the marker once
  // and print the long file to the tool result.
  const markerCommand =
    process.platform === "win32"
      ? "if (-not (Test-Path already-ran)) { New-Item already-ran | Out-Null; Get-Content once.txt }"
      : "test ! -e already-ran && touch already-ran && cat once.txt";
  await writeFile(
    join(workspace, "once.txt"),
    "ordinary filler ".repeat(375) + code + " ordinary filler".repeat(375),
  );
  const options = {
    initialWorkspaces: [workspace],
    testMode: "background" as const,
    realAuthSourceDir: realAuth.sourceDir!,
  };
  const first = await launchDesktop(profile, options);
  try {
    const window = await first.firstWindow();
    await createNamedThread(window, "Saved output");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill(
      `Run exactly this shell command once: ${markerCommand}. Then reply exactly CAPTURED. Do not inspect the output further.`,
    );
    await composer.press("Enter");
    await expect(window.locator(".timeline-item--assistant .message__content").last()).toHaveText(
      "CAPTURED",
      { timeout: 90_000 },
    );
    await expect
      .poll(async () => (await getDesktopState(window)).workspaces[0]?.sessions[0]?.status)
      .toBe("idle");
  } finally {
    await first.close();
  }
  const reopened = await launchDesktop(profile, options);
  try {
    const window = await reopened.firstWindow();
    const composer = window.getByTestId("composer");
    await composer.fill(
      "Use transcript_output to read 10 characters at offset 6000 from the saved shell result. Load it via tool_search if needed. Return those ten characters exactly, without any explanation. Do not run shell commands or read any files again.",
    );
    await composer.press("Enter");
    await expect(
      window.locator(".timeline-item--assistant .message__content").last(),
    ).toContainText(code, { timeout: 90_000 });
    const transcript = await getSelectedTranscript(window);
    const tools =
      transcript?.transcript.flatMap((item) => (item.kind === "tool" ? [item.toolName] : [])) ?? [];
    expect(tools.filter((name) => name === "bash" || name === "powershell")).toHaveLength(1);
    expect(tools).toContain("transcript_output");
  } finally {
    await reopened.close();
  }
});
