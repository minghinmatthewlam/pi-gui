import { expect, test } from "@playwright/test";
import {
  getDesktopState,
  getRealAuthConfig,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

function assistantMessages(
  transcript: Awaited<ReturnType<typeof getSelectedTranscript>>,
): string[] {
  return (transcript?.transcript ?? [])
    .filter(
      (item): item is Extract<typeof item, { kind: "message" }> =>
        item.kind === "message" && item.role === "assistant",
    )
    .map((item) => item.text.trim());
}

test("sends a message during a running turn immediately as steer without a queued panel", async () => {
  test.setTimeout(240_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("queued-messages-live");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    realAuthSourceDir: realAuth.sourceDir,
  });

  try {
    const window = await harness.firstWindow();

    await window
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await chooseAgentPermissionMode(window, "Full access");
    await window.getByLabel("New thread prompt").fill(
      // One line so the same prompt works in bash and in the Windows PowerShell tool.
      "Use your bash or shell tool to run `python -c \"import time; print('queue-start'); time.sleep(8); print('queue-end')\"` and, after the tool call, reply with exactly BASELINE_DONE.",
    );
    await window.getByRole("button", { name: "Start thread" }).click();

    await expect
      .poll(
        async () => {
          const state = await getDesktopState(window);
          return state.workspaces[0]?.sessions[0]?.status ?? "";
        },
        { timeout: 60_000 },
      )
      .toBe("running");

    const composer = window.getByTestId("composer");
    const sendButton = window.getByTestId("send");
    await expect(sendButton).toHaveAttribute("aria-label", "Stop run");

    await composer.fill(
      "Change your pending final answer for the current run to exactly STEER_DONE.",
    );
    await expect(sendButton).toHaveAttribute("aria-label", "Send message");
    await composer.press("Enter");
    await expect(window.getByTestId("queued-composer-messages")).toHaveCount(0);
    await expect(window.getByTestId("queued-composer-message")).toHaveCount(0);
    await expect(window.getByTestId("transcript")).toContainText("STEER_DONE");

    await expect
      .poll(
        async () => {
          const messages = assistantMessages(await getSelectedTranscript(window)).join("\n");
          return messages.includes("STEER_DONE");
        },
        { timeout: 180_000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => {
          const state = await getDesktopState(window);
          return state.workspaces[0]?.sessions[0]?.status ?? "";
        },
        { timeout: 180_000 },
      )
      .toBe("idle");

    const finalAssistantText = assistantMessages(await getSelectedTranscript(window)).join("\n");
    expect(finalAssistantText).toContain("STEER_DONE");
    expect(finalAssistantText.includes("BASELINE_DONE")).toBe(false);
    await expect(window.getByTestId("queued-composer-messages")).toHaveCount(0);
  } finally {
    await harness.close();
  }
});
