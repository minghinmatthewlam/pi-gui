import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { deleteSavedMessage } from "../dist/message-deletion.js";
import { transcriptFromSession } from "../dist/session-supervisor-utils.js";
import { transcriptOutputTool } from "../dist/transcript-output.js";

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const assistant = (content: AssistantMessage["content"]): AssistantMessage => ({
  role: "assistant",
  content,
  api: "openai-completions",
  provider: "test",
  model: "test",
  usage,
  stopReason: "stop",
  timestamp: 1,
});

await test("deleting a user turn removes tool pairs and responses but preserves later turns and originals", () => {
  const manager = SessionManager.inMemory();
  const user = manager.appendMessage({ role: "user", content: "delete me", timestamp: 0 });
  manager.appendMessage(
    assistant([
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "test" } },
    ]) as never,
  );
  manager.appendMessage({
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text: "result" }],
    isError: false,
    timestamp: 1,
  });
  manager.appendMessage(assistant([{ type: "text", text: "delete response" }]) as never);
  const next = manager.appendMessage({ role: "user", content: "keep me", timestamp: 2 });
  manager.appendMessage(assistant([{ type: "text", text: "keep response" }]) as never);
  deleteSavedMessage(manager, user);
  const context = JSON.stringify(manager.buildSessionContext().messages);
  assert.doesNotMatch(context, /delete me|delete response|call-1/);
  assert.match(context, /keep me/);
  assert.match(context, /keep response/);
  const transcript = JSON.stringify(transcriptFromSession(manager));
  assert.doesNotMatch(transcript, /delete me|delete response|call-1/);
  assert.match(transcript, /keep me/);
  assert.match(JSON.stringify(manager.getEntries()), /delete me/);
  manager.branch(next);
  assert.match(JSON.stringify(transcriptFromSession(manager)), /delete me/);
});

await test("assistant deletion preserves the user's question and later turn", () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage({ role: "user", content: "question", timestamp: 0 });
  const reply = manager.appendMessage(assistant([{ type: "text", text: "answer" }]) as never);
  manager.appendMessage({ role: "user", content: "next question", timestamp: 2 });
  deleteSavedMessage(manager, reply);
  const context = JSON.stringify(manager.buildSessionContext().messages);
  assert.match(context, /question/);
  assert.doesNotMatch(context, /answer/);
});

await test("summary-covered and missing messages fail without partial history writes", () => {
  const manager = SessionManager.inMemory();
  const user = manager.appendMessage({ role: "user", content: "secret", timestamp: 0 });
  manager.appendCompaction("summary includes secret", user, 1000);
  const before = JSON.stringify(manager.getEntries());
  assert.throws(() => deleteSavedMessage(manager, user), /summary/);
  assert.throws(() => deleteSavedMessage(manager, "missing"), /not available/);
  assert.equal(JSON.stringify(manager.getEntries()), before);
});

await test("deleted text cannot be reintroduced by transcript history search", async () => {
  const manager = SessionManager.inMemory();
  const user = manager.appendMessage({ role: "user", content: "hidden marker 8871", timestamp: 0 });
  deleteSavedMessage(manager, user);
  const result = await transcriptOutputTool.execute(
    "search",
    { query: "8871" },
    undefined,
    undefined,
    { sessionManager: manager } as never,
  );
  assert.doesNotMatch(JSON.stringify(result), /hidden marker/);
});

await test("a later compaction cannot resurrect a deleted retained message in the display", () => {
  const manager = SessionManager.inMemory();
  const user = manager.appendMessage({
    role: "user",
    content: "deleted retained message",
    timestamp: 0,
  });
  manager.appendMessage({ role: "user", content: "keep later message", timestamp: 1 });
  deleteSavedMessage(manager, user);
  manager.appendCompaction("summary without deleted data", user, 1000);
  assert.doesNotMatch(JSON.stringify(transcriptFromSession(manager)), /deleted retained message/);
  assert.doesNotMatch(
    JSON.stringify(manager.buildSessionContext().messages),
    /deleted retained message/,
  );
});
