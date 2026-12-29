import { randomUUID } from "node:crypto";
import type {
  SessionCatalogEntry,
  WorkspaceCatalogEntry,
  WorktreeCatalogEntry,
} from "@pi-gui/catalogs";
import { sessionKey } from "@pi-gui/session-driver";
import type {
  SessionAttachment,
  SessionConfig,
  SessionQueuedMessage,
  SessionRef,
  SessionRetryStatus,
  SessionRunOutcome,
} from "@pi-gui/session-driver";
import type {
  ComposerAttachment,
  QueuedComposerMessage,
  SessionRecord,
  TranscriptMessage,
  WorktreeRecord,
  WorkspaceRecord,
  WorkspaceSessionTarget,
} from "../../contracts/desktop-state";
import {
  TOOL_IMAGE_SCHEME,
  isShownToolImageData,
  isToolImageBlock,
} from "../../contracts/tool-output-images";

export const LEGACY_TRANSCRIPT_HISTORY_LIMIT = 180;

function toolOutputContent(message: TranscriptMessage): readonly unknown[] | undefined {
  if (message.kind !== "tool" || typeof message.output !== "object" || message.output === null) {
    return undefined;
  }
  const { content } = message.output as Record<string, unknown>;
  return Array.isArray(content) ? content : undefined;
}

// Keyed by the stored objects, which are replaced rather than edited, so an unchanged transcript
// maps to the same array and the window's unchanged-transcript check still holds.
const transcriptsForWindow = new WeakMap<
  readonly TranscriptMessage[],
  readonly TranscriptMessage[]
>();
const messagesForWindow = new WeakMap<TranscriptMessage, TranscriptMessage>();
// Transcript arrays are replaced on writes, so these WeakMaps are invalidated with them.
const contentActivityByTranscript = new WeakMap<readonly TranscriptMessage[], string | null>();
const latestActivityByTranscript = new WeakMap<readonly TranscriptMessage[], string>();
const previewByTranscript = new WeakMap<
  readonly TranscriptMessage[],
  { readonly value: string | undefined }
>();

/**
 * The transcript as sent to a window: each tool-output image it can show becomes a URL main serves,
 * loaded when shown. Every image block loses its data and any `src` the tool set.
 */
export function transcriptForWindow(
  sessionRef: SessionRef,
  transcript: readonly TranscriptMessage[],
): readonly TranscriptMessage[] {
  let result = transcriptsForWindow.get(transcript);
  if (!result) {
    result = transcript.map((message) => messageForWindow(sessionRef, message));
    transcriptsForWindow.set(transcript, result);
  }
  return result;
}

function messageForWindow(sessionRef: SessionRef, message: TranscriptMessage): TranscriptMessage {
  const content = toolOutputContent(message);
  if (!content?.some(isToolImageBlock)) return message;
  let result = messagesForWindow.get(message);
  if (!result) {
    const url = (index: number) =>
      `${TOOL_IMAGE_SCHEME}://image/${[sessionRef.workspaceId, sessionRef.sessionId, message.id, String(index)].map(encodeURIComponent).join("/")}`;
    result = {
      ...message,
      output: {
        ...(message as { output: object }).output,
        content: content.map((block, index) =>
          isShownToolImageData(block)
            ? { type: "image", mimeType: block.mimeType, src: url(index) }
            : isToolImageBlock(block)
              ? {
                  type: "image",
                  ...(typeof block.mimeType === "string" ? { mimeType: block.mimeType } : {}),
                }
              : block,
        ),
      },
    } as TranscriptMessage;
    messagesForWindow.set(message, result);
  }
  return result;
}

/** Serves one tool-output image by the URL `transcriptForWindow` gave it. */
export function transcriptImageResponse(
  requestUrl: string,
  transcriptForKey: (key: string) => readonly TranscriptMessage[] | undefined,
): Response {
  const [workspaceId, sessionId, messageId, index] = new URL(requestUrl).pathname
    .split("/")
    .slice(1)
    .map(decodeURIComponent);
  const message =
    workspaceId && sessionId
      ? transcriptForKey(sessionKey({ workspaceId, sessionId }))?.find(
          (item) => item.kind === "tool" && item.id === messageId,
        )
      : undefined;
  const block = message ? toolOutputContent(message)?.[Number(index)] : undefined;
  if (!isShownToolImageData(block)) {
    return new Response("Not found", { status: 404 });
  }
  return new Response(new Uint8Array(Buffer.from(block.data, "base64")), {
    headers: { "content-type": block.mimeType },
  });
}

/**
 * Reference-equality skip for selected-transcript publishes. schemaInfo changes
 * independently of the transcript array (a late version-skew read lands after
 * the transcript settled), so it must participate in the comparison — otherwise
 * the "written by a newer runtime" republish is swallowed.
 */
export function shouldSkipSelectedTranscriptPublish(
  last:
    | {
        readonly sessionKey: string;
        readonly transcript: readonly TranscriptMessage[] | null;
        readonly schemaInfo: unknown;
      }
    | undefined,
  sessionKey: string,
  transcript: readonly TranscriptMessage[] | null,
  schemaInfo: unknown,
): boolean {
  return (
    last !== undefined &&
    last.sessionKey === sessionKey &&
    last.transcript === transcript &&
    last.schemaInfo === schemaInfo
  );
}

export function mapToRecord<V>(map: Map<string, V>): Record<string, V> {
  return Object.fromEntries(map.entries());
}

export function buildWorkspaceRecords(
  workspaces: readonly WorkspaceCatalogEntry[],
  worktrees: readonly WorktreeCatalogEntry[],
  sessions: readonly SessionCatalogEntry[],
  transcriptCache: Map<string, readonly TranscriptMessage[]>,
  runningSinceBySession: Map<string, string>,
  sessionConfigBySession: Map<string, SessionConfig>,
  lastViewedAtBySession: Map<string, string>,
  lastInteractedAtBySession: Map<string, string>,
  pinnedAtBySession: Map<string, string>,
  lastRunOutcomeBySession: Map<string, SessionRunOutcome>,
  activityPhaseBySession?: ReadonlyMap<string, NonNullable<SessionRecord["activityPhase"]>>,
  retryBySession?: ReadonlyMap<string, SessionRetryStatus>,
): WorkspaceRecord[] {
  const workspaceRoots = resolveWorkspaceRoots(workspaces, worktrees);

  return workspaces.map((workspace) => {
    const rootWorkspaceId = workspaceRoots.get(workspace.workspaceId);

    return {
      id: workspace.workspaceId,
      name: workspace.displayName,
      path: workspace.path,
      lastOpenedAt: workspace.lastOpenedAt,
      kind: rootWorkspaceId ? "worktree" : "primary",
      ...(rootWorkspaceId
        ? {
            rootWorkspaceId,
            branchName: linkedWorktreeBranchName(workspace, worktrees, rootWorkspaceId),
          }
        : {}),
      sessions: sessions
        .filter((session) => session.workspaceId === workspace.workspaceId)
        .map((session) =>
          buildSessionRecord(
            session,
            transcriptCache,
            runningSinceBySession,
            sessionConfigBySession,
            lastViewedAtBySession,
            lastInteractedAtBySession,
            pinnedAtBySession,
            lastRunOutcomeBySession,
            activityPhaseBySession,
            retryBySession,
          ),
        ),
    };
  });
}

export function buildWorktreeRecords(
  workspaces: readonly WorkspaceCatalogEntry[],
  worktrees: readonly WorktreeCatalogEntry[],
): Record<string, readonly WorktreeRecord[]> {
  const ownerByPath = resolveWorktreeOwners(worktrees);
  const linkedWorkspaceIdsByPath = new Map(
    workspaces.map((workspace) => [workspace.path, workspace.workspaceId] as const),
  );
  const groups = new Map<string, WorktreeRecord[]>();

  for (const worktree of worktrees) {
    if (worktree.kind !== "linked" || ownerByPath.get(worktree.path) !== worktree.workspaceId) {
      continue;
    }
    const entry: WorktreeRecord = {
      id: worktree.worktreeId,
      rootWorkspaceId: worktree.workspaceId,
      linkedWorkspaceId: linkedWorkspaceIdsByPath.get(worktree.path),
      name: worktree.displayName,
      path: worktree.path,
      status: worktree.status,
      branchName: worktree.branchName,
      updatedAt: worktree.updatedAt,
    };
    const existing = groups.get(worktree.workspaceId);
    if (existing) {
      existing.push(entry);
    } else {
      groups.set(worktree.workspaceId, [entry]);
    }
  }

  for (const entries of groups.values()) {
    entries.sort((left, right) => {
      if (left.updatedAt !== right.updatedAt) {
        return right.updatedAt.localeCompare(left.updatedAt);
      }
      return left.name.localeCompare(right.name);
    });
  }

  return mapToRecord(groups);
}

/**
 * The folder that lists each app worktree. The worktree sync gives every app
 * worktree one owner; the first row wins if an older catalog still has two.
 */
function resolveWorktreeOwners(worktrees: readonly WorktreeCatalogEntry[]): Map<string, string> {
  const ownerByPath = new Map<string, string>();
  for (const worktree of worktrees) {
    if (worktree.kind === "linked" && !ownerByPath.has(worktree.path)) {
      ownerByPath.set(worktree.path, worktree.workspaceId);
    }
  }
  return ownerByPath;
}

function resolveWorkspaceRoots(
  workspaces: readonly WorkspaceCatalogEntry[],
  worktrees: readonly WorktreeCatalogEntry[],
): Map<string, string | undefined> {
  const ownerByPath = resolveWorktreeOwners(worktrees);
  return new Map(
    workspaces.map((workspace) => {
      const owner = ownerByPath.get(workspace.path);
      return [workspace.workspaceId, owner === workspace.workspaceId ? undefined : owner] as const;
    }),
  );
}

function linkedWorktreeBranchName(
  workspace: WorkspaceCatalogEntry,
  worktrees: readonly WorktreeCatalogEntry[],
  rootWorkspaceId: string,
): string | undefined {
  return worktrees.find(
    (worktree) =>
      worktree.kind === "linked" &&
      worktree.path === workspace.path &&
      worktree.workspaceId === rootWorkspaceId,
  )?.branchName;
}

function buildSessionRecord(
  session: SessionCatalogEntry,
  transcriptCache: Map<string, readonly TranscriptMessage[]>,
  runningSinceBySession: Map<string, string>,
  sessionConfigBySession: Map<string, SessionConfig>,
  lastViewedAtBySession: Map<string, string>,
  lastInteractedAtBySession: Map<string, string>,
  pinnedAtBySession: Map<string, string>,
  lastRunOutcomeBySession: Map<string, SessionRunOutcome>,
  activityPhaseBySession?: ReadonlyMap<string, NonNullable<SessionRecord["activityPhase"]>>,
  retryBySession?: ReadonlyMap<string, SessionRetryStatus>,
): SessionRecord {
  const key = sessionKey(session.sessionRef);
  const transcript = transcriptCache.get(key) ?? [];
  const preview = previewFromTranscript(transcript) ?? session.previewSnippet ?? session.title;
  const lastViewedAt = lastViewedAtBySession.get(key);
  const lastInteractedAt = lastInteractedAtBySession.get(key);
  const pinnedAt = pinnedAtBySession.get(key);
  return {
    id: session.sessionRef.sessionId,
    title: session.title,
    updatedAt: session.updatedAt,
    pinnedAt,
    lastViewedAt,
    lastInteractedAt,
    archivedAt: session.archivedAt,
    preview,
    status: session.status,
    activityPhase: activityPhaseBySession?.get(key),
    retry: retryBySession?.get(key),
    runningSince: runningSinceBySession.get(key),
    lastRunOutcome: lastRunOutcomeBySession.get(key),
    hasUnseenUpdate: hasUnseenSessionUpdate(
      session.status,
      session.updatedAt,
      lastViewedAt,
      transcript,
    ),
    config: sessionConfigBySession.get(key),
  };
}

export function hasUnseenSessionUpdate(
  status: "idle" | "running" | "failed",
  updatedAt: string,
  lastViewedAt: string | undefined,
  transcript: readonly TranscriptMessage[],
): boolean {
  if (status === "running" || !lastViewedAt) {
    return false;
  }

  // Catalog mtime and local "Resumed session" rows can advance without a new reply.
  // When content is loaded, use its timestamps; unloaded threads still use the catalog.
  const contentActivityAt = transcriptContentActivityAt(transcript);
  const activityAt =
    contentActivityAt !== null ? contentActivityAt : transcript.length > 0 ? "" : updatedAt;
  return activityAt > lastViewedAt;
}

function transcriptContentActivityAt(transcript: readonly TranscriptMessage[]): string | null {
  if (contentActivityByTranscript.has(transcript)) {
    return contentActivityByTranscript.get(transcript) ?? null;
  }
  let latest: string | null = null;
  for (const item of transcript) {
    if (item.kind !== "message" && item.kind !== "tool" && item.kind !== "custom") continue;
    if (latest === null || item.createdAt > latest) latest = item.createdAt;
  }
  contentActivityByTranscript.set(transcript, latest);
  return latest;
}

export function latestSessionActivityAt(
  updatedAt: string,
  transcript: readonly TranscriptMessage[],
): string {
  let latest = latestActivityByTranscript.get(transcript);
  if (latest === undefined) {
    latest = "";
    for (const item of transcript) {
      if (item.createdAt > latest) latest = item.createdAt;
    }
    latestActivityByTranscript.set(transcript, latest);
  }
  return latest > updatedAt ? latest : updatedAt;
}

export function toSessionRef(target: WorkspaceSessionTarget): SessionRef {
  return {
    workspaceId: target.workspaceId,
    sessionId: target.sessionId,
  };
}

export function makeTranscriptMessage(role: "user" | "assistant", text: string): TranscriptMessage {
  return {
    kind: "message",
    id: randomUUID(),
    role,
    text,
    createdAt: new Date().toISOString(),
  };
}

export function makeTranscriptMessageWithAttachments(
  role: "user" | "assistant",
  text: string,
  attachments: NonNullable<Extract<TranscriptMessage, { kind: "message" }>["attachments"]>,
): TranscriptMessage {
  return {
    ...makeTranscriptMessage(role, text),
    ...(attachments?.length
      ? { attachments: attachments.map((attachment) => ({ ...attachment })) }
      : {}),
  };
}

export function cloneTranscriptMessage(message: TranscriptMessage): TranscriptMessage {
  if (message.kind === "message" && message.attachments) {
    return {
      ...message,
      attachments: message.attachments.map((attachment) => ({ ...attachment })),
    };
  }
  return { ...message };
}

export function cloneComposerAttachment(attachment: ComposerAttachment): ComposerAttachment {
  if (attachment.kind === "file") {
    return { ...attachment };
  }
  return {
    ...attachment,
    kind: "image",
  };
}

export function cloneComposerAttachments(
  attachments: readonly ComposerAttachment[],
): ComposerAttachment[] {
  return attachments.flatMap((attachment) => {
    const normalized = normalizeComposerAttachment(
      attachment as unknown as Record<string, unknown>,
    );
    return normalized ? [normalized] : [];
  });
}

export function toSessionAttachments(
  attachments: readonly ComposerAttachment[],
): SessionAttachment[] {
  return attachments.map((attachment) =>
    attachment.kind === "image"
      ? toImageAttachmentPayload(attachment)
      : toFileAttachmentPayload(attachment),
  );
}

export function toSessionQueuedMessages(
  messages: readonly QueuedComposerMessage[],
): SessionQueuedMessage[] {
  return messages.map((message) => ({
    id: message.id,
    mode: message.mode,
    text: message.text,
    ...(message.attachments.length > 0
      ? {
          attachments: toSessionAttachments(message.attachments),
        }
      : {}),
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  }));
}

export function mergeQueuedComposerMessages(
  previous: readonly QueuedComposerMessage[] | undefined,
  next: readonly SessionQueuedMessage[] | undefined,
): QueuedComposerMessage[] {
  if (!next || next.length === 0) {
    return [];
  }

  const previousById = new Map((previous ?? []).map((message) => [message.id, message]));
  return next.map((message) => {
    const existing = previousById.get(message.id);
    return {
      id: message.id,
      mode: message.mode,
      text: message.text,
      attachments: mergeQueuedComposerAttachments(
        existing?.attachments,
        message.attachments,
        message.id,
      ),
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
    };
  });
}

export function toTranscriptAttachments(
  attachments: readonly ComposerAttachment[],
): NonNullable<Extract<TranscriptMessage, { kind: "message" }>["attachments"]> {
  return attachments.map((attachment) =>
    attachment.kind === "image"
      ? toImageAttachmentPayload(attachment)
      : toFileAttachmentPayload(attachment),
  );
}

function toImageAttachmentPayload({
  data,
  mimeType,
  name,
}: Extract<ComposerAttachment, { readonly kind: "image" }>) {
  return {
    kind: "image" as const,
    data,
    mimeType,
    name,
  };
}

function toFileAttachmentPayload({
  fsPath,
  mimeType,
  name,
  sizeBytes,
}: Extract<ComposerAttachment, { readonly kind: "file" }>) {
  return {
    kind: "file" as const,
    fsPath,
    mimeType,
    name,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function mergeQueuedComposerAttachments(
  previous: readonly ComposerAttachment[] | undefined,
  next: readonly SessionAttachment[] | undefined,
  messageId: string,
): ComposerAttachment[] {
  if (!next || next.length === 0) {
    return [];
  }

  return next.map((attachment, index) => {
    const existing = previous?.[index];
    if (
      existing &&
      existing.kind === attachment.kind &&
      existing.name === attachment.name &&
      existing.mimeType === attachment.mimeType
    ) {
      if (
        existing.kind === "image" &&
        attachment.kind === "image" &&
        existing.data === attachment.data
      ) {
        return existing;
      }
      if (
        existing.kind === "file" &&
        attachment.kind === "file" &&
        existing.fsPath === attachment.fsPath &&
        existing.sizeBytes === attachment.sizeBytes
      ) {
        return existing;
      }
    }

    if (attachment.kind === "image") {
      return {
        id: `${messageId}:image:${index}:${randomUUID()}`,
        kind: "image",
        name: attachment.name ?? `Image ${index + 1}`,
        mimeType: attachment.mimeType,
        data: attachment.data,
      } satisfies ComposerAttachment;
    }

    return {
      id: `${messageId}:file:${index}:${randomUUID()}`,
      kind: "file",
      name: attachment.name,
      mimeType: attachment.mimeType,
      fsPath: attachment.fsPath,
      ...(attachment.sizeBytes !== undefined ? { sizeBytes: attachment.sizeBytes } : {}),
    } satisfies ComposerAttachment;
  });
}

function normalizeComposerAttachment(value: Record<string, unknown>): ComposerAttachment | null {
  if (
    (value.kind === "image" || value.kind === undefined) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.mimeType === "string" &&
    typeof value.data === "string"
  ) {
    return {
      id: value.id,
      kind: "image",
      name: value.name,
      mimeType: value.mimeType,
      data: value.data,
    };
  }

  if (
    value.kind === "file" &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.mimeType === "string" &&
    typeof value.fsPath === "string"
  ) {
    return {
      id: value.id,
      kind: "file",
      name: value.name,
      mimeType: value.mimeType,
      fsPath: value.fsPath,
      ...(typeof value.sizeBytes === "number" ? { sizeBytes: value.sizeBytes } : {}),
    };
  }

  return null;
}

export function makeActivityItem(
  label: string,
  options: Pick<
    Extract<TranscriptMessage, { kind: "activity" }>,
    "detail" | "metadata" | "tone"
  > = {},
): TranscriptMessage {
  return {
    kind: "activity",
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    label,
    ...options,
  };
}

export function makeSummaryItem(
  label: string,
  options: Partial<
    Pick<Extract<TranscriptMessage, { kind: "summary" }>, "metadata" | "presentation">
  > = {},
): TranscriptMessage {
  return {
    kind: "summary",
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    label,
    presentation: options.presentation ?? "inline",
    ...(options.metadata ? { metadata: options.metadata } : {}),
  };
}

export function makeToolItem(
  callId: string,
  toolName: string,
  status: "running" | "success" | "error",
  label: string,
  options: Pick<
    Extract<TranscriptMessage, { kind: "tool" }>,
    "detail" | "metadata" | "input" | "output" | "durationMs"
  > = {},
): TranscriptMessage {
  return {
    kind: "tool",
    id: callId,
    callId,
    toolName,
    status,
    label,
    createdAt: new Date().toISOString(),
    ...options,
  };
}

export function previewFromTranscript(
  transcript: readonly TranscriptMessage[],
): string | undefined {
  const cached = previewByTranscript.get(transcript);
  if (cached) return cached.value;
  let value: string | undefined;
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const item = transcript[index];
    if (!item) continue;
    if (item.kind === "message" && item.role === "assistant") {
      value = item.text;
      break;
    }
  }
  if (value === undefined) {
    for (let index = transcript.length - 1; index >= 0; index -= 1) {
      const item = transcript[index];
      if (!item) continue;
      if (item.kind === "message") {
        value = item.text;
        break;
      }
      if (item.kind === "tool" || item.kind === "activity") {
        value = item.label;
        break;
      }
    }
  }
  previewByTranscript.set(transcript, { value });
  return value;
}

export function formatElapsedDuration(startedAt: string, endedAt: string): string {
  const diffMs = Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
  const seconds = Math.max(1, Math.round(diffMs / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return remaining === 0 ? `${minutes}m` : `${minutes}m ${remaining}s`;
}
