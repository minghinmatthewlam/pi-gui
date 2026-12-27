import assert from "node:assert/strict";
import test from "node:test";
import {
  leakedCodemodeMarkup,
  UNPARSED_TOOL_CALL_RECOVERY_TYPE,
  unparsedToolCallExtension,
} from "../dist/unparsed-tool-call.js";

interface Handler {
  (event: unknown, ctx: unknown): unknown;
}

async function setup() {
  const hooks = new Map<string, Handler[]>();
  const notices: string[] = [];
  const on = (name: string, handler: Handler) => {
    hooks.set(name, [...(hooks.get(name) ?? []), handler]);
  };
  await unparsedToolCallExtension({ on } as never);
  const ctx = { ui: { notify: (message: string) => notices.push(message) } };
  const emit = async (name: string, event: unknown) => {
    let result;
    for (const handler of hooks.get(name) ?? []) {
      const next = await handler(event, ctx);
      if (next !== undefined) result = next;
    }
    return result;
  };
  return { notices, emit };
}

const assistant = (text: string, extra: Record<string, unknown> = {}) => ({
  role: "assistant",
  stopReason: "stop",
  content: [{ type: "text", text }],
  ...extra,
});

const leaked = [
  "Не в bounds дело. Проверяю, где на самом деле вершины.",
  "",
  "<codemode>",
  'const r = await tools.mcp__UnityMCP__execute_code({ action: "execute", code: `return 1;` });',
  "console.log(String(r.structuredContent));",
  "</parameter>",
  "</invoke>",
  "</calls>",
].join("\n");

await test("leaked codemode markup is stripped from the assistant message and the run continues with a hidden nudge", async () => {
  const h = await setup();
  const replaced = (await h.emit("message_end", { message: assistant(leaked) })) as {
    message?: { content: Array<{ type: string; text?: string }> };
  };
  assert.ok(replaced?.message, "message_end returns a replacement message");
  const text = replaced.message.content.map((p) => p.text ?? "").join("");
  assert.equal(text, "Не в bounds дело. Проверяю, где на самом деле вершины.");
  assert.equal(/<codemode>|<\/invoke>/.test(text), false);

  const boundary = (await h.emit("agent_before_settle", { outcome: "completed" })) as {
    continue?: boolean;
    entries?: Array<{ type?: string; customType?: string; display?: boolean; content?: string }>;
  };
  assert.equal(boundary?.continue, true);
  const entry = boundary?.entries?.[0];
  assert.equal(entry?.type, "custom_message");
  assert.equal(entry?.customType, UNPARSED_TOOL_CALL_RECOVERY_TYPE);
  assert.equal(entry?.display, false);
  assert.match(entry?.content ?? "", /codemode/);
});

await test("leaked codemode recovery is bounded and resets after settlement", async () => {
  const h = await setup();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await h.emit("message_end", { message: assistant(leaked) });
    const result = (await h.emit("agent_before_settle", { outcome: "completed" })) as {
      continue?: boolean;
    };
    assert.equal(result?.continue, true, `recovery ${attempt + 1} should run`);
  }
  await h.emit("message_end", { message: assistant(leaked) });
  assert.equal(await h.emit("agent_before_settle", { outcome: "completed" }), undefined);
  await h.emit("agent_settled", { aborted: false });
  await h.emit("message_end", { message: assistant(leaked) });
  const afterReset = (await h.emit("agent_before_settle", { outcome: "completed" })) as {
    continue?: boolean;
  };
  assert.equal(afterReset?.continue, true);
});

await test("leaves prose and messages with tool calls or non-stop outcomes untouched", async () => {
  const h = await setup();
  assert.equal(leakedCodemodeMarkup("просто текст").leaked, false);
  // A fenced example block is documentation, not a leaked call.
  const fenced = "```\n<codemode>\nawait tools.code();\n</invoke>\n```";
  assert.equal(leakedCodemodeMarkup(fenced).leaked, false);
  assert.equal(
    await h.emit("message_end", { message: assistant(leaked, { stopReason: "toolUse" }) }),
    undefined,
  );
  assert.equal(
    await h.emit("message_end", {
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "text", text: leaked },
          { type: "toolCall", id: "c1", name: "codemode", arguments: {} },
        ],
      },
    }),
    undefined,
  );
  // The original standalone <tool_call> warning still works.
  await h.emit("agent_end", {
    messages: [assistant('<tool_call>{"name":"code","arguments":{}}</tool_call>')],
  });
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0]!, /not executed/);
});
