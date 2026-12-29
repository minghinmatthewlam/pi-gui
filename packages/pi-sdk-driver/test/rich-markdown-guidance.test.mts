import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

await test("rich markdown guidance is appended once for loopback and non-loopback models", async () => {
  const { richMarkdownGuidanceExtension } = await import("../dist/rich-markdown-guidance.js");
  let before:
    | ((event: { systemPromptOptions: { appendSystemPrompt: string } }, ctx: unknown) => unknown)
    | undefined;
  await richMarkdownGuidanceExtension({
    on(name: string, handler: unknown) {
      if (name === "before_agent_start") before = handler as typeof before;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(before);
  for (const baseUrl of ["http://127.0.0.1:1235/v1", "https://api.example.com/v1"]) {
    const event = { systemPromptOptions: { appendSystemPrompt: "" } };
    const ctx = { model: { baseUrl } };
    before(event, ctx);
    before(event, ctx);
    assert.equal(
      event.systemPromptOptions.appendSystemPrompt.match(/Chat rich output/g)?.length,
      1,
    );
    assert.match(event.systemPromptOptions.appendSystemPrompt, /mermaid/);
    assert.match(event.systemPromptOptions.appendSystemPrompt, /video/);
    assert.match(event.systemPromptOptions.appendSystemPrompt, /html preview/);
    assert.match(event.systemPromptOptions.appendSystemPrompt, /\.csv/);
  }
});
