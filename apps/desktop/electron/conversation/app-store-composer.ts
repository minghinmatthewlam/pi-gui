import { randomUUID } from "node:crypto";
import { sessionKey } from "@pi-gui/session-driver";
import type { SessionConfig, SessionRef } from "@pi-gui/session-driver";
import type { PiSdkDriver } from "@pi-gui/pi-sdk-driver";
import type { RuntimeCommandRecord, RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type {
  ComposerAttachment,
  DesktopAppState,
  ExtensionCommandCompatibilityRecord,
  QueuedComposerMessage,
  WorkspaceSessionTarget,
} from "../../contracts/desktop-state";
import { toSessionRef } from "../application/app-store-utils";
import { assertComposerAttachmentsAccepted } from "../../contracts/composer-attachments";
import {
  formatSessionConfigStatus,
  composerSubmitNeedsSenderView,
  hasRuntimeSlashCommand,
  incompleteComposerCommandMessage,
  parseComposerCommand,
  resolveRuntimeSlashCommand,
} from "../../contracts/composer-commands";
import {
  appendQueuedUserMessage,
  appendUserMessage,
  clearActiveAssistantMessage,
} from "./app-store-timeline";
import {
  cloneComposerAttachments,
  makeActivityItem,
  previewFromTranscript,
  toSessionAttachments,
  toSessionQueuedMessages,
  toTranscriptAttachments,
} from "../application/app-store-utils";
import type { RefreshStateOptions } from "../application/refresh-state-options";
import type { PendingRuntimeCommandExecution } from "./extension-command-compatibility";
import type { SessionStateMap } from "./session-state-map";
import { NEW_THREAD_PLACEHOLDER_TITLE } from "./thread-title-constants";

type ConversationMutableState = Pick<
  SessionStateMap,
  | "activeAssistantMessageBySession"
  | "composerAttachmentsBySession"
  | "composerDraftsBySession"
  | "loadedTranscriptKeys"
  | "optimisticQueuedComposerMessagesBySession"
  | "sessionCommandsBySession"
  | "sessionConfigBySession"
  | "sessionErrorsBySession"
  | "transcriptCache"
>;

type ConversationDriver = Pick<
  PiSdkDriver,
  | "cancelCurrentRun"
  | "compactSession"
  | "reloadSession"
  | "renameSession"
  | "sendUserMessage"
  | "setSessionModel"
  | "setSessionThinkingLevel"
  | "unarchiveSession"
>;

interface ConversationOwnerHost {
  readonly driver: ConversationDriver;
  readonly conversationState: ConversationMutableState;
  runtimeForWorkspace(workspaceId: string): RuntimeSnapshot | undefined;
  initialize(): Promise<void>;
  refreshState(options?: RefreshStateOptions): Promise<DesktopAppState>;
  emit(): DesktopAppState;
  withError(error: unknown): Promise<DesktopAppState>;
  withSessionError(sessionRef: SessionRef, error: unknown): Promise<DesktopAppState>;
  withErrorHandling(fn: () => Promise<DesktopAppState>): Promise<DesktopAppState>;
  sessionFromState(
    sessionRef: SessionRef,
  ):
    | { archivedAt?: string; updatedAt: string; title: string; status: string; preview?: string }
    | undefined;
  describeSession(
    sessionRef: SessionRef,
  ):
    { readonly workspaceName: string; readonly title: string; readonly status: string } | undefined;
  isSelectedSession(sessionRef: SessionRef): boolean;
  clearConversationError(): void;
  publishComposerAttachments(
    sessionRef: SessionRef,
    attachments: readonly ComposerAttachment[],
  ): void;
  applyLocalSessionUpdate(
    sessionRef: SessionRef,
    update: {
      readonly title?: string;
      readonly preview?: string;
      readonly config?: SessionConfig;
    },
  ): void;
  setComposerDraftForSession(
    sessionRef: SessionRef,
    draft: string,
    source: "persist" | "command" | "extension-editor-text",
  ): void;
  ensureSessionReady(sessionRef: SessionRef): Promise<unknown>;
  refreshSessionCommandsFor(sessionRef: SessionRef): Promise<void>;
  getLearnedRuntimeCommandCompatibility(
    workspaceId: string,
    command: RuntimeCommandRecord,
  ): ExtensionCommandCompatibilityRecord | undefined;
  beginRuntimeCommandExecution(sessionRef: SessionRef, command: RuntimeCommandRecord): void;
  finishRuntimeCommandExecution(
    sessionRef: SessionRef,
    timestamp?: string,
  ): PendingRuntimeCommandExecution | undefined;
  clearExtensionUiForSession(sessionRef: SessionRef): void;
  persistComposerAttachments(
    key: string,
    attachments: readonly ComposerAttachment[],
  ): Promise<void>;
  schedulePersistUiState(): void;
  recordUserMessageRecency(sessionRef: SessionRef): boolean;
  getQueuedComposerMessages(sessionRef: SessionRef): readonly QueuedComposerMessage[];
  rememberQueuedComposerMessage?(sessionRef: SessionRef, message: QueuedComposerMessage): void;
  forgetQueuedComposerMessage?(sessionRef: SessionRef, messageId: string): void;
  reloadTranscriptFromDriver(sessionRef: SessionRef): Promise<void>;
  publishSelectedTranscriptFor(sessionRef: SessionRef): void;
  clearPendingAutoTitle(sessionRef: SessionRef): void;
  clearComposerSuggestion?(sessionRef: SessionRef): void;
  scheduleFirstMessageTitle?(sessionRef: SessionRef, prompt: string): void;
}

type ComposerStore = ConversationOwnerHost;

export interface ConversationOwner {
  updateComposerDraft(
    sessionRef: SessionRef | undefined,
    composerDraft: string,
  ): Promise<DesktopAppState>;
  addComposerAttachments(
    sessionRef: SessionRef | undefined,
    attachments: readonly ComposerAttachment[],
  ): Promise<DesktopAppState>;
  removeComposerAttachment(
    sessionRef: SessionRef | undefined,
    attachmentId: string,
  ): Promise<DesktopAppState>;
  submitComposer(
    sessionRef: SessionRef | undefined,
    textInput: string,
    options?: { readonly deliverAs?: "steer" | "followUp" },
  ): Promise<DesktopAppState>;
  composerSubmitNeedsSenderView(sessionRef: SessionRef | undefined, textInput: string): boolean;
  /**
   * Runs an extension command for a card button. It is not a user message: nothing is added
   * to the thread or taken from the composer, and the driver refuses anything that is not an
   * extension command. Throws on failure so the caller shows one kind of error.
   */
  runExtensionCommand(sessionRef: SessionRef, command: string): Promise<DesktopAppState>;
  submitComposerToSession(
    sessionRef: SessionRef,
    textInput: string,
    attachments: readonly ComposerAttachment[],
    options?: {
      readonly deliverAs?: "steer" | "followUp";
      readonly allowCommands?: boolean;
      readonly preserveComposer?: boolean;
    },
  ): Promise<DesktopAppState>;
  setSessionModel(
    target: WorkspaceSessionTarget,
    provider: string,
    modelId: string,
  ): Promise<DesktopAppState>;
  setSessionThinkingLevel(sessionRef: SessionRef, thinkingLevel: string): Promise<DesktopAppState>;
  cancelCurrentRun(sessionRef: SessionRef | undefined): Promise<DesktopAppState>;
  sendMessageToSession(
    sessionRef: SessionRef,
    text: string,
    attachments: readonly ComposerAttachment[],
    options?: {
      readonly rollbackOptimisticMessageOnError?: boolean;
      readonly preserveComposer?: boolean;
      readonly submittedDraft?: string;
    },
  ): Promise<void>;
  deliverBackgroundInstruction(
    sessionRef: SessionRef,
    text: string,
    options?: { readonly rollbackOnError?: boolean },
  ): Promise<string | undefined>;
}

export function createConversationOwner(store: ConversationOwnerHost): ConversationOwner {
  return {
    updateComposerDraft: (sessionRef, draft) => updateComposerDraft(store, sessionRef, draft),
    addComposerAttachments: (sessionRef, attachments) =>
      addComposerAttachments(store, sessionRef, attachments),
    removeComposerAttachment: (sessionRef, attachmentId) =>
      removeComposerAttachment(store, sessionRef, attachmentId),
    submitComposer: (sessionRef, text, options) => submitComposer(store, sessionRef, text, options),
    runExtensionCommand: (sessionRef, command) => runExtensionCommand(store, sessionRef, command),
    composerSubmitNeedsSenderView: (sessionRef, text) =>
      sessionRef
        ? composerSubmitNeedsSenderView(
            text,
            store.runtimeForWorkspace(sessionRef.workspaceId),
            store.conversationState.sessionCommandsBySession.get(sessionKey(sessionRef)),
          )
        : text.trimStart().startsWith("/"),
    submitComposerToSession: (sessionRef, text, attachments, options) =>
      submitComposerToSession(store, sessionRef, text, attachments, options),
    setSessionModel: (target, provider, modelId) =>
      setSessionModel(store, target, provider, modelId),
    setSessionThinkingLevel: (sessionRef, thinkingLevel) =>
      setSessionThinkingLevel(store, sessionRef, thinkingLevel),
    cancelCurrentRun: (sessionRef) => cancelCurrentRun(store, sessionRef),
    sendMessageToSession: (sessionRef, text, attachments, options) =>
      sendMessageToSession(store, sessionRef, text, attachments, options),
    deliverBackgroundInstruction: (sessionRef, text, options) =>
      deliverBackgroundInstruction(store, sessionRef, text, options),
  };
}

/* ── Public methods ─────────────────────────────────────── */

async function updateComposerDraft(
  store: ComposerStore,
  sessionRef: SessionRef | undefined,
  composerDraft: string,
): Promise<DesktopAppState> {
  await store.initialize();
  if (!sessionRef || !store.sessionFromState(sessionRef)) {
    return store.emit();
  }
  store.setComposerDraftForSession(sessionRef, composerDraft, "persist");
  store.clearConversationError();
  store.schedulePersistUiState();
  return store.emit();
}

async function addComposerAttachments(
  store: ComposerStore,
  sessionRef: SessionRef | undefined,
  attachments: readonly ComposerAttachment[],
): Promise<DesktopAppState> {
  await store.initialize();
  if (!sessionRef || !store.sessionFromState(sessionRef) || attachments.length === 0) {
    return store.emit();
  }

  const key = sessionKey(sessionRef);
  const existing = store.conversationState.composerAttachmentsBySession.get(key) ?? [];
  const accepted = assertComposerAttachmentsAccepted(existing, attachments);
  const next = [...existing, ...accepted];
  store.conversationState.composerAttachmentsBySession.set(key, next);
  store.clearConversationError();
  store.publishComposerAttachments(sessionRef, next);
  await store.persistComposerAttachments(key, next);
  return store.emit();
}

async function removeComposerAttachment(
  store: ComposerStore,
  sessionRef: SessionRef | undefined,
  attachmentId: string,
): Promise<DesktopAppState> {
  await store.initialize();
  if (!sessionRef || !store.sessionFromState(sessionRef)) {
    return store.emit();
  }

  const key = sessionKey(sessionRef);
  const existing = store.conversationState.composerAttachmentsBySession.get(key) ?? [];
  const next = existing.filter((attachment) => attachment.id !== attachmentId);
  if (next.length > 0) {
    store.conversationState.composerAttachmentsBySession.set(key, next);
  } else {
    store.conversationState.composerAttachmentsBySession.delete(key);
  }
  store.publishComposerAttachments(sessionRef, next);
  await store.persistComposerAttachments(key, next);
  return store.emit();
}

async function submitComposer(
  store: ComposerStore,
  sessionRef: SessionRef | undefined,
  textInput: string,
  options: {
    readonly deliverAs?: "steer" | "followUp";
    readonly allowCommands?: boolean;
  } = {},
): Promise<DesktopAppState> {
  await store.initialize();
  const text = textInput.trim();
  const attachments = sessionRef
    ? (store.conversationState.composerAttachmentsBySession.get(sessionKey(sessionRef)) ?? [])
    : [];
  if (!text && attachments.length === 0) {
    return store.emit();
  }
  if (!sessionRef || !store.sessionFromState(sessionRef)) {
    return store.withError("Create or select a session before sending a message.");
  }

  return submitComposerToSession(store, sessionRef, textInput, attachments, options);
}

async function submitComposerToSession(
  store: ComposerStore,
  sessionRef: SessionRef,
  textInput: string,
  attachments: readonly ComposerAttachment[],
  options: {
    readonly deliverAs?: "steer" | "followUp";
    readonly allowCommands?: boolean;
    readonly preserveComposer?: boolean;
  } = {},
): Promise<DesktopAppState> {
  const text = textInput.trim();
  const key = sessionKey(sessionRef);
  const preserveComposer = options.preserveComposer ?? false;
  const runtime = store.runtimeForWorkspace(sessionRef.workspaceId);
  const sessionCommands =
    store.conversationState.sessionCommandsBySession.get(sessionKey(sessionRef)) ?? [];
  const allowCommands = options.allowCommands ?? true;
  const runtimeSlashCommand =
    allowCommands && hasRuntimeSlashCommand(text, runtime, sessionCommands);
  const resolvedRuntimeSlashCommand = runtimeSlashCommand
    ? resolveRuntimeSlashCommand(text, runtime, sessionCommands)
    : undefined;

  if (allowCommands && text.startsWith("/") && !runtimeSlashCommand) {
    const handled = await runComposerCommand(store, sessionRef, text);
    if (handled) {
      return handled;
    }
  }

  const selectedSession = store.sessionFromState(sessionRef);
  const isRunning = selectedSession?.status === "running";
  const isExtensionRuntimeCommand = resolvedRuntimeSlashCommand?.source === "extension";
  let optimisticSteerId: string | undefined;
  let runtimeCommandActive = false;
  let accepted = false;
  try {
    if (resolvedRuntimeSlashCommand) {
      const learnedCompatibility = store.getLearnedRuntimeCommandCompatibility(
        sessionRef.workspaceId,
        resolvedRuntimeSlashCommand,
      );
      if (learnedCompatibility?.status === "terminal-only") {
        if (!preserveComposer) {
          await restoreSubmittedAttachments(store, sessionRef, attachments);
          store.setComposerDraftForSession(sessionRef, textInput, "command");
        }
        return store.withSessionError(sessionRef, learnedCompatibility.message);
      }

      store.beginRuntimeCommandExecution(sessionRef, resolvedRuntimeSlashCommand);
      runtimeCommandActive = true;
    }

    // Skill and prompt-template slash commands are ordinary user prompts for pi. While a
    // turn is running they steer it like text; extension commands still execute immediately.
    if (isRunning && !isExtensionRuntimeCommand) {
      const deliverAs = options.deliverAs ?? "steer";
      const nextMessage = buildQueuedComposerMessage({
        text,
        attachments,
        mode: deliverAs,
      });
      if (!preserveComposer) {
        clearSubmittedDraft(store, sessionRef, textInput);
        const remaining = removeSubmittedAttachments(store, sessionRef, attachments);
        await persistAttachmentsSafely(store, key, remaining);
        store.clearComposerSuggestion?.(sessionRef);
      }
      const showOptimisticSteer = deliverAs === "steer" && !preserveComposer;
      if (showOptimisticSteer) {
        optimisticSteerId = nextMessage.id;
        trackOptimisticQueuedSteer(store, sessionRef, nextMessage);
      }
      store.recordUserMessageRecency(sessionRef);
      const queued = await store.driver.sendUserMessage(sessionRef, {
        text,
        attachments: toSessionAttachments(attachments),
        deliverAs,
        messageId: nextMessage.id,
      });
      accepted = true;
      if (queued) {
        if (!showOptimisticSteer || hasOptimisticQueuedSteer(store, sessionRef, nextMessage.id)) {
          store.rememberQueuedComposerMessage?.(sessionRef, nextMessage);
        }
      } else if (showOptimisticSteer) {
        // The session settled before the send: pi started this as a normal turn.
        clearOptimisticQueuedSteerTracking(store, sessionRef, nextMessage.id);
      }
      const runtimeCommandOutcome = runtimeCommandActive
        ? store.finishRuntimeCommandExecution(sessionRef)
        : undefined;
      runtimeCommandActive = false;
      if (runtimeSlashCommand) {
        await store.refreshSessionCommandsFor(sessionRef);
      }
      return await store.refreshState({
        clearLastError: !runtimeCommandOutcome?.blockedMessage,
        markSelectedSessionViewed: false,
      });
    }

    if (isExtensionRuntimeCommand) {
      // pi runs an extension command and ignores attachments, so it is not a message: only the
      // typed text is used up.
      if (!preserveComposer) {
        store.setComposerDraftForSession(sessionRef, "", "command");
      }
      await sendExtensionCommand(store, sessionRef, text);
      accepted = true;
    } else {
      await sendMessageToSession(store, sessionRef, text, attachments, {
        preserveComposer,
        submittedDraft: textInput,
      });
      accepted = true;
    }
    const runtimeCommandOutcome = runtimeCommandActive
      ? store.finishRuntimeCommandExecution(sessionRef)
      : undefined;
    runtimeCommandActive = false;
    if (runtimeSlashCommand) {
      await store.refreshSessionCommandsFor(sessionRef);
    }
    return await store.refreshState({
      clearLastError: !runtimeCommandOutcome?.blockedMessage,
      markSelectedSessionViewed: false,
    });
  } catch (error) {
    if (runtimeCommandActive) {
      store.finishRuntimeCommandExecution(sessionRef);
    }
    if (accepted) {
      // The driver already accepted the message. Never hand the draft back or remove the
      // optimistic row here: a resend would duplicate a message that is already queued.
      console.warn("[app-store] post-send state update failed", error);
      try {
        return await store.withSessionError(sessionRef, error);
      } catch (reportError) {
        console.warn("[app-store] could not report post-send error", reportError);
        return store.emit();
      }
    }
    if (!preserveComposer) {
      if (isExtensionRuntimeCommand) {
        store.setComposerDraftForSession(sessionRef, textInput, "command");
      } else if (textInput) {
        restoreSubmittedDraft(store, sessionRef, textInput);
      }
      if (attachments.length > 0) {
        await restoreSubmittedAttachments(store, sessionRef, attachments);
      }
    }
    if (optimisticSteerId) {
      removeOptimisticQueuedUserMessage(store, sessionRef, optimisticSteerId);
    }
    return store.withSessionError(sessionRef, error);
  }
}

async function runExtensionCommand(
  store: ComposerStore,
  sessionRef: SessionRef,
  commandText: string,
): Promise<DesktopAppState> {
  await store.initialize();
  const text = commandText.trim();
  const command = resolveRuntimeSlashCommand(
    text,
    store.runtimeForWorkspace(sessionRef.workspaceId),
    store.conversationState.sessionCommandsBySession.get(sessionKey(sessionRef)) ?? [],
  );
  // The driver is the check that matters (`extensionCommandOnly`); this only keeps the
  // terminal-only bookkeeping the same as a typed command.
  const tracked = command?.source === "extension" ? command : undefined;
  if (tracked) {
    const compatibility = store.getLearnedRuntimeCommandCompatibility(
      sessionRef.workspaceId,
      tracked,
    );
    if (compatibility?.status === "terminal-only") throw new Error(compatibility.message);
    store.beginRuntimeCommandExecution(sessionRef, tracked);
  }
  // A button is not typed text, so the draft stays too.
  try {
    await sendExtensionCommand(store, sessionRef, text);
  } finally {
    if (tracked) store.finishRuntimeCommandExecution(sessionRef);
  }
  await store.refreshSessionCommandsFor(sessionRef);
  return store.refreshState({ markSelectedSessionViewed: false });
}

/**
 * Run an extension command. Not a message from the user: no bubble, no recency bump, no
 * unarchive, and attachments and a streaming reply stay as they are. pi saves nothing for the
 * command itself, so the live thread matches the reopened one.
 */
async function sendExtensionCommand(
  store: ComposerStore,
  sessionRef: SessionRef,
  text: string,
): Promise<void> {
  if (!store.conversationState.loadedTranscriptKeys.has(sessionKey(sessionRef))) {
    await store.ensureSessionReady(sessionRef);
  }
  await store.driver.sendUserMessage(sessionRef, {
    text: normalizeExtensionCommandWhitespace(text),
    extensionCommandOnly: true,
  });
}

/** pi splits the command name on the first ASCII space; normalize tabs/newlines after it. */
function normalizeExtensionCommandWhitespace(text: string): string {
  return text.trim().replace(/^(\/[^\s]+)\s+/, "$1 ");
}

async function setSessionModel(
  store: ComposerStore,
  target: WorkspaceSessionTarget,
  provider: string,
  modelId: string,
): Promise<DesktopAppState> {
  await store.initialize();
  const sessionRef = toSessionRef(target);
  const key = sessionKey(sessionRef);

  return store.withErrorHandling(async () => {
    await store.driver.setSessionModel(sessionRef, { provider, modelId });
    syncSessionConfig(store, key, { provider, modelId });
    return finishSessionChange(store, sessionRef, key, `Model set to ${provider}:${modelId}`);
  });
}

async function setSessionThinkingLevel(
  store: ComposerStore,
  sessionRef: SessionRef,
  thinkingLevel: string,
): Promise<DesktopAppState> {
  await store.initialize();
  const key = sessionKey(sessionRef);
  return store.withErrorHandling(async () => {
    await store.driver.setSessionThinkingLevel(sessionRef, thinkingLevel);
    syncSessionConfig(store, key, { thinkingLevel });
    return finishSessionChange(store, sessionRef, key, `Thinking set to ${thinkingLevel}`);
  });
}

async function cancelCurrentRun(
  store: ComposerStore,
  sessionRef: SessionRef | undefined,
): Promise<DesktopAppState> {
  await store.initialize();
  if (!sessionRef) {
    return store.emit();
  }

  try {
    await store.driver.cancelCurrentRun(sessionRef);
    const key = sessionKey(sessionRef);
    const pending = store.conversationState.optimisticQueuedComposerMessagesBySession?.get(key);
    if (pending && pending.length > 0) {
      const pendingIds = new Set(pending.map((message) => message.id));
      const transcript = store.conversationState.transcriptCache.get(key) ?? [];
      store.conversationState.transcriptCache.set(
        key,
        transcript.filter((message) => !pendingIds.has(message.id)),
      );
      for (const message of pending) {
        store.forgetQueuedComposerMessage?.(sessionRef, message.id);
      }
      store.conversationState.optimisticQueuedComposerMessagesBySession.delete(key);
      store.publishSelectedTranscriptFor(sessionRef);
    }
    // The queued message-end event owns this clear, so a delayed host event queue
    // can still associate the partial live row with its persisted Pi entry.
    store.conversationState.sessionErrorsBySession.delete(key);
    store.clearConversationError();
    store.schedulePersistUiState();
    return store.emit();
  } catch (error) {
    return store.withSessionError(sessionRef, error);
  }
}

/* ── Internal helpers ───────────────────────────────────── */

async function deliverBackgroundInstruction(
  store: ComposerStore,
  sessionRef: SessionRef,
  text: string,
  options: { readonly rollbackOnError?: boolean } = {},
): Promise<string | undefined> {
  const instruction = text.trim();
  if (!instruction) {
    throw new Error("The instruction is empty.");
  }
  await store.ensureSessionReady(sessionRef);
  const session = store.sessionFromState(sessionRef);
  if (!session) {
    throw new Error(`Unknown session: ${sessionRef.workspaceId}:${sessionRef.sessionId}`);
  }
  if (session.archivedAt) {
    throw new Error("The target thread is archived.");
  }

  store.recordUserMessageRecency(sessionRef);

  if (session.status === "running") {
    const nextMessage = buildQueuedComposerMessage({
      text: instruction,
      attachments: [],
      mode: "followUp",
    });
    const queued = await store.driver.sendUserMessage(sessionRef, {
      text: instruction,
      attachments: [],
      deliverAs: "followUp",
      messageId: nextMessage.id,
    });
    if (queued) {
      store.rememberQueuedComposerMessage?.(sessionRef, nextMessage);
    }
    await store.refreshState({
      clearLastError: true,
      markSelectedSessionViewed: false,
    });
    return undefined;
  }

  const key = sessionKey(sessionRef);
  const optimisticMessageId = appendUserMessage(
    store.conversationState.transcriptCache,
    sessionRef,
    instruction,
  );
  store.publishSelectedTranscriptFor(sessionRef);
  clearActiveAssistantMessage(store.conversationState.activeAssistantMessageBySession, sessionRef);
  store.conversationState.sessionErrorsBySession.delete(key);
  try {
    await store.driver.sendUserMessage(sessionRef, {
      text: instruction,
      attachments: [],
    });
  } catch (error) {
    // A caller that reports the failure and may retry must not leave an undelivered row.
    // A background run keeps it, labelled with the run's error.
    if (!options.rollbackOnError) throw error;
    const transcript = store.conversationState.transcriptCache.get(key) ?? [];
    store.conversationState.transcriptCache.set(
      key,
      transcript.filter((message) => message.id !== optimisticMessageId),
    );
    store.publishSelectedTranscriptFor(sessionRef);
    throw error;
  }
  return optimisticMessageId;
}

async function sendMessageToSession(
  store: ComposerStore,
  sessionRef: SessionRef,
  text: string,
  attachments: readonly ComposerAttachment[],
  options: {
    readonly rollbackOptimisticMessageOnError?: boolean;
    readonly preserveComposer?: boolean;
    readonly submittedDraft?: string;
  } = {},
): Promise<void> {
  const key = sessionKey(sessionRef);
  const rollbackOptimisticMessageOnError = options.rollbackOptimisticMessageOnError ?? true;
  const preserveComposer = options.preserveComposer ?? false;
  if (!store.conversationState.loadedTranscriptKeys.has(key)) {
    await store.ensureSessionReady(sessionRef);
  }
  if (store.sessionFromState(sessionRef)?.archivedAt) {
    await store.driver.unarchiveSession(sessionRef);
  }
  store.recordUserMessageRecency(sessionRef);
  if (
    text.trim() &&
    store.sessionFromState(sessionRef)?.title === NEW_THREAD_PLACEHOLDER_TITLE &&
    !(store.conversationState.transcriptCache.get(key) ?? []).some(
      (item) => item.kind === "message" && item.role === "user",
    )
  ) {
    store.scheduleFirstMessageTitle?.(sessionRef, text);
  }
  if (!preserveComposer) {
    clearSubmittedDraft(store, sessionRef, options.submittedDraft ?? text);
    const remaining = removeSubmittedAttachments(store, sessionRef, attachments);
    await persistAttachmentsSafely(store, key, remaining);
    store.clearComposerSuggestion?.(sessionRef);
  }
  const optimisticMessageId = appendUserMessage(
    store.conversationState.transcriptCache,
    sessionRef,
    text,
    toTranscriptAttachments(attachments),
  );
  store.publishSelectedTranscriptFor(sessionRef);
  clearActiveAssistantMessage(store.conversationState.activeAssistantMessageBySession, sessionRef);
  store.conversationState.sessionErrorsBySession.delete(key);
  try {
    await store.driver.sendUserMessage(sessionRef, {
      text,
      attachments: toSessionAttachments(attachments),
    });
  } catch (error) {
    if (rollbackOptimisticMessageOnError) {
      const transcript = store.conversationState.transcriptCache.get(key) ?? [];
      store.conversationState.transcriptCache.set(
        key,
        transcript.filter((message) => message.id !== optimisticMessageId),
      );
      store.publishSelectedTranscriptFor(sessionRef);
    }
    throw error;
  }
}

function buildQueuedComposerMessage(options: {
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly mode: "steer" | "followUp";
}): QueuedComposerMessage {
  const timestamp = new Date().toISOString();
  return {
    id: randomUUID(),
    text: options.text,
    mode: options.mode,
    attachments: cloneComposerAttachments(options.attachments),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function clearSubmittedDraft(
  store: ComposerStore,
  sessionRef: SessionRef,
  submittedDraft: string,
): void {
  const key = sessionKey(sessionRef);
  const current = store.conversationState.composerDraftsBySession.get(key);
  const currentTrim = current?.trim() ?? "";
  const submittedTrim = submittedDraft.trim();
  // The persisted draft can lag the input that was sent: a stale saved prefix, or the raw
  // body of an annotated prompt (the submitted text has annotation blocks before it), or a
  // value from before the latest debounce. Clear those rather than restoring sent text.
  if (
    current === undefined ||
    currentTrim === "" ||
    currentTrim === submittedTrim ||
    (currentTrim !== "" && submittedTrim.startsWith(currentTrim)) ||
    (currentTrim !== "" && submittedTrim.endsWith(`\n\n${currentTrim}`))
  ) {
    store.setComposerDraftForSession(sessionRef, "", "persist");
  }
}

function restoreSubmittedDraft(
  store: ComposerStore,
  sessionRef: SessionRef,
  submittedDraft: string,
): void {
  const key = sessionKey(sessionRef);
  const current = store.conversationState.composerDraftsBySession.get(key);
  if (current?.trim()) return;
  store.setComposerDraftForSession(sessionRef, submittedDraft, "persist");
}

async function persistAttachmentsSafely(
  store: ComposerStore,
  key: string,
  attachments: readonly ComposerAttachment[],
): Promise<void> {
  try {
    await store.persistComposerAttachments(key, attachments);
  } catch (error) {
    console.warn("[app-store] could not persist composer attachments:", error);
  }
}

function removeSubmittedAttachments(
  store: ComposerStore,
  sessionRef: SessionRef,
  attachments: readonly ComposerAttachment[],
): readonly ComposerAttachment[] {
  const key = sessionKey(sessionRef);
  const current = store.conversationState.composerAttachmentsBySession.get(key) ?? [];
  if (attachments.length === 0) return current;
  const submittedIds = new Set(attachments.map((attachment) => attachment.id));
  const remaining = current.filter((attachment) => !submittedIds.has(attachment.id));
  if (remaining.length > 0) {
    store.conversationState.composerAttachmentsBySession.set(key, remaining);
  } else {
    store.conversationState.composerAttachmentsBySession.delete(key);
  }
  store.publishComposerAttachments(sessionRef, remaining);
  return remaining;
}

async function restoreSubmittedAttachments(
  store: ComposerStore,
  sessionRef: SessionRef,
  attachments: readonly ComposerAttachment[],
): Promise<void> {
  if (attachments.length === 0) return;
  const key = sessionKey(sessionRef);
  const current = store.conversationState.composerAttachmentsBySession.get(key) ?? [];
  const currentIds = new Set(current.map((attachment) => attachment.id));
  const restored = [
    ...current,
    ...cloneComposerAttachments(attachments.filter((attachment) => !currentIds.has(attachment.id))),
  ];
  store.conversationState.composerAttachmentsBySession.set(key, restored);
  store.publishComposerAttachments(sessionRef, restored);
  await persistAttachmentsSafely(store, key, restored);
}

function trackOptimisticQueuedSteer(
  store: ComposerStore,
  sessionRef: SessionRef,
  message: QueuedComposerMessage,
): void {
  const key = sessionKey(sessionRef);
  const pendingBySession = store.conversationState.optimisticQueuedComposerMessagesBySession;
  if (pendingBySession) {
    const pending = pendingBySession.get(key) ?? [];
    pendingBySession.set(key, [...pending.filter((entry) => entry.id !== message.id), message]);
  }
  const sessionMessage = toSessionQueuedMessages([message])[0];
  if (!sessionMessage) return;
  appendQueuedUserMessage(store.conversationState.transcriptCache, sessionRef, sessionMessage);
  store.publishSelectedTranscriptFor(sessionRef);
}

function hasOptimisticQueuedSteer(
  store: ComposerStore,
  sessionRef: SessionRef,
  messageId: string,
): boolean {
  return (
    store.conversationState.optimisticQueuedComposerMessagesBySession
      ?.get(sessionKey(sessionRef))
      ?.some((message) => message.id === messageId) ?? false
  );
}

function clearOptimisticQueuedSteerTracking(
  store: ComposerStore,
  sessionRef: SessionRef,
  messageId: string,
  options: { readonly removeTranscript?: boolean } = {},
): void {
  const key = sessionKey(sessionRef);
  const pendingBySession = store.conversationState.optimisticQueuedComposerMessagesBySession;
  const pending = pendingBySession?.get(key);
  if (pending && pendingBySession) {
    const next = pending.filter((message) => message.id !== messageId);
    if (next.length > 0) pendingBySession.set(key, next);
    else pendingBySession.delete(key);
  }
  if (options.removeTranscript) {
    const transcript = store.conversationState.transcriptCache.get(key) ?? [];
    store.conversationState.transcriptCache.set(
      key,
      transcript.filter((message) => message.id !== messageId),
    );
    store.publishSelectedTranscriptFor(sessionRef);
  }
}

function removeOptimisticQueuedUserMessage(
  store: ComposerStore,
  sessionRef: SessionRef,
  messageId: string,
): void {
  clearOptimisticQueuedSteerTracking(store, sessionRef, messageId, { removeTranscript: true });
  store.forgetQueuedComposerMessage?.(sessionRef, messageId);
}

/** Eagerly merge config fields so finishSessionChange sees them before the async sessionUpdated event arrives. */
function syncSessionConfig(store: ComposerStore, key: string, patch: Partial<SessionConfig>): void {
  const current = store.conversationState.sessionConfigBySession.get(key) ?? {};
  store.conversationState.sessionConfigBySession.set(key, { ...current, ...patch });
}

async function runComposerCommand(
  store: ComposerStore,
  sessionRef: SessionRef,
  commandText: string,
): Promise<DesktopAppState | undefined> {
  const parsed = parseComposerCommand(commandText);
  if (!parsed) {
    const message = incompleteComposerCommandMessage(commandText);
    if (message) {
      return store.withSessionError(sessionRef, message);
    }
    return undefined;
  }

  const key = sessionKey(sessionRef);

  if (parsed.type === "model") {
    await store.driver.setSessionModel(sessionRef, {
      provider: parsed.provider,
      modelId: parsed.modelId,
    });
    syncSessionConfig(store, key, { provider: parsed.provider, modelId: parsed.modelId });
    return finishComposerCommand(
      store,
      sessionRef,
      key,
      `Model set to ${parsed.provider}:${parsed.modelId}`,
    );
  }

  if (parsed.type === "thinking") {
    await store.driver.setSessionThinkingLevel(sessionRef, parsed.thinkingLevel);
    syncSessionConfig(store, key, { thinkingLevel: parsed.thinkingLevel });
    return finishComposerCommand(store, sessionRef, key, `Thinking set to ${parsed.thinkingLevel}`);
  }

  if (parsed.type === "status") {
    return finishComposerCommand(
      store,
      sessionRef,
      key,
      formatSessionConfigStatus(store.conversationState.sessionConfigBySession.get(key)),
    );
  }

  if (parsed.type === "session") {
    const session = store.describeSession(sessionRef);
    const parts = [
      `Session ${session?.title ?? sessionRef.sessionId}`,
      `ID ${sessionRef.sessionId}`,
      session ? `Workspace ${session.workspaceName}` : undefined,
      session ? `Status ${session.status}` : undefined,
    ].filter(Boolean);
    return finishComposerCommand(store, sessionRef, key, parts.join(" · "));
  }

  if (parsed.type === "name") {
    store.clearPendingAutoTitle(sessionRef);
    await store.driver.renameSession(sessionRef, parsed.title);
    return finishComposerCommand(store, sessionRef, key, `Session renamed to ${parsed.title}`, {
      sessionTitle: parsed.title,
    });
  }

  if (parsed.type === "compact") {
    await store.driver.compactSession(sessionRef, parsed.customInstructions);
    await store.reloadTranscriptFromDriver(sessionRef);
    return finishComposerCommand(store, sessionRef, key, "Compacted session context");
  }

  if (parsed.type === "reload") {
    store.clearExtensionUiForSession(sessionRef);
    await store.driver.reloadSession(sessionRef);
    await store.refreshSessionCommandsFor(sessionRef);
    return finishComposerCommand(store, sessionRef, key, "Reloaded session resources");
  }

  return store.withSessionError(sessionRef, `Unsupported slash command: ${commandText}`);
}

function appendLocalActivity(store: ComposerStore, sessionRef: SessionRef, label: string): void {
  const key = sessionKey(sessionRef);
  const transcript = [...(store.conversationState.transcriptCache.get(key) ?? [])];
  transcript.push(makeActivityItem(label));
  store.conversationState.transcriptCache.set(key, transcript);
}

/**
 * A typed slash command ran: it consumed the command text, so clear the draft, then record the
 * change. Attachments stay for the next message, since a command is not a message.
 */
function finishComposerCommand(
  store: ComposerStore,
  sessionRef: SessionRef,
  key: string,
  label: string,
  options: { readonly sessionTitle?: string } = {},
): DesktopAppState {
  store.setComposerDraftForSession(sessionRef, "", "command");
  return finishSessionChange(store, sessionRef, key, label, options);
}

/** Record a session change in the transcript and sidebar without touching the composer. */
function finishSessionChange(
  store: ComposerStore,
  sessionRef: SessionRef,
  key: string,
  label: string,
  options: { readonly sessionTitle?: string } = {},
): DesktopAppState {
  appendLocalActivity(store, sessionRef, label);
  const transcript = store.conversationState.transcriptCache.get(key) ?? [];
  const preview = previewFromTranscript(transcript);
  store.applyLocalSessionUpdate(sessionRef, {
    ...(options.sessionTitle ? { title: options.sessionTitle } : {}),
    ...(preview ? { preview } : {}),
    config: store.conversationState.sessionConfigBySession.get(key),
  });
  store.schedulePersistUiState();
  const snapshot = store.emit();
  store.publishSelectedTranscriptFor(sessionRef);
  return snapshot;
}
