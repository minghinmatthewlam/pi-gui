import assert from "node:assert/strict";
import test from "node:test";
import { readFile, rm } from "node:fs/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { shellOutputCapExtension } from "../dist/local-shell-output-cap.js";
import { transcriptOutputTool } from "../dist/transcript-output.js";

async function runToolResult(
  event: unknown,
  model: { baseUrl: string } = { baseUrl: "http://127.0.0.1:1234/v1" },
): Promise<{ content: Array<{ type: string; text: string }>; details?: unknown } | undefined> {
  let handler: ((event: unknown, ctx: unknown) => unknown) | undefined;
  await shellOutputCapExtension({
    on(name: string, fn: unknown) {
      if (name === "tool_result") handler = fn as typeof handler;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(handler, "tool_result handler registered");
  return (await handler(event, { model })) as
    { content: Array<{ type: string; text: string }>; details?: unknown } | undefined;
}

await test("full shell output remains recoverable by ID and searchable after the transcript itself was capped", async () => {
  const full = "ordinary filler ".repeat(375) + "PEARL-7138" + " ordinary filler".repeat(375);
  const capped = await runToolResult({
    toolName: "bash",
    isError: false,
    details: { exitCode: 0 },
    content: [{ type: "text", text: full }],
  });
  assert.ok(capped);
  const branch = [
    {
      id: "record",
      type: "message",
      message: {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "capped",
        content: capped.content,
        details: capped.details,
      },
    },
  ];
  const ctx = { sessionManager: { getBranch: () => branch } } as never;
  const read = await transcriptOutputTool.execute(
    "read",
    { id: "capped", offset: 6000, limit: 10 },
    undefined,
    undefined,
    ctx,
  );
  assert.match(JSON.stringify(read.content), /PEARL-7138/);
  const search = await transcriptOutputTool.execute(
    "search",
    { id: "capped", query: "PEARL-7138" },
    undefined,
    undefined,
    ctx,
  );
  assert.match(JSON.stringify(search.content), /PEARL-7138/);
});

const longText = (lines: number) =>
  Array.from({ length: lines }, (_, i) => `D:\\proj\\entry-${i}.txt`).join("\r\n");

await test("caps a large shell result for loopback and cloud models and keeps the full output recoverable", async () => {
  const full = longText(1500);
  for (const baseUrl of ["http://127.0.0.1:1234/v1", "https://provider.example/v1"]) {
    const result = await runToolResult(
      {
        toolName: "bash",
        isError: false,
        content: [{ type: "text", text: full }],
      },
      { baseUrl },
    );
    assert.ok(result);
    const text = result.content.map((part) => part.text).join("\n");
    assert.ok(text.length <= 3_100, `${baseUrl} capped length ${text.length}`);
    assert.match(text, /Shell output capped at 3000 chars: middle \d+ chars omitted/);
    const match = /Full output saved to (.+)\.\]/.exec(text);
    assert.ok(match, "marker names the temp file");
    const saved = await readFile(match![1], "utf8");
    assert.equal(saved, full);
    assert.ok(text.includes("entry-0.txt"), "head keeps the first entries");
    assert.ok(text.includes("entry-1499.txt"), "tail keeps the last entries");
    await rm(match![1], { force: true });
  }
});

await test("keeps short, error and non-shell results untouched", async () => {
  const short = await runToolResult({
    toolName: "bash",
    isError: false,
    content: [{ type: "text", text: "ok" }],
  });
  assert.equal(short, undefined);
  const failed = await runToolResult({
    toolName: "powershell",
    isError: true,
    content: [{ type: "text", text: "x".repeat(20_000) }],
  });
  assert.equal(failed, undefined);
  const foreign = await runToolResult({
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: "y".repeat(20_000) }],
  });
  assert.equal(foreign, undefined);
});
