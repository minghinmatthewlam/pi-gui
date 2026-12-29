import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { askUserExtension } from "../dist/ask-user.js";

type Handler = (event: unknown, ctx?: unknown) => unknown;
async function setup() {
  const hooks = new Map<string, Handler[]>();
  const tools = new Map<string, ToolDefinition>();
  const entries: { type: string; data: unknown }[] = [];
  await askUserExtension({
    on(name: string, handler: Handler) {
      const list = hooks.get(name) ?? [];
      list.push(handler);
      hooks.set(name, list);
    },
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    appendEntry(type: string, data: unknown) {
      entries.push({ type, data });
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  const call = (name: string, event: unknown) => {
    let result: unknown;
    for (const handler of hooks.get(name) ?? []) {
      const next = handler(event);
      if (next !== undefined) result = next;
    }
    return result as { block?: boolean; terminate?: boolean; reason?: string } | undefined;
  };
  const tool = tools.get("ask_user")!;
  const input = (event: unknown) => {
    let result: unknown;
    for (const handler of hooks.get("input") ?? []) {
      const next = handler(event);
      if (next !== undefined) result = next;
    }
    return result;
  };
  return {
    hooks,
    tools,
    entries,
    call,
    input,
    tool,
    execute: (id: string, params: unknown) =>
      tool.execute(id, params as never, undefined, undefined, {} as never),
  };
}

await test("ask_user is sequential and pauses the run until the next user message", async () => {
  const h = await setup();
  assert.equal(h.tool.executionMode, "sequential");
  const shown = (await h.execute("ask-1", {
    question: "Which color?",
    options: ["Gray", "Red"],
  })) as { terminate?: boolean; content: { text?: string }[] };
  assert.equal(shown.terminate, true);
  assert.match(shown.content[0]?.text ?? "", /question is shown/i);
  assert.equal(h.entries.length, 1);
  for (const toolName of ["edit", "write", "bash", "read"]) {
    const blocked = h.call("tool_call", { toolName, toolCallId: `blocked-${toolName}` });
    assert.equal(blocked?.block, true, toolName);
    assert.equal(blocked?.terminate, true, toolName);
    assert.match(blocked?.reason ?? "", /waiting for the user's answer/i);
  }
  assert.equal(
    h.call("tool_call", { toolName: "ask_user", toolCallId: "blocked-ask_user" }),
    undefined,
    "a duplicate ask_user is handled by its tool result instead of an error block",
  );
  const duplicate = (await h.execute("ask-dup", {
    question: "Second?",
    options: ["Yes"],
  })) as { terminate?: boolean; content: { text?: string }[] };
  assert.equal(duplicate.terminate, true);
  assert.match(duplicate.content[0]?.text ?? "", /already waiting/i);
  assert.equal(h.entries.length, 1, "the duplicate question does not add a card");
  h.call("before_agent_start", { messageType: "custom" });
  assert.equal(
    h.call("tool_call", { toolName: "edit" })?.block,
    true,
    "a custom continuation cannot bypass the pending user answer",
  );
  h.call("before_agent_start", { messageType: "user", prompt: "Gray" });
  assert.equal(h.call("tool_call", { toolName: "edit" }), undefined);
  assert.equal(h.entries.length, 2);
  const answered = h.entries[1] as { type: string; data: Record<string, unknown> };
  assert.equal(answered.type, "pi-gui.card");
  assert.equal(answered.data.key, (h.entries[0]?.data as { key?: string }).key);
  assert.equal(answered.data.title, "Which color?");
  assert.equal(answered.data.selected, "Gray");
  const second = (await h.execute("ask-2", {
    question: "Ask again?",
    options: ["Yes"],
  })) as { terminate?: boolean };
  assert.equal(second.terminate, true);
  assert.equal(h.entries.length, 3);
  assert.equal((h.entries[2]?.data as { selected?: string }).selected, undefined);
});

await test("a steered user reply clears the pending question and unblocks tools", async () => {
  const h = await setup();
  await h.execute("ask-steer", { question: "Which color?", options: ["Gray", "Red"] });
  assert.equal(h.call("tool_call", { toolName: "edit" })?.block, true);
  h.input({
    type: "input",
    text: "Red",
    source: "interactive",
    streamingBehavior: "steer",
  });
  assert.equal(h.entries.length, 2, "the steer appends the answer card once");
  const answered = h.entries[1] as { data: { key: string; selected?: string } };
  assert.equal(answered.data.selected, "Red");
  assert.equal(h.call("tool_call", { toolName: "edit" }), undefined);
  // The idle prompt path still fires before_agent_start afterwards; it must not duplicate.
  h.call("before_agent_start", { messageType: "user", prompt: "Red" });
  assert.equal(h.entries.length, 2);
  const next = (await h.execute("ask-next", {
    question: "Next?",
    options: ["A", "B"],
  })) as { terminate?: boolean; content: { text?: string }[] };
  assert.equal(next.terminate, true);
  assert.match(next.content[0]?.text ?? "", /question is shown/i);
  assert.equal(h.entries.length, 3);
  assert.equal(h.call("tool_call", { toolName: "ask_user", toolCallId: "ask-next" }), undefined);
});

await test("an extension-originated input does not answer a pending question", async () => {
  const h = await setup();
  await h.execute("ask-ext", { question: "Which color?", options: ["Gray", "Red"] });
  h.input({ type: "input", text: "auto note", source: "extension" });
  assert.equal(h.entries.length, 1);
  assert.equal(h.call("tool_call", { toolName: "edit" })?.block, true);
});

await test("an invalid ask_user call does not pause tools", async () => {
  const h = await setup();
  await assert.rejects(() => h.execute("bad", { question: "", options: ["A"] }));
  assert.equal(h.entries.length, 0);
  assert.equal(h.call("tool_call", { toolName: "edit" }), undefined);
});
