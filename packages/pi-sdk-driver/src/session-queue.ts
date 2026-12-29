import type { SessionMessageInput, SessionQueuedMessage } from "@pi-gui/session-driver/types";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { injectFileAttachmentPreamble, messageText } from "./session-supervisor-utils.js";

/** The queue fields a managed session record must expose to these helpers. */
export interface QueuedMessageOwner {
  queuedMessages: SessionQueuedMessage[];
  startingQueuedMessage: SessionQueuedMessage | undefined;
  startedQueuedMessageIds: Set<string>;
  updatedAt: string;
}

export function cloneQueuedMessage(message: SessionQueuedMessage): SessionQueuedMessage {
  return {
    ...message,
    ...(message.attachments
      ? {
          attachments: message.attachments.map(
            (attachment: NonNullable<SessionQueuedMessage["attachments"]>[number]) => ({
              ...attachment,
            }),
          ),
        }
      : {}),
  };
}

export function queuedMessageFromInput(
  input: SessionMessageInput,
  timestamp: string,
): SessionQueuedMessage {
  return {
    id: input.messageId?.trim() ? input.messageId : randomUUID(),
    mode: input.deliverAs!,
    text: input.text,
    ...(input.attachments
      ? {
          attachments: input.attachments.map((attachment) => ({ ...attachment })),
        }
      : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/**
 * A message pi delivered stays listed when its text did not match the started one (pi expanded
 * a template, say). pi queues each kind in list order and takes from the front, so what it still
 * holds is the last of each kind, as many as it counts; the rest count as started. Call it only
 * when pi's queue was built from the list (no rebuild in flight).
 */
export function forgetDeliveredQueuedMessages(
  record: QueuedMessageOwner,
  session: AgentSession,
): SessionQueuedMessage[] {
  const steers = record.queuedMessages.filter((message) => message.mode === "steer");
  const followUps = record.queuedMessages.filter((message) => message.mode === "followUp");
  const held = new Set([
    ...steers.slice(Math.max(0, steers.length - session.getSteeringMessages().length)),
    ...followUps.slice(Math.max(0, followUps.length - session.getFollowUpMessages().length)),
  ]);
  for (const message of record.queuedMessages) {
    if (!held.has(message)) record.startedQueuedMessageIds.add(message.id);
  }
  record.queuedMessages = record.queuedMessages.filter((message) => held.has(message));
  return record.queuedMessages;
}

/** pi's first user message after a queued message started a turn is that message. */
export function takeStartingQueuedMessage(
  record: QueuedMessageOwner,
  timestamp: string,
): SessionQueuedMessage | undefined {
  const started = record.startingQueuedMessage;
  if (!started) return undefined;
  record.startingQueuedMessage = undefined;
  record.updatedAt = timestamp;
  return started;
}

export function reconcileQueuedMessagesForStartedUserMessage(
  record: QueuedMessageOwner,
  message: unknown,
  timestamp: string,
): SessionQueuedMessage | undefined {
  if (typeof message !== "object" || message === null) {
    return undefined;
  }

  const text = messageText(message as Record<string, unknown>);
  if (!text) {
    return undefined;
  }

  const takeAt = (index: number): SessionQueuedMessage | undefined => {
    if (index === -1) return undefined;
    const [started] = record.queuedMessages.splice(index, 1);
    record.updatedAt = timestamp;
    return started;
  };

  for (const mode of ["steer", "followUp"] as const) {
    const exact = record.queuedMessages.findIndex(
      (item) => item.mode === mode && item.text === text,
    );
    const started = takeAt(exact);
    if (started) return started;
  }

  // A file attachment adds a serialized preamble before the user's text, so pi's
  // started message no longer equals the queued text even though it is the same input.
  const attached = record.queuedMessages.findIndex(
    (item) =>
      item.attachments?.some((attachment) => attachment.kind === "file") &&
      text === injectFileAttachmentPreamble(item.text, item.attachments),
  );
  const attachedStarted = takeAt(attached);
  if (attachedStarted) return attachedStarted;

  // Skill and prompt-template commands are expanded by pi before delivery; match only
  // command-like steering entries so an unrelated transformed message stays queued.
  const expandedCommand = record.queuedMessages.findIndex(
    (item) => item.mode === "steer" && item.text.startsWith("/"),
  );
  return takeAt(expandedCommand);
}
