import assert from "node:assert/strict";
import test from "node:test";
import { toSessionTreeNodeSnapshots } from "../dist/session-tree.js";

function entry(id: string, parentId: string | null, extra: Record<string, unknown>) {
  return { id, parentId, timestamp: 1, ...extra };
}

await test("tree snapshots walk roots iteratively and keep roles, titles and call previews", () => {
  const root = {
    entry: entry("u1", null, { type: "message", message: { role: "user", content: "Hello" } }),
    children: [
      {
        entry: entry("a1", "u1", {
          type: "message",
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "c1",
                name: "read",
                arguments: { path: "src/x.ts", offset: 10, limit: 5 },
              },
            ],
          },
        }),
        children: [
          {
            entry: entry("t1", "a1", {
              type: "message",
              message: {
                role: "toolResult",
                toolName: "read",
                toolCallId: "c1",
                content: [{ type: "text", text: "file body" }],
              },
            }),
            children: [],
          },
        ],
      },
    ],
  };
  const snapshots = toSessionTreeNodeSnapshots([root] as never);
  assert.deepEqual(
    snapshots.map((node) => node.id),
    ["u1", "a1", "t1"],
  );
  assert.deepEqual(
    snapshots.map((node) => node.role),
    ["user", "assistant", "toolResult"],
  );
  assert.deepEqual(
    snapshots.map((node) => node.title),
    ["User", "Assistant", "Tool result"],
  );
  assert.equal(snapshots[0]?.preview, "Hello");
  assert.equal(snapshots[1]?.preview, undefined);
  assert.equal(snapshots[2]?.preview, "[read: src/x.ts:10-14]");
});

await test("custom entries and labels keep their type and preview", () => {
  const root = {
    entry: entry("c1", null, {
      type: "custom_message",
      customType: "note",
      content: "remember this",
    }),
    children: [
      {
        entry: entry("l1", "c1", { type: "label", label: "checkpoint" }),
        label: "checkpoint",
        children: [],
      },
      {
        entry: entry("s1", "c1", { type: "session_info", name: "" }),
        children: [],
      },
    ],
  };
  const snapshots = toSessionTreeNodeSnapshots([root] as never);
  assert.equal(snapshots[0]?.customType, "note");
  assert.equal(snapshots[0]?.preview, "remember this");
  assert.equal(snapshots[1]?.title, "Label");
  assert.equal(snapshots[1]?.label, "checkpoint");
  assert.equal(snapshots[2]?.title, "Title");
  assert.equal(snapshots[2]?.preview, "(empty)");
});
