import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { visionHelperExtension, visionImageDigest } from "../dist/vision-helper.js";

const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
type Handler = (event: unknown, ctx: unknown) => Promise<{ messages?: unknown[] } | undefined>;
async function setup(
  analyze: (
    image: typeof image,
    question: string,
    signal?: AbortSignal,
    options?: { targeted?: boolean },
  ) => Promise<string>,
) {
  const hooks = new Map<string, Handler>();
  const tools: ToolDefinition[] = [];
  const active: string[] = [];
  await visionHelperExtension(analyze)({
    on: (name: string, handler: Handler) => hooks.set(name, handler),
    registerTool: (tool: ToolDefinition) => tools.push(tool),
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active.splice(0, active.length, ...names);
    },
    getAllTools: () => tools,
  } as unknown as Parameters<ExtensionFactory>[0]);
  const messages = [
    { role: "user", content: [{ type: "text", text: "What is shown?" }, image], timestamp: 0 },
  ];
  const ctx = {
    model: { input: ["text"] },
    sessionManager: {
      getBranch: () => [{ id: "user-image", type: "message", message: messages[0] }],
    },
    ui: { notify() {} },
  };
  return { hooks, tools, active, messages, ctx };
}
await test("text-only image turns activate analyze_image and guide a focused dense-screenshot follow-up", async () => {
  const h = await setup(async () => "A dense screenshot.");
  assert.equal(h.active.includes("analyze_image"), false);
  await h.hooks.get("before_agent_start")!(
    {
      type: "before_agent_start",
      messageType: "user",
      prompt: "What is shown?",
      images: [image],
    },
    h.ctx,
  );
  assert.equal(h.active.includes("analyze_image"), true);
  const projected = JSON.stringify(await h.hooks.get("context")!({ messages: h.messages }, h.ctx));
  assert.match(projected, /dense screenshot/i);
  assert.match(projected, /analyze_image/);
  assert.match(projected, /one focused question/i);

  const native = await setup(async () => "must not run");
  await native.hooks.get("before_agent_start")!(
    {
      type: "before_agent_start",
      messageType: "user",
      prompt: "What is shown?",
      images: [image],
    },
    { ...native.ctx, model: { input: ["text", "image"] } },
  );
  assert.equal(native.active.includes("analyze_image"), false);
});

await test("branch images and read-tool image results activate analyze_image for follow-up turns", async () => {
  const branchImage = await setup(async () => "Older screenshot");
  await branchImage.hooks.get("before_agent_start")!(
    { type: "before_agent_start", messageType: "user", prompt: "Ask about the older image" },
    branchImage.ctx,
  );
  assert.equal(branchImage.active.includes("analyze_image"), true);

  const toolImage = await setup(async () => "Screenshot from read");
  await toolImage.hooks.get("tool_result")!(
    {
      type: "tool_result",
      toolName: "read",
      input: { path: "shot.png" },
      content: [{ type: "text", text: "Read image" }, image],
      isError: false,
    },
    toolImage.ctx,
  );
  assert.equal(toolImage.active.includes("analyze_image"), true);

  const textOnlyResult = await setup(async () => "No image");
  await textOnlyResult.hooks.get("tool_result")!(
    {
      type: "tool_result",
      toolName: "read",
      input: { path: "notes.txt" },
      content: [{ type: "text", text: "just text" }],
      isError: false,
    },
    textOnlyResult.ctx,
  );
  assert.equal(textOnlyResult.active.includes("analyze_image"), false);
});

await test("text models receive bounded image descriptions while originals remain untouched", async () => {
  let calls = 0;
  const h = await setup(async () => {
    calls++;
    return "A red square.";
  });
  const before = JSON.stringify(h.messages);
  const result = await h.hooks.get("context")!({ messages: h.messages }, h.ctx);
  assert.match(JSON.stringify(result), /A red square/);
  assert.doesNotMatch(JSON.stringify(result), /aGVsbG8=/);
  assert.match(JSON.stringify(result), /user-image/);
  assert.equal(JSON.stringify(h.messages), before);
  await h.hooks.get("context")!({ messages: h.messages }, h.ctx);
  assert.equal(calls, 1, "success is cached per image");
});
await test("native vision models bypass the helper entirely", async () => {
  const h = await setup(async () => {
    throw new Error("must not run");
  });
  assert.equal(
    await h.hooks.get("context")!(
      { messages: h.messages },
      { ...h.ctx, model: { input: ["text", "image"] } },
    ),
    undefined,
  );
});

await test("frame-bound Computer Use analysis is reused once and mismatched pixels are reanalysed", async () => {
  let calls = 0;
  const h = await setup(async () => {
    calls++;
    return "fresh analysis";
  });
  const message = {
    role: "toolResult",
    toolName: "computer_use",
    toolCallId: "gui",
    content: [image, { type: "text", text: "already analysed" }],
    isError: false,
    timestamp: 0,
    details: {
      visionHelper: { imageHash: visionImageDigest(image), description: "already analysed" },
    },
  };
  const original = JSON.stringify(message);
  const projected = await h.hooks.get("context")!({ messages: [message] }, h.ctx);
  assert.equal(calls, 0);
  const content = (projected?.messages?.[0] as { content: unknown[] }).content;
  assert.equal(content.length, 1);
  assert.equal(JSON.stringify(message), original);
  await h.hooks.get("context")!(
    { messages: [{ ...message, content: [{ ...image, data: "other-pixels" }] }] },
    h.ctx,
  );
  assert.equal(calls, 1);
});
await test("helper errors are explicit and retryable; cancellation is not hidden", async () => {
  let fail = true;
  const h = await setup(async () => {
    if (fail) throw new Error("backend unavailable");
    return "Recovered";
  });
  assert.match(
    JSON.stringify(await h.hooks.get("context")!({ messages: h.messages }, h.ctx)),
    /unavailable/,
  );
  fail = false;
  assert.match(
    JSON.stringify(await h.hooks.get("context")!({ messages: h.messages }, h.ctx)),
    /Recovered/,
  );
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    h.hooks.get("context")!({ messages: h.messages }, { ...h.ctx, signal: abort.signal }),
  );
});
await test("a saved image can be reanalysed with a specific question", async () => {
  let targeted: boolean | undefined;
  const h = await setup(async (_image, question, _signal, options) => {
    targeted = options?.targeted;
    return `Answer: ${question}`;
  });
  const tool = h.tools.find((t) => t.name === "analyze_image");
  assert.ok(tool);
  const guidelines = ((tool as { promptGuidelines?: string[] }).promptGuidelines ?? []).join(" ");
  assert.match(guidelines, /combines the missing details/i);
  assert.match(guidelines, /do not call analyze_image again for the same detail/i);
  const result = await tool.execute(
    "call",
    { id: "user-image", question: "Read the error" },
    undefined,
    undefined,
    h.ctx as never,
  );
  assert.equal(targeted, true);
  assert.match(JSON.stringify(result), /Read the error/);
  await assert.rejects(
    tool.execute("call", { id: "wrong", question: "Read" }, undefined, undefined, h.ctx as never),
  );
});

await test("only the latest two new images are analysed and descriptions are bounded", async () => {
  let calls = 0;
  const h = await setup(async () => {
    calls++;
    return "x".repeat(8000);
  });
  const messages = Array.from({ length: 5 }, (_, i) => ({
    role: "user",
    content: [{ ...image, data: `image-${i}` }],
    timestamp: i,
  }));
  const result = await h.hooks.get("context")!({ messages }, h.ctx);
  assert.equal(calls, 2);
  assert.match(JSON.stringify(result), /Older image omitted/);
  assert.ok(JSON.stringify(result).length < 10_000);
});
