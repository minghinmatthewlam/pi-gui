import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type {
  SessionDriverEvent,
  SessionQueuedMessage,
  SessionRef,
  WorkspaceRef,
} from "@pi-gui/session-driver";
import {
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForWorkspaceByPath,
  writeProjectExtension,
} from "../helpers/electron-app";

async function selectedSessionContext(window: Parameters<typeof getDesktopState>[0]): Promise<{
  readonly sessionRef: SessionRef;
  readonly workspace: WorkspaceRef;
  readonly title: string;
}> {
  const state = await getDesktopState(window);
  const workspace = state.workspaces.find((entry) => entry.id === state.selectedWorkspaceId);
  if (!workspace) throw new Error("Expected a selected workspace");
  const session = workspace.sessions.find((entry) => entry.id === state.selectedSessionId);
  if (!session) throw new Error("Expected a selected session");
  return {
    sessionRef: { workspaceId: workspace.id, sessionId: session.id },
    workspace: { workspaceId: workspace.id, path: workspace.path, displayName: workspace.name },
    title: session.title,
  };
}

async function emitRunningSnapshot(
  harness: Awaited<ReturnType<typeof launchDesktop>>,
  window: Parameters<typeof getDesktopState>[0],
  queuedMessages: readonly SessionQueuedMessage[],
): Promise<void> {
  const context = await selectedSessionContext(window);
  const timestamp = new Date().toISOString();
  const event: Extract<SessionDriverEvent, { type: "sessionUpdated" }> = {
    type: "sessionUpdated",
    sessionRef: context.sessionRef,
    timestamp,
    runId: "queued-messages-core-run",
    snapshot: {
      ref: context.sessionRef,
      workspace: context.workspace,
      title: context.title,
      status: "running",
      updatedAt: timestamp,
      preview: "Working…",
      runningRunId: "queued-messages-core-run",
      queuedMessages,
    },
  };
  await emitTestSessionEvent(harness, event);
}

async function emitQueuedMessageStarted(
  harness: Awaited<ReturnType<typeof launchDesktop>>,
  window: Parameters<typeof getDesktopState>[0],
  message: SessionQueuedMessage,
  remainingQueuedMessages: readonly SessionQueuedMessage[],
): Promise<void> {
  const context = await selectedSessionContext(window);
  const event: Extract<SessionDriverEvent, { type: "queuedMessageStarted" }> = {
    type: "queuedMessageStarted",
    sessionRef: context.sessionRef,
    timestamp: new Date().toISOString(),
    message,
  };
  await emitTestSessionEvent(harness, event);
  await emitRunningSnapshot(harness, window, remainingQueuedMessages);
}

const OPEN_REPLY_PROVIDER = "open-reply";
const openReplyProvider = (calledFile: string) => String.raw`
import { writeFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export default function openReplyProvider(pi) {
  pi.registerProvider("${OPEN_REPLY_PROVIDER}", {
    baseUrl: "http://127.0.0.1:9/never-contact",
    apiKey: "LOCAL_TEST_CANARY",
    api: "${OPEN_REPLY_PROVIDER}",
    models: [{
      id: "open",
      name: "Open reply",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200000,
      maxTokens: 4096,
    }],
    streamSimple(model, _context, options) {
      const stream = createAssistantMessageEventStream();
      writeFileSync(${JSON.stringify(calledFile)}, "called");
      options?.signal?.addEventListener("abort", () => {
        const aborted = {
          role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "aborted", timestamp: Date.now(),
        };
        stream.push({ type: "error", reason: "aborted", error: aborted });
      });
      return stream;
    },
  });
}
`;

test("composer steers immediately while running and never shows a queued panel", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("queued-messages-timeline");
  const called = join(userDataDir, "model-called");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: OPEN_REPLY_PROVIDER,
      defaultModel: "open",
      enabledModels: [`${OPEN_REPLY_PROVIDER}/open`],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await writeProjectExtension(workspacePath, "open-reply.ts", openReplyProvider(called));
  await mkdir(join(agentDir, "prompts"), { recursive: true });
  await writeFile(
    join(agentDir, "prompts", "review.md"),
    "---\ndescription: Review prompt\n---\nReview this change: $ARGUMENTS\n",
  );
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await window
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await window.getByLabel("New thread prompt", { exact: true }).fill("Start a long reply");
    await window.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect.poll(() => existsSync(called)).toBe(true);

    const queuedFollowUp: SessionQueuedMessage = {
      id: "queued-follow-up-1",
      mode: "followUp",
      text: "Run this background follow-up next",
      createdAt: new Date(Date.now() - 5_000).toISOString(),
      updatedAt: new Date(Date.now() - 5_000).toISOString(),
    };
    await emitRunningSnapshot(harness, window, [queuedFollowUp]);
    await expect(window.getByTestId("queued-composer-messages")).toHaveCount(0);
    await expect(window.getByTestId("queued-composer-message")).toHaveCount(0);
    await expect(window.getByTestId("transcript")).not.toContainText(queuedFollowUp.text);

    const composer = window.getByTestId("composer");
    const transcript = window.getByTestId("transcript");
    // Let the debounce persist only a prefix, then finish the message and steer at once. The
    // sent text must not come back from the stale saved draft after submission.
    await composer.fill("Steer the current run");
    await expect
      .poll(async () => (await getDesktopState(window)).composerDraft)
      .toBe("Steer the current run");
    await composer.fill("Steer the current run now");
    await composer.press("Enter");
    await expect(transcript).toContainText("Steer the current run now");
    await expect(window.getByTestId("queued-composer-messages")).toHaveCount(0);
    await expect(window.getByTestId("queued-composer-message")).toHaveCount(0);
    await expect(composer).toHaveValue("");
    await expect.poll(async () => (await getDesktopState(window)).composerDraft).toBe("");
    await window.waitForTimeout(500);
    await expect(composer).toHaveValue("");

    await composer.fill("Steer through the send button");
    await expect(window.getByTestId("send")).toHaveAttribute("aria-label", "Send message");
    await window.getByTestId("send").click();
    await expect(transcript).toContainText("Steer through the send button");
    await expect(window.getByTestId("queued-composer-messages")).toHaveCount(0);
    await expect(window.getByTestId("queued-composer-message")).toHaveCount(0);

    // A prompt-template command during a run is queued as a steer, not rejected as streaming.
    await composer.fill("/review check");
    await composer.press("Escape");
    await composer.press("Enter");
    await expect(transcript).toContainText("/review check");
    await expect
      .poll(async () => {
        const state = await getDesktopState(window);
        return state.queuedComposerMessages.some((message) => message.text === "/review check");
      })
      .toBe(true);
    expect((await getDesktopState(window)).lastError).toBeUndefined();

    // A repeated Enter on the now-empty composer must not turn the send into Stop.
    await composer.press("Enter");
    await window.waitForTimeout(100);
    await expect(transcript).toContainText("Steer the current run now");
    await expect(transcript).toContainText("Steer through the send button");
    await expect
      .poll(async () => {
        const state = await getDesktopState(window);
        const workspace = state.workspaces.find((entry) => entry.id === state.selectedWorkspaceId);
        return workspace?.sessions.find((entry) => entry.id === state.selectedSessionId)?.status;
      })
      .toBe("running");

    // A failed queued start hands the steer back to the composer and removes its bubble.
    const pendingSecond = (await getDesktopState(window)).queuedComposerMessages.find(
      (message) => message.text === "Steer through the send button",
    );
    expect(pendingSecond).toBeTruthy();
    const context = await selectedSessionContext(window);
    await emitTestSessionEvent(harness, {
      type: "queuedMessageFailed",
      sessionRef: context.sessionRef,
      timestamp: new Date().toISOString(),
      message: pendingSecond as unknown as SessionQueuedMessage,
      error: { message: "No API key", code: "SEND_FAILED" },
    });
    await expect(transcript).not.toContainText("Steer through the send button");
    await expect(composer).toHaveValue("Steer through the send button");

    await emitQueuedMessageStarted(harness, window, queuedFollowUp, []);
    await expect(transcript).toContainText(queuedFollowUp.text);
    await expect(window.getByTestId("queued-composer-messages")).toHaveCount(0);

    // Stop drops the still-unstarted optimistic steer, but keeps a started message.
    await composer.fill("");
    await window.getByTestId("send").click();
    await expect(transcript).not.toContainText("Steer the current run now");
    await expect(transcript).toContainText(queuedFollowUp.text);
  } finally {
    await harness.close();
  }
});
