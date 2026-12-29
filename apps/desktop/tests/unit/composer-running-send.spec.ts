import { expect, test } from "@playwright/test";
import type { SessionRef, SessionMessageInput } from "@pi-gui/session-driver";
import { sessionKey } from "@pi-gui/session-driver";
import type { ComposerAttachment, QueuedComposerMessage } from "../../contracts/desktop-state";
import { createConversationOwner } from "../../electron/conversation/app-store-composer";

const ref: SessionRef = { workspaceId: "ws", sessionId: "s1" };
const key = sessionKey(ref);

const image = (id: string): ComposerAttachment => ({
  id,
  kind: "image",
  name: `${id}.png`,
  mimeType: "image/png",
  data: "eA==",
});

function makeHarness(
  options: {
    status?: "idle" | "running";
    draft?: string;
    attachments?: readonly ComposerAttachment[];
    sessionCommands?: readonly unknown[];
  } = {},
) {
  const status = { current: options.status ?? "running" };
  const transcriptCache = new Map<string, readonly unknown[]>();
  const composerDraftsBySession = new Map<string, string>();
  const composerAttachmentsBySession = new Map<string, ComposerAttachment[]>();
  const optimisticQueuedComposerMessagesBySession = new Map<string, QueuedComposerMessage[]>();
  const queuedComposerMessagesBySession = new Map<string, QueuedComposerMessage[]>();
  const sessionCommandsBySession = new Map<string, readonly unknown[]>(
    options.sessionCommands ? [[key, [...options.sessionCommands]]] : [],
  );
  if (options.draft !== undefined) composerDraftsBySession.set(key, options.draft);
  if (options.attachments?.length) {
    composerAttachmentsBySession.set(key, [...options.attachments]);
  }

  const calls: { input: SessionMessageInput }[] = [];
  const persistedAttachments: { key: string; attachments: readonly ComposerAttachment[] }[] = [];
  const events: string[] = [];
  let sendImpl: (input: SessionMessageInput) => Promise<boolean> = async () => true;
  let refreshImpl: () => Promise<never> = async () => {
    events.push("refresh");
    return {} as never;
  };
  let lastError: string | undefined;

  const remember = (sessionRef: SessionRef, message: QueuedComposerMessage) => {
    const sessionMapKey = sessionKey(sessionRef);
    const current = queuedComposerMessagesBySession.get(sessionMapKey) ?? [];
    queuedComposerMessagesBySession.set(
      sessionMapKey,
      current.some((entry) => entry.id === message.id)
        ? current.map((entry) => (entry.id === message.id ? message : entry))
        : [...current, message],
    );
  };
  const forget = (sessionRef: SessionRef, messageId: string) => {
    const sessionMapKey = sessionKey(sessionRef);
    const current = queuedComposerMessagesBySession.get(sessionMapKey);
    if (!current) return;
    const next = current.filter((entry) => entry.id !== messageId);
    if (next.length > 0) queuedComposerMessagesBySession.set(sessionMapKey, next);
    else queuedComposerMessagesBySession.delete(sessionMapKey);
  };

  const host = {
    conversationState: {
      activeAssistantMessageBySession: new Map<string, string>(),
      composerAttachmentsBySession,
      composerDraftsBySession,
      loadedTranscriptKeys: new Set<string>(),
      optimisticQueuedComposerMessagesBySession,
      sessionCommandsBySession,
      sessionConfigBySession: new Map<string, unknown>(),
      sessionErrorsBySession: new Map<string, string>(),
      transcriptCache,
    },
    driver: {
      sendUserMessage: async (_sessionRef: SessionRef, input: SessionMessageInput) => {
        calls.push({ input });
        events.push("send");
        return sendImpl(input);
      },
      cancelCurrentRun: async () => {
        events.push("cancel");
      },
      unarchiveSession: async () => undefined,
      setSessionModel: async () => undefined,
      setSessionThinkingLevel: async () => undefined,
      compactSession: async () => undefined,
      reloadSession: async () => undefined,
      renameSession: async () => undefined,
    },
    runtimeForWorkspace: () => undefined,
    initialize: async () => undefined,
    refreshState: async () => refreshImpl(),
    emit: () => ({}) as never,
    withError: async () => ({}) as never,
    withSessionError: async (_sessionRef: SessionRef, error: unknown) => {
      lastError = error instanceof Error ? error.message : String(error);
      events.push("error");
      return {} as never;
    },
    withErrorHandling: async (fn: () => Promise<never>) => fn(),
    sessionFromState: (sessionRef: SessionRef) =>
      sessionRef.sessionId === ref.sessionId
        ? {
            updatedAt: "2026-09-21T00:00:00.000Z",
            title: "Target",
            status: status.current,
            preview: "",
          }
        : undefined,
    describeSession: () => ({
      workspaceName: "Workspace",
      title: "Target",
      status: status.current,
    }),
    isSelectedSession: () => true,
    clearConversationError: () => undefined,
    publishComposerAttachments: (
      _sessionRef: SessionRef,
      attachments: readonly ComposerAttachment[],
    ) => {
      events.push("publish-attachments");
      void attachments;
    },
    applyLocalSessionUpdate: () => undefined,
    setComposerDraftForSession: (sessionRef: SessionRef, draft: string, source: string) => {
      const sessionMapKey = sessionKey(sessionRef);
      if (draft) composerDraftsBySession.set(sessionMapKey, draft);
      else composerDraftsBySession.delete(sessionMapKey);
      events.push(`draft:${source}:${draft}`);
    },
    ensureSessionReady: async () => undefined,
    refreshSessionCommandsFor: async () => {
      events.push("refresh-commands");
    },
    getLearnedRuntimeCommandCompatibility: () => undefined,
    beginRuntimeCommandExecution: () => {
      events.push("begin-command");
    },
    finishRuntimeCommandExecution: () => {
      events.push("finish-command");
      return undefined;
    },
    clearExtensionUiForSession: () => undefined,
    persistComposerAttachments: async (
      persistKey: string,
      attachments: readonly ComposerAttachment[],
    ) => {
      persistedAttachments.push({ key: persistKey, attachments: [...attachments] });
      events.push("persist-attachments");
    },
    schedulePersistUiState: () => undefined,
    recordUserMessageRecency: () => true,
    getQueuedComposerMessages: (sessionRef: SessionRef) =>
      queuedComposerMessagesBySession.get(sessionKey(sessionRef)) ?? [],
    rememberQueuedComposerMessage: remember,
    forgetQueuedComposerMessage: forget,
    reloadTranscriptFromDriver: async () => undefined,
    publishSelectedTranscriptFor: () => {
      events.push("publish-transcript");
    },
    clearPendingAutoTitle: () => undefined,
    clearComposerSuggestion: () => undefined,
    scheduleFirstMessageTitle: () => undefined,
  };

  const owner = createConversationOwner(host as never);
  return {
    owner,
    status,
    calls,
    persistedAttachments,
    events,
    transcriptCache,
    composerDraftsBySession,
    composerAttachmentsBySession,
    optimisticQueuedComposerMessagesBySession,
    queuedComposerMessagesBySession,
    getLastError: () => lastError,
    setSendImpl: (impl: (input: SessionMessageInput) => Promise<boolean>) => {
      sendImpl = impl;
    },
    setRefreshImpl: (impl: () => Promise<never>) => {
      refreshImpl = impl;
    },
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!predicate()) throw new Error("timed out waiting for condition");
}

test("running steer uses one atomic driver send and keeps draft/attachments added in flight", async () => {
  const h = makeHarness({ draft: "hello", attachments: [image("sent")] });
  let resolveSend!: (queued: boolean) => void;
  h.setSendImpl(
    () =>
      new Promise<boolean>((resolve) => {
        resolveSend = resolve;
      }),
  );

  const submission = h.owner.submitComposerToSession(ref, "hello", [image("sent")], {
    deliverAs: "steer",
  });
  await waitFor(() => h.calls.length === 1);
  const messageId = h.calls[0]?.input.messageId;
  expect(messageId).toBeTruthy();
  expect(h.calls[0]?.input).toMatchObject({
    text: "hello",
    deliverAs: "steer",
    messageId,
  });
  expect(h.calls[0]?.input.attachments).toHaveLength(1);

  await h.owner.updateComposerDraft(ref, "new draft");
  await h.owner.addComposerAttachments(ref, [image("pasted-later")]);
  resolveSend(true);
  await submission;

  expect(h.composerDraftsBySession.get(key)).toBe("new draft");
  expect(h.composerAttachmentsBySession.get(key)?.map((entry) => entry.id)).toEqual([
    "pasted-later",
  ]);
  expect(h.persistedAttachments.at(-1)?.attachments.map((entry) => entry.id)).toEqual([
    "pasted-later",
  ]);
  expect(h.transcriptCache.get(key)?.map((entry) => (entry as { id: string }).id)).toContain(
    messageId,
  );
  expect(h.queuedComposerMessagesBySession.get(key)?.map((entry) => entry.id)).toEqual([messageId]);
  expect(h.events).not.toContain("error");
});

test("running steer clears a stale saved draft instead of leaving it for the composer to restore", async () => {
  const h = makeHarness({ status: "running", draft: "fresh steer" });
  await h.owner.submitComposerToSession(ref, "fresh steer text", [], { deliverAs: "steer" });
  expect(h.composerDraftsBySession.get(key)).toBeUndefined();
});

test("annotated steer clears the saved plain body", async () => {
  const h = makeHarness({ status: "running", draft: "Thanks, one more thing." });
  await h.owner.submitComposerToSession(
    ref,
    "<annotation>\n<quote>see above</quote>\n</annotation>\n\nThanks, one more thing.",
    [],
    { deliverAs: "steer" },
  );
  expect(h.composerDraftsBySession.get(key)).toBeUndefined();
});

test("failed running steer restores only submitted items and preserves a newer pasted image", async () => {
  const h = makeHarness({ draft: "hello", attachments: [image("sent")] });
  let rejectSend!: (error: Error) => void;
  h.setSendImpl(
    () =>
      new Promise<boolean>((_resolve, reject) => {
        rejectSend = reject;
      }),
  );

  const submission = h.owner.submitComposerToSession(ref, "hello", [image("sent")], {
    deliverAs: "steer",
  });
  await waitFor(() => h.calls.length === 1);
  await h.owner.addComposerAttachments(ref, [image("pasted-later")]);
  rejectSend(new Error("transport failed"));
  await submission;

  expect(h.getLastError()).toContain("transport failed");
  expect(h.composerDraftsBySession.get(key)).toBe("hello");
  expect(
    h.composerAttachmentsBySession
      .get(key)
      ?.map((entry) => entry.id)
      .sort(),
  ).toEqual(["pasted-later", "sent"]);
  expect(h.transcriptCache.get(key) ?? []).toHaveLength(0);
  expect(h.optimisticQueuedComposerMessagesBySession.get(key)).toBeUndefined();
  expect(h.events.filter((event) => event === "send")).toHaveLength(1);
});

test("a refresh failure after driver acceptance keeps the steer queued and draft cleared", async () => {
  const h = makeHarness({ draft: "hello" });
  h.setSendImpl(async () => true);
  h.setRefreshImpl(async () => {
    throw new Error("refresh failed");
  });
  await h.owner.submitComposerToSession(ref, "hello", [], { deliverAs: "steer" });

  const messageId = h.calls[0]?.input.messageId;
  expect(h.getLastError()).toContain("refresh failed");
  expect(h.composerDraftsBySession.get(key)).toBeUndefined();
  expect(
    h.transcriptCache.get(key)?.some((entry) => (entry as { id: string }).id === messageId),
  ).toBe(true);
  expect(h.queuedComposerMessagesBySession.get(key)?.map((entry) => entry.id)).toEqual([messageId]);
  expect(h.events.filter((event) => event === "send")).toHaveLength(1);
});

test("background follow-up leaves the target composer draft and attachments untouched", async () => {
  const h = makeHarness({ status: "running", draft: "user draft", attachments: [image("user")] });
  await h.owner.submitComposerToSession(ref, "agent follow-up", [], {
    deliverAs: "followUp",
    allowCommands: false,
    preserveComposer: true,
  });
  expect(h.composerDraftsBySession.get(key)).toBe("user draft");
  expect(h.composerAttachmentsBySession.get(key)?.map((entry) => entry.id)).toEqual(["user"]);
  expect(h.persistedAttachments).toEqual([]);
  expect(h.calls[0]?.input).toMatchObject({
    text: "agent follow-up",
    deliverAs: "followUp",
  });
  expect(h.queuedComposerMessagesBySession.get(key)?.[0]?.mode).toBe("followUp");

  h.status.current = "idle";
  h.setSendImpl(async () => false);
  await h.owner.submitComposerToSession(ref, "agent idle prompt", [], {
    deliverAs: "followUp",
    allowCommands: false,
    preserveComposer: true,
  });
  expect(h.composerDraftsBySession.get(key)).toBe("user draft");
  expect(h.composerAttachmentsBySession.get(key)?.map((entry) => entry.id)).toEqual(["user"]);
  expect(h.persistedAttachments).toEqual([]);
  expect(h.calls[1]?.input.deliverAs).toBeUndefined();
});

test("skill slash command sent during a run steers instead of failing as streaming", async () => {
  const h = makeHarness({
    status: "running",
    sessionCommands: [{ name: "skill:demo", description: "Demo skill", source: "skill" }],
  });
  await h.owner.submitComposerToSession(ref, "/skill:demo fix it", [], {
    deliverAs: "steer",
  });
  expect(h.getLastError()).toBeUndefined();
  expect(h.calls[0]?.input).toMatchObject({
    text: "/skill:demo fix it",
    deliverAs: "steer",
  });
  expect(h.events).toContain("begin-command");
  expect(h.events).toContain("finish-command");
  expect(h.events).toContain("refresh-commands");
  expect(h.transcriptCache.get(key)?.[0]).toMatchObject({
    kind: "message",
    role: "user",
    text: "/skill:demo fix it",
  });
});

test("Stop removes unstarted optimistic steer rows and pending queue entries", async () => {
  const h = makeHarness();
  h.setSendImpl(async () => true);
  await h.owner.submitComposerToSession(ref, "steer me", [], { deliverAs: "steer" });
  const messageId = h.calls[0]?.input.messageId;
  expect(
    h.transcriptCache.get(key)?.some((entry) => (entry as { id: string }).id === messageId),
  ).toBe(true);

  await h.owner.cancelCurrentRun(ref);

  expect(
    h.transcriptCache.get(key)?.some((entry) => (entry as { id: string }).id === messageId),
  ).toBe(false);
  expect(h.optimisticQueuedComposerMessagesBySession.get(key)).toBeUndefined();
  expect(h.queuedComposerMessagesBySession.get(key)).toBeUndefined();
  expect(h.events).toContain("cancel");
});
