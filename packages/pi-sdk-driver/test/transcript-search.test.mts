import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { transcriptOutputTool, savedToolOutput } from "../dist/transcript-output.js";
import { shellOutputReference } from "../dist/saved-shell-output.js";

const user = (id: string, text: string) => ({
  id,
  type: "message",
  message: { role: "user", content: text },
});
const assistant = (id: string, text: string) => ({
  id,
  type: "message",
  message: {
    role: "assistant",
    content: [
      { type: "text", text },
      { type: "thinking", thinking: "private reasoning" },
    ],
  },
});
async function search(branch: unknown[], params: Record<string, unknown>) {
  const result = await transcriptOutputTool.execute("test", params, undefined, undefined, {
    sessionManager: { getBranch: () => branch },
  } as never);
  return result.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

await test("history search recovers middle instructions and assistant decisions after five compactions", async () => {
  const branch: unknown[] = [
    user("first", "Initial task"),
    user("old", "Use CP1251 for exporter."),
    assistant("decision", "Decision: use CP1251 for compatibility."),
  ];
  for (let i = 0; i < 5; i++)
    branch.push(user(`follow-${i}`, `Continue ${i}`), {
      type: "compaction",
      summary: "Summary lost CP1251",
    });
  branch.push(user("replacement", "Cancel CP1251; use UTF-8 instead."));
  const text = await search(branch, { query: "cp1251" });
  assert.match(text, /old.*user/);
  assert.match(text, /decision.*assistant/);
  assert.match(text, /replacement.*user/);
  assert.ok(text.indexOf("old") < text.indexOf("replacement"));
  assert.doesNotMatch(text, /Summary lost|private reasoning/);
  assert.match(savedToolOutput(branch as never, "decision", 0), /Decision: use CP1251/);
  assert.doesNotMatch(savedToolOutput(branch as never, "decision", 0), /private reasoning/);
  assert.doesNotMatch(
    await search([user("sibling", "Different task")], { query: "CP1251" }),
    /old|replacement/,
  );
});

await test("history search is literal, bounded and paginated with recoverable character offsets", async () => {
  const branch = Array.from({ length: 14 }, (_, i) =>
    user(`record-${i}`, "x".repeat(900) + "[a+b]" + "y".repeat(900)),
  );
  const first = await search(branch, { query: "[a+b]", offset: 0, limit: 3 });
  assert.match(first, /record-0/);
  assert.match(first, /record-2/);
  assert.doesNotMatch(first, /record-3/);
  assert.match(first, /next.*3/i);
  assert.ok(first.length < 1100);
  const second = await search(branch, { query: "[a+b]", offset: 3, limit: 3 });
  assert.match(second, /record-3/);
  assert.doesNotMatch(second, /record-0/);
  assert.match(await search(branch, { query: "[a+b]", offset: 99 }), /no.*match/i);
});

await test("history tool validates search inputs and retains existing ID reads", async () => {
  for (const params of [
    { query: " " },
    { query: "x".repeat(301) },
    { query: "x", offset: -1 },
    { query: "x", limit: 11 },
  ])
    await assert.rejects(() => search([], params));
  assert.match(
    await search([user("read-me", "Original instruction")], {
      id: "read-me",
      offset: 9,
      limit: 11,
    }),
    /instruction/,
  );
});

await test("history search uses the actual Pi branch and does not index its own previous results", async () => {
  const session = SessionManager.inMemory();
  const base = session.appendMessage({ role: "user", content: "Shared task", timestamp: 1 });
  session.appendMessage({ role: "user", content: "Sibling-only secret", timestamp: 2 });
  session.branch(base);
  session.appendMessage({ role: "user", content: "Current branch instruction", timestamp: 3 });
  assert.match(await search(session.getBranch(), { query: "Sibling-only" }), /No matching/);
  assert.match(
    await search(session.getBranch(), { query: "Current branch" }),
    /Current branch instruction/,
  );
  session.appendMessage({
    role: "toolResult",
    toolName: "transcript_output",
    toolCallId: "previous-search",
    content: [{ type: "text", text: "Search echo of nonexistent fact" }],
    isError: false,
    timestamp: 4,
  });
  assert.match(await search(session.getBranch(), { query: "nonexistent fact" }), /No matching/);
});

await test("search offsets use exactly the same text view as paged ID reads", async () => {
  const branch = [user("spaced", " ".repeat(20) + "prefix" + "x".repeat(90) + "Needle and tail")];
  const result = await search(branch, { query: "Needle" });
  const data = JSON.parse(result.slice(result.indexOf('{"hits":'))) as {
    hits: { id: string; offset: number; excerpt: string }[];
  };
  const hit = data.hits[0]!;
  const read = savedToolOutput(branch as never, hit.id, hit.offset, 200);
  assert.equal(read.slice(read.indexOf("\n") + 1), hit.excerpt);
});

await test("saved output search returns bounded snippets and indexes full saved shell output", async () => {
  const full = "начало ".repeat(900) + "PEARL-7138" + " хвост".repeat(900);
  const path = join(tmpdir(), `pi-gui-shell-${Date.now()}-${randomBytes(4).toString("hex")}.log`);
  await writeFile(path, full, "utf8");
  try {
    const branch = [
      {
        id: "record",
        type: "message",
        message: {
          role: "toolResult",
          toolName: "bash",
          toolCallId: "capped-search",
          isError: false,
          content: [
            {
              type: "text",
              text: "head\n[Shell output capped at 12000 chars: middle 50000 chars omitted.]\ntail",
            },
          ],
          details: { piGuiSavedOutput: shellOutputReference(path, full) },
        },
      },
    ];
    const result = await search(branch, { id: "capped-search", query: "PEARL-7138" });
    const data = JSON.parse(result.slice(result.indexOf('{"hits":'))) as {
      hits: { id: string; snippet: string }[];
    };
    assert.equal(data.hits.length, 1);
    assert.equal(data.hits[0]!.id, "capped-search");
    assert.match(data.hits[0]!.snippet, /PEARL-7138/);
    assert.ok(
      Buffer.byteLength(data.hits[0]!.snippet, "utf8") <= 800,
      `snippet is ${Buffer.byteLength(data.hits[0]!.snippet, "utf8")} bytes`,
    );
    assert.doesNotMatch(result, /\uFFFD/);
  } finally {
    await rm(path, { force: true });
  }
});
