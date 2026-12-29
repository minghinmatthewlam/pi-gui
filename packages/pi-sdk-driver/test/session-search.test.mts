import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionSearchIndex, sessionSearchTool } from "../dist/session-search.js";

function writeSession(directory: string, id: string, messages: Array<[string, string]>): string {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${id}.jsonl`);
  const lines = [
    JSON.stringify({ type: "session", version: 1, id, timestamp: "2026-12-01T10:00:00.000Z" }),
  ];
  messages.forEach(([role, text], index) => {
    lines.push(
      JSON.stringify({
        type: "message",
        id: `${id}-${index}`,
        timestamp: `2026-12-01T10:0${index}:00.000Z`,
        message: { role, content: [{ type: "text", text }] },
      }),
    );
  });
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

function makeAgentDir(): { root: string; sessions: string } {
  const root = mkdtempSync(join(tmpdir(), "pigui-session-search-"));
  return { root, sessions: join(root, "sessions", "project") };
}

await test("search returns real stored messages for a keyword", () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    writeSession(sessions, "alpha", [
      ["user", "We discussed the prompt cache and breakpoints for the provider."],
      [
        "assistant",
        "Yes, four breakpoints: the prefix, the end of the system prompt and two messages.",
      ],
    ]);
    writeSession(sessions, "beta", [["user", "We built the Windows installer."]]);

    const hits = index.search("breakpoints");
    assert.ok(hits.length >= 1);
    assert.ok(hits.every((hit) => hit.sessionId === "alpha"));
    assert.ok(
      hits.some((hit) => hit.messageIndex === 1),
      "the assistant message is among the hits",
    );
    assert.match(hits[0]?.snippet ?? "", /breakpoint/i);

    const installer = index.search("installer");
    assert.equal(installer.length, 1);
    assert.equal(installer[0]?.sessionId, "beta");
    assert.deepEqual(index.search("nonexistent-token"), []);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

await test("window and recent read stored text around a hit", () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    writeSession(sessions, "gamma", [
      ["user", "First question about the build."],
      ["assistant", "Answer about the build and tests."],
      ["user", "Second question about the cache."],
      ["assistant", "Answer about the cache and breakpoints."],
    ]);
    const hit = index.search("cache")[0];
    assert.ok(hit);

    const entries = index.window(hit.sessionId, hit.messageIndex, 1);
    assert.ok(entries.length >= 2);
    assert.ok(
      entries.some((entry) => entry.role === "assistant" && /breakpoints/.test(entry.text)),
    );

    const recent = index.recent("gamma", 2);
    assert.equal(recent.length, 2);
    assert.match(recent.at(-1)?.text ?? "", /breakpoints/);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

await test("reindex picks up appended messages and drops deleted sessions", () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    const path = writeSession(sessions, "delta", [["user", "First message without the keyword."]]);
    writeSession(sessions, "epsilon", [["user", "installer from a deleted session"]]);
    assert.equal(index.search("bm25").length, 0);

    writeSession(sessions, "delta", [
      ["user", "First message without the keyword."],
      ["assistant", "Now there is BM25 ranking here."],
    ]);
    index.sync(true);
    const hits = index.search("bm25");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.sessionId, "delta");

    rmSync(path, { force: true });
    rmSync(join(sessions, "epsilon.jsonl"), { force: true });
    index.sync(true);
    assert.deepEqual(index.search("installer"), []);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

await test("reindex reconciles a renamed JSONL file by session id and keeps hits", () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    const oldPath = writeSession(sessions, "renamed-session", [
      ["user", "Keep the relocated needle visible after rename."],
    ]);
    assert.equal(index.search("relocated")[0]?.sessionId, "renamed-session");

    const newPath = join(sessions, "renamed-session-moved.jsonl");
    renameSync(oldPath, newPath);
    index.sync(true);
    assert.equal(index.search("relocated")[0]?.sessionId, "renamed-session");

    index.sync(true);
    assert.equal(index.search("relocated")[0]?.sessionId, "renamed-session");
    assert.equal(index.recent("renamed-session", 1)[0]?.text.includes("relocated"), true);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

await test("messages are searchable beyond the first 2000 characters with bounded display text", () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    const longPrefix = Array.from({ length: 500 }, (_, i) => `prefix${i}`).join(" ");
    assert.ok(longPrefix.length > 2_000);
    writeSession(sessions, "long-message", [
      ["user", `${longPrefix} deepmarker beyond the old cap`],
    ]);
    const hit = index.search("deepmarker")[0];
    assert.ok(hit, "a match after 2000 chars must be indexed");
    assert.match(hit.snippet, /deepmarker/);
    assert.ok(hit.snippet.length <= 280, "search display snippets stay bounded");
    assert.ok((index.window("long-message", 0)[0]?.text.length ?? 0) <= 280);
    assert.ok((index.recent("long-message", 1)[0]?.text.length ?? 0) <= 280);

    appendFileSync(
      join(sessions, "long-message.jsonl"),
      `${JSON.stringify({
        type: "message",
        id: "long-message-appended",
        timestamp: "2026-12-01T11:00:00.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "appendedmarker" }] },
      })}\n`,
    );
    index.sync(true);
    assert.ok(index.search("appendedmarker")[0]);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

await test("async reindex yields to the event loop between session files", async () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    for (let i = 0; i < 12; i++) {
      writeSession(sessions, `bulk-${i}`, [
        ["user", `Question ${i} about the async reindex marker.`],
        ["assistant", `Answer ${i} with the marker token.`],
      ]);
    }
    let ticks = 0;
    let done = false;
    const tick = () => {
      ticks += 1;
      if (!done) setImmediate(tick);
    };
    setImmediate(tick);
    await index.syncAsync(true);
    done = true;
    assert.ok(ticks > 0, "the async reindex must yield between slices");
    assert.ok(index.search("marker").length > 0);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

await test("the deferred tool returns text and marks missing input", async () => {
  const { root, sessions } = makeAgentDir();
  const index = new SessionSearchIndex(root);
  try {
    writeSession(sessions, "zeta", [["user", "We decided not to add MEMORY.md."]]);
    const tool = sessionSearchTool(root, index);
    assert.equal(tool.exposure, "deferred");
    assert.equal(tool.defaultActive, false);

    const found = await tool.execute(
      "call-1",
      { query: "MEMORY" },
      undefined,
      undefined,
      undefined as never,
    );
    assert.match(String(found.content[0]?.text ?? ""), /MEMORY/);

    const missing = await tool.execute("call-2", {}, undefined, undefined, undefined as never);
    assert.equal(missing.isError, true);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});
