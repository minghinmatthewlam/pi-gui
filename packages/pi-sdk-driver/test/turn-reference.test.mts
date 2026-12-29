import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

await test("turn references preserve the system prefix and transcript without accumulating", async () => {
  const { installTurnReference } = await import("../dist/turn-reference.js");
  type Message = {
    role: string;
    content: string | { type: string; text: string }[];
    timestamp?: number;
  };
  type Hook = (
    event: { messages?: Message[] },
    ctx: { model: { baseUrl: string } },
  ) => { messages: Message[] } | undefined;
  const hooks = new Map<string, Hook>();
  const setReference = installTurnReference({
    on(name: string, handler: Hook) {
      hooks.set(name, handler);
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  const local = { model: { baseUrl: "http://localhost:1234/v1" } };
  const messages = [
    { role: "user", content: "Earlier request", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "Earlier answer" }] },
    { role: "user", content: [{ type: "text", text: "Current request" }], timestamp: 2 },
  ];
  const original = structuredClone(messages);
  setReference("Checked reference");
  const result = hooks.get("context")!({ messages }, local);
  assert.deepEqual(messages, original);
  assert.ok(result);
  assert.deepEqual(result.messages.slice(0, 2), messages.slice(0, 2));
  assert.match(JSON.stringify(result.messages.at(-1)), /Checked reference/);
  assert.equal(result.messages.at(-1)?.timestamp, 2);
  assert.deepEqual(hooks.get("context")!({ messages }, local), result);
  // Turn references are policy-free: callers decide whether project data may be injected.
  assert.match(
    JSON.stringify(
      hooks.get("context")!({ messages }, { model: { baseUrl: "https://example.com" } }),
    ),
    /Checked reference/,
  );
  hooks.get("before_agent_start")!({}, local);
  assert.equal(hooks.get("context")!({ messages }, local), undefined);
  setReference("New reference");
  assert.doesNotMatch(
    JSON.stringify(hooks.get("context")!({ messages }, local)),
    /Checked reference/,
  );
  hooks.get("session_start")!({}, local);
  assert.equal(hooks.get("context")!({ messages }, local), undefined);
});
