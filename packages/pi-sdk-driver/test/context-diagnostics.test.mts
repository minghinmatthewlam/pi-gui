import assert from "node:assert/strict";
import test from "node:test";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { withLocalContextBudget } from "../dist/local-context-budget.js";

const model = {
  id: "fixture",
  name: "Fixture",
  provider: "fixture",
  api: "openai-completions" as const,
  baseUrl: "http://127.0.0.1:1234/v1",
  contextWindow: 8192,
  maxTokens: 1024,
  input: ["text" as const],
  reasoning: false,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

await test("local projection reports content-free byte counts and diagnostic failures cannot block a request", async () => {
  const events: Record<string, unknown>[] = [];
  const messages = [
    {
      role: "toolResult",
      toolCallId: "call",
      toolName: "bash",
      content: [{ type: "text", text: "SECRET".repeat(2000) }],
      isError: false,
      timestamp: 0,
    },
  ];
  const context = { messages } as never;
  let transmitted = 0;
  const fakeStream = ((_model, _context, options) => {
    transmitted++;
    return options.onPayload?.({ messages: _context.messages, tools: [], max_tokens: 512 }, _model);
  }) as typeof streamSimple;
  await withLocalContextBudget(
    fakeStream,
    undefined,
    () => false,
    (event) => events.push(event),
  )(model, context, {});
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "context_projection");
  assert.ok(Number(events[0].messagesBeforeBytes) > Number(events[0].messagesAfterBytes));
  assert.equal(events[0].measurement, "json_utf8_bytes");
  assert.doesNotMatch(JSON.stringify(events), /SECRET|call/);
  await withLocalContextBudget(
    fakeStream,
    undefined,
    () => false,
    () => {
      throw new Error("audit unavailable");
    },
  )(model, context, {});
  assert.equal(transmitted, 2);
  const cloud = { ...model, baseUrl: "https://example.com/v1" };
  await withLocalContextBudget(
    fakeStream,
    undefined,
    () => false,
    (event) => events.push(event),
  )(cloud, context, {});
  // Every OpenAI-compatible window, including large cloud windows, gets the projection.
  assert.equal(events.length, 2);
  await withLocalContextBudget(
    fakeStream,
    undefined,
    () => false,
    (event) => events.push(event),
  )({ ...cloud, contextWindow: 200_000 }, context, {});
  assert.equal(events.length, 3);
  await withLocalContextBudget(
    fakeStream,
    undefined,
    () => false,
    (event) => events.push(event),
  )({ ...cloud, contextWindow: 1_000_000 }, context, {});
  assert.equal(events.length, 4);
});

await test("compaction audit correlates local retry outcomes and clears state across sessions", async () => {
  const { contextDiagnosticsExtension } = await import("../dist/context-diagnostics.js");
  const events: Record<string, unknown>[] = [];
  const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
  await contextDiagnosticsExtension({ record: (event) => events.push(event) })({
    on: (name: string, callback: (event: unknown, ctx: unknown) => void) =>
      handlers.set(name, callback),
  } as never);
  const ctx = { model, sessionManager: { getSessionId: () => "session-a" } };
  const fire = (name: string, event: unknown = {}, context = ctx) =>
    handlers.get(name)!(event, context);
  fire("session_before_compact", {
    reason: "overflow",
    willRetry: true,
    preparation: { tokensBefore: 7800 },
  });
  fire("session_compact", {
    reason: "overflow",
    willRetry: true,
    fromExtension: true,
    compactionEntry: { summary: "PRIVATE SUMMARY", tokensBefore: 7800 },
  });
  fire("agent_end", {
    messages: [{ role: "assistant", stopReason: "error", errorMessage: "PRIVATE ERROR" }],
  });
  assert.equal(events.at(-1)?.event, "context_retry_result");
  assert.equal(events.at(-1)?.outcome, "error");
  assert.equal(events.at(-1)?.sessionId, "session-a");
  fire("session_compact", {
    reason: "overflow",
    willRetry: true,
    fromExtension: true,
    compactionEntry: { summary: "x", tokensBefore: 7800 },
  });
  fire("session_start");
  const count = events.length;
  fire(
    "agent_end",
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    { ...ctx, sessionManager: { getSessionId: () => "session-b" } },
  );
  assert.equal(events.length, count);
  fire("session_compact_failed", {
    reason: "manual",
    aborted: true,
    fromExtension: false,
    willRetry: false,
    errorMessage: "PRIVATE ERROR",
  });
  assert.equal(events.at(-1)?.aborted, true);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});

await test("projection event reports saved bytes as the positive difference", async () => {
  const events: Record<string, unknown>[] = [];
  const messages = [
    {
      role: "toolResult",
      toolCallId: "call",
      toolName: "bash",
      content: [{ type: "text", text: "DATA".repeat(4000) }],
      isError: false,
      timestamp: 0,
    },
  ];
  const fakeStream = ((_model, _context, options) =>
    options.onPayload(
      { messages: _context.messages, tools: [], max_tokens: 512 },
      _model,
    )) as typeof streamSimple;
  await withLocalContextBudget(
    fakeStream,
    undefined,
    () => false,
    (event) => events.push(event),
  )(model, { messages } as never, {});
  const projection = events.find((event) => event.event === "context_projection")!;
  assert.ok(projection);
  const expected = Number(projection.messagesBeforeBytes) - Number(projection.messagesAfterBytes);
  assert.ok(expected > 0);
  assert.equal(projection.savedBytes, expected);
});

await test("exhausted output budget is observable without logging the rejected payload", async () => {
  const events: Record<string, unknown>[] = [];
  const fakeStream = ((_model, _context, options) =>
    options.onPayload({ max_tokens: 1, messages: ["PRIVATE"] }, _model)) as typeof streamSimple;
  await assert.rejects(
    async () =>
      withLocalContextBudget(
        fakeStream,
        undefined,
        () => false,
        (event) => events.push(event),
      )(model, { messages: [] }, {}),
    /available context/,
  );
  assert.equal(events.at(-1)?.event, "context_request_rejected");
  assert.equal(events.at(-1)?.reason, "output_budget");
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});
