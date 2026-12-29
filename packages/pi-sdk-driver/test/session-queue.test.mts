import assert from "node:assert/strict";
import test from "node:test";
import {
  cloneQueuedMessage,
  forgetDeliveredQueuedMessages,
  queuedMessageFromInput,
  reconcileQueuedMessagesForStartedUserMessage,
  takeStartingQueuedMessage,
  type QueuedMessageOwner,
} from "../dist/session-queue.js";
import { injectFileAttachmentPreamble } from "../dist/session-supervisor-utils.js";

function owner(messages: QueuedMessageOwner["queuedMessages"]): QueuedMessageOwner {
  return {
    queuedMessages: messages,
    startingQueuedMessage: undefined,
    startedQueuedMessageIds: new Set<string>(),
    updatedAt: "start",
  };
}

const message = (id: string, mode: "steer" | "followUp", text = id) => ({
  id,
  mode,
  text,
  createdAt: "t0",
  updatedAt: "t0",
});

await test("a queued message input copies its attachments and gets its own id", () => {
  const input = {
    text: "next",
    deliverAs: "followUp" as const,
    attachments: [{ id: "a", name: "a.png", mimeType: "image/png", data: "eA==" }],
  };
  const first = queuedMessageFromInput(input as never, "now");
  const second = queuedMessageFromInput(input as never, "now");
  assert.equal(first.mode, "followUp");
  assert.equal(first.createdAt, "now");
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first.attachments, input.attachments);
  assert.notEqual(first.attachments?.[0], input.attachments[0]);
});

await test("a queued message input keeps a client message id", () => {
  const message = queuedMessageFromInput(
    { text: "steer", deliverAs: "steer", messageId: "optimistic-1" } as never,
    "now",
  );
  assert.equal(message.id, "optimistic-1");
});

await test("cloning a queued message copies attachments instead of sharing them", () => {
  const original = {
    ...message("one", "steer"),
    attachments: [{ id: "a", name: "a.png", mimeType: "image/png", data: "eA==" }],
  };
  const copy = cloneQueuedMessage(original);
  copy.attachments![0]!.data = "changed";
  assert.equal(original.attachments[0]!.data, "eA==");
});

await test("pi keeps the last messages it still holds and marks the rest as started", () => {
  const record = owner([
    message("s1", "steer"),
    message("s2", "steer"),
    message("s3", "steer"),
    message("f1", "followUp"),
  ]);
  const session = {
    getSteeringMessages: () => ["one"],
    getFollowUpMessages: () => ["two"],
  };
  const remaining = forgetDeliveredQueuedMessages(record, session as never);
  assert.deepEqual(
    remaining.map((entry) => entry.id),
    ["s3", "f1"],
  );
  assert.deepEqual([...record.startedQueuedMessageIds].sort(), ["s1", "s2"]);
});

await test("starting a queued message takes it off the pending marker", () => {
  const record = owner([]);
  record.startingQueuedMessage = message("q", "steer");
  assert.equal(takeStartingQueuedMessage(record, "later")?.id, "q");
  assert.equal(record.startingQueuedMessage, undefined);
  assert.equal(record.updatedAt, "later");
  assert.equal(takeStartingQueuedMessage(record, "again"), undefined);
});

await test("a started user turn matches a file-attachment preamble without dropping the queue", () => {
  const attachments = [
    { kind: "file" as const, name: "notes.txt", mimeType: "text/plain", fsPath: "notes.txt" },
  ];
  const record = owner([
    { ...message("file-steer", "steer", "read this"), attachments },
    message("next", "steer", "next"),
  ]);
  const started = reconcileQueuedMessagesForStartedUserMessage(
    record,
    { content: [{ type: "text", text: injectFileAttachmentPreamble("read this", attachments) }] },
    "t1",
  );
  assert.equal(started?.id, "file-steer");
  assert.deepEqual(
    record.queuedMessages.map((entry) => entry.id),
    ["next"],
  );
});

await test("a started user turn matches an expanded slash command steer", () => {
  const record = owner([
    message("skill", "steer", "/skill:demo fix"),
    message("plain", "steer", "plain"),
  ]);
  const started = reconcileQueuedMessagesForStartedUserMessage(
    record,
    { content: '<skill name="demo">expanded body</skill>' },
    "t1",
  );
  assert.equal(started?.id, "skill");
  assert.deepEqual(
    record.queuedMessages.map((entry) => entry.id),
    ["plain"],
  );
});

await test("a started user turn reconciles the matching queued message by mode and text", () => {
  const record = owner([message("s", "steer", "same"), message("f", "followUp", "same")]);
  const started = reconcileQueuedMessagesForStartedUserMessage(record, { content: "same" }, "t1");
  assert.equal(started?.id, "s");
  assert.equal(record.updatedAt, "t1");
  assert.deepEqual(
    record.queuedMessages.map((entry) => entry.id),
    ["f"],
  );
  assert.equal(
    reconcileQueuedMessagesForStartedUserMessage(record, { content: "absent" }, "t2"),
    undefined,
  );
  assert.equal(
    reconcileQueuedMessagesForStartedUserMessage(record, { content: "" }, "t3"),
    undefined,
  );
});
