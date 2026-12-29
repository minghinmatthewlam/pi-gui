import assert from "node:assert/strict";
import test from "node:test";
import { transcriptOutputTool } from "../dist/transcript-output.js";

const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
const original = "old file contents\n".repeat(500);
const branch = [
  {
    id: "assistant",
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "write-call",
          name: "write",
          arguments: { path: "changed-later.txt", content: original },
        },
        {
          type: "toolCall",
          id: "edit-call",
          name: "edit",
          arguments: { path: "a.txt", edits: [{ oldText: "old", newText: original }] },
        },
      ],
    },
  },
  {
    id: "output",
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "image-call",
      toolName: "capture",
      content: [{ type: "text", text: "capture" }, image, { ...image, data: "second-image" }],
    },
  },
  { id: "user-image", type: "message", message: { role: "user", content: [image] } },
];
async function recover(
  params: Record<string, unknown>,
  entries: unknown[] = branch,
  vision = true,
) {
  return transcriptOutputTool.execute("test", params, undefined, undefined, {
    model: { input: vision ? ["text", "image"] : ["text"] },
    sessionManager: { getBranch: () => entries },
  } as never);
}
const text = (result: Awaited<ReturnType<typeof recover>>) =>
  result.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

await test("argument recovery reads original string fields and nested edit values in bounded pages", async () => {
  const saved = structuredClone(branch);
  const result = await recover({
    id: "write-call",
    source: "arguments",
    field: "/content",
    offset: 100,
    limit: 600,
  });
  assert.equal(text(result).split("\n").slice(1).join("\n"), original.slice(100, 700));
  assert.equal(
    text(
      await recover({
        id: "edit-call",
        source: "arguments",
        field: "/edits/0/newText",
        offset: 0,
        limit: 100,
      }),
    )
      .split("\n")
      .slice(1)
      .join("\n"),
    original.slice(0, 100),
  );
  assert.match(
    text(await recover({ id: "write-call", source: "arguments", offset: 0 })),
    /changed-later.txt/,
  );
  // Omitted offset defaults to 0 for arguments and field reads.
  assert.match(
    text(await recover({ id: "write-call", source: "arguments" })),
    /Saved arguments \(0–/,
  );
  assert.equal(
    text(await recover({ id: "write-call", source: "arguments", field: "/content" }))
      .split("\n")
      .slice(1)
      .join("\n"),
    original.slice(0, 256),
  );
  assert.deepEqual(branch, saved);
});

await test("image recovery returns exactly one original image by branch-local call or user entry ID", async () => {
  const result = await recover({ id: "image-call", source: "image", imageIndex: 0 });
  assert.deepEqual(
    result.content.filter((part) => part.type === "image"),
    [image],
  );
  assert.deepEqual(
    (await recover({ id: "user-image", source: "image", imageIndex: 0 })).content.filter(
      (part) => part.type === "image",
    ),
    [image],
  );
  assert.equal(
    (await recover({ id: "image-call", source: "image", imageIndex: 1 })).content.filter(
      (part) => part.type === "image",
    )[0]?.data,
    "second-image",
  );
});

await test("original argument and image recovery survives repeated compaction checkpoints", async () => {
  const compacted = [
    ...branch,
    ...Array.from({ length: 5 }, (_, i) => ({
      type: "compaction",
      id: `compact-${i}`,
      summary: "Summary without asset details",
    })),
  ];
  const argumentsResult = await recover(
    { id: "write-call", source: "arguments", field: "/content", offset: 0, limit: 100 },
    compacted,
  );
  assert.equal(text(argumentsResult).split("\n").slice(1).join("\n"), original.slice(0, 100));
  assert.deepEqual(
    (await recover({ id: "image-call", source: "image", imageIndex: 0 }, compacted)).content.filter(
      (part) => part.type === "image",
    ),
    [image],
  );
});

await test("asset recovery rejects wrong branches, invalid selectors and text-only models", async () => {
  for (const params of [
    { id: "image-call", source: "image", imageIndex: -1 },
    { id: "image-call", source: "image", imageIndex: 0.5 },
    { id: "image-call", source: "image", imageIndex: 9 },
    { id: "write-call", source: "arguments", field: "/missing", offset: 0 },
    { id: "write-call", source: "arguments", field: "/constructor", offset: 0 },
    { id: "write-call", source: "arguments", field: "content", offset: 0 },
    { id: "write-call", source: "unknown", offset: 0 },
    { query: "x", source: "image" },
  ])
    await assert.rejects(() => recover(params));
  await assert.rejects(
    () => recover({ id: "image-call", source: "image", imageIndex: 0 }, [], true),
    /branch|saved/i,
  );
  await assert.rejects(
    () => recover({ id: "image-call", source: "image", imageIndex: 0 }, branch, false),
    /image|vision/i,
  );
});

await test("an unknown argument ID lists recent successful write and edit calls, newest first", async () => {
  const saved = [
    ...branch,
    {
      id: "failed",
      type: "message",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "failed-write",
            name: "write",
            arguments: { path: "broken.ts", content: "x" },
          },
        ],
      },
    },
    ...["write-call", "edit-call", "failed-write"].map((toolCallId) => ({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId,
        toolName: "write",
        ...(toolCallId === "failed-write" ? { isError: true } : {}),
        content: [],
      },
    })),
  ];
  await assert.rejects(
    () => recover({ id: "call_invented", source: "arguments", offset: 0 }, saved),
    (error: Error) => {
      assert.match(error.message, /No saved tool call with that ID on this branch\./);
      assert.match(error.message, /"id":"write-call".*changed-later\.txt/);
      assert.match(error.message, /"id":"edit-call".*a\.txt/);
      assert.ok(
        error.message.indexOf('"id":"edit-call"') < error.message.indexOf('"id":"write-call"'),
        "the later edit is listed before the earlier write",
      );
      assert.doesNotMatch(error.message, /failed-write|broken\.ts/);
      return true;
    },
  );
  assert.match(
    text(await recover({ id: "write-call", source: "arguments", field: "/content", offset: 0 })),
    /old file contents/,
  );
  await assert.rejects(
    () => recover({ id: "call_invented", source: "arguments", offset: 0 }, []),
    (error: Error) => error.message === "No saved tool call with that ID on this branch.",
  );
});
