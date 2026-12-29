import assert from "node:assert/strict";
import test from "node:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { buildSessionHandoff, sessionHandoffExtension } from "../dist/session-handoff.js";

const branch = [
  {
    type: "message",
    message: {
      role: "user",
      content: [{ type: "text", text: "Fix login redirect and add tests" }],
    },
  },
  {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "edit-1",
          name: "edit",
          arguments: { path: "src/login.ts", edits: [] },
        },
        {
          type: "toolCall",
          id: "test-1",
          name: "bash",
          arguments: { command: "npm test -- login" },
        },
      ],
    },
  },
  {
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "edit-1",
      toolName: "edit",
      isError: false,
      content: [{ type: "text", text: "Applied" }],
      details: { piGuiWorkspace: { changeState: "changed" } },
    },
  },
  {
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "test-1",
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: "Tests: 5 passed, 5 total" }],
      details: {
        piGuiShell: { exitCode: 0 },
        piGuiVerification: {
          exitCode: 0,
          passed: 5,
          failed: 0,
          ignored: 1,
          suites: 2,
          runner: "jest/vitest",
        },
      },
    },
  },
  {
    type: "custom",
    customType: "pi-gui.readiness.v1",
    data: {
      next: "Run typecheck",
      criteria: [
        { id: "c1", check: "Login redirect passes", status: "pending" },
        { id: "c2", check: "Files checked", status: "verified" },
      ],
    },
  },
];

await test("handoff contains verified facts, files, checks and open task criteria", () => {
  const text = buildSessionHandoff(branch);
  assert.match(text, /Fix login redirect and add tests/);
  assert.match(text, /Files touched: src\/login\.ts/);
  assert.match(
    text,
    /OK npm test -- login \(exit=0; passed=5; failed=0; ignored=1; suites=2; runner=jest\/vitest\)/,
  );
  assert.match(text, /Task state: next=Run typecheck; open=c1: Login redirect passes \[pending\]/);
  assert.doesNotMatch(text, /Files checked/);
});

await test("handoff is bounded and handles an empty branch", () => {
  const text = buildSessionHandoff(branch, 220);
  assert.ok(text.length <= 220);
  assert.match(text, /\[truncated\]/);
  const empty = buildSessionHandoff([]);
  assert.match(empty, /Goal: \(no user request recorded\)/);
  assert.match(empty, /Checks: \(none recorded\)/);
});

await test("session_handoff tool reads the current branch and validates max_chars", async () => {
  let tool: ToolDefinition | undefined;
  await sessionHandoffExtension({
    registerTool(candidate: ToolDefinition) {
      tool = candidate;
    },
    on() {},
  } as never);
  assert.ok(tool);
  const result = await tool!.execute("handoff-1", { max_chars: 500 }, undefined, undefined, {
    sessionManager: { getBranch: () => branch },
  } as never);
  assert.match(JSON.stringify(result.content), /Handoff summary/);
  await assert.rejects(
    () =>
      tool!.execute("handoff-2", { max_chars: 10 }, undefined, undefined, {
        sessionManager: { getBranch: () => branch },
      } as never),
    /200 to 4000/,
  );
});
