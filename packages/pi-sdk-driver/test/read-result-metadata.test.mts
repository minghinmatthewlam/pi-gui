import assert from "node:assert/strict";
import test from "node:test";
import { readResultMetadataExtension } from "../dist/read-result-metadata.js";

type ToolResultEvent = {
  toolName: string;
  isError: boolean;
  content: { type: string; text?: string }[];
  input: Record<string, unknown>;
  details?: unknown;
};

type Handler = (event: ToolResultEvent) => unknown;

async function installHandler(): Promise<Handler> {
  let handler: Handler | undefined;
  const pi = {
    on: (event: string, candidate: unknown) => {
      if (event === "tool_result") handler = candidate as Handler;
      return () => {};
    },
  };
  await readResultMetadataExtension(
    pi as unknown as Parameters<typeof readResultMetadataExtension>[0],
  );
  assert.ok(handler, "extension must register a tool_result handler");
  return handler;
}

const bigText = Array.from(
  { length: 400 },
  (_, index) => `line ${index + 1} ${"x".repeat(30)}`,
).join("\n");

await test("annotates large whole-file reads with size and a range reminder", async () => {
  const handler = await installHandler();
  const result = handler({
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: bigText }],
    input: { path: "large.txt" },
    details: { truncation: { truncated: false } },
  }) as { content: { text?: string }[]; details: Record<string, unknown> };
  assert.equal(result.content.length, 2);
  assert.match(result.content[1]?.text ?? "", /^\[Read size: 400 lines, \d+ chars\./);
  assert.match(result.content[1]?.text ?? "", /offset\/limit/);
  assert.deepEqual(result.details.piGuiReadHint, {
    lines: 400,
    chars: bigText.length,
  });
  assert.deepEqual(result.details.truncation, { truncated: false });
});

await test("leaves small reads, bounded range reads, truncated and error results untouched", async () => {
  const handler = await installHandler();
  const event = (overrides: Partial<ToolResultEvent>): ToolResultEvent => ({
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: bigText }],
    input: { path: "large.txt" },
    ...overrides,
  });
  assert.equal(handler(event({ content: [{ type: "text", text: "small file" }] })), undefined);
  assert.equal(handler(event({ input: { path: "large.txt", offset: 100, limit: 50 } })), undefined);
  assert.equal(
    handler(
      event({
        content: [
          {
            type: "text",
            text: `${bigText}\n\n[Showing lines 1-2000 of 4000. Use offset=2001 to continue.]`,
          },
        ],
      }),
    ),
    undefined,
  );
  assert.equal(handler(event({ isError: true })), undefined);
  assert.equal(handler(event({ toolName: "bash" })), undefined);
});

await test("does not annotate an already annotated result twice", async () => {
  const handler = await installHandler();
  const result = handler({
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: bigText }],
    input: { path: "large.txt" },
    details: { piGuiReadHint: { lines: 400, chars: bigText.length } },
  });
  assert.equal(result, undefined);
});
