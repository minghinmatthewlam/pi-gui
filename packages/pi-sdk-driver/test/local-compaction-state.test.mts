import assert from "node:assert/strict";
import test from "node:test";
import { protectCompactionSummary } from "../dist/local-compaction-state.js";

await test("compaction guidance points to the bounded session_handoff resume block", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "Continue the exporter fix." } },
    { type: "compaction", summary: "Working" },
  ];
  const result = protectCompactionSummary("Working", branch, 32768);
  assert.match(result, /session_handoff/);
  assert.match(result, /bounded resume block/i);
  assert.equal(protectCompactionSummary(result, branch, 32768), result);
});

await test("compaction retains the call ID of recent check evidence", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "Run the tests." } },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "call_abc123",
        isError: false,
        content: [{ type: "text", text: "tests passed" }],
        details: { piGuiShell: { exitCode: 0 } },
      },
    },
    { type: "compaction", summary: "Working" },
  ];
  const summary = protectCompactionSummary("Working", branch, 32768);
  assert.match(summary, /call_abc123/);
});

await test("compaction distinguishes native exit status from diagnostic words", () => {
  for (const [exitCode, isError, text] of [
    [0, false, "warning: error handling is deprecated"],
    [7, true, "native failure"],
    [undefined, true, "ParserError: invalid syntax"],
  ] as const) {
    const branch = [
      { type: "message", message: { role: "user", content: "Check the build." } },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolName: "powershell",
          isError,
          content: [{ type: "text", text }],
          details: exitCode === undefined ? undefined : { piGuiShell: { exitCode } },
        },
      },
      { type: "compaction", summary: "Working" },
    ];
    const summary = protectCompactionSummary("Working", branch, 32768);
    assert.match(summary, new RegExp(`native exit code: ${exitCode ?? "unknown"}`));
    assert.match(summary, new RegExp(`tool status: ${isError ? "error" : "success"}`));
  }
});

await test("a cancellation in the middle survives later follow-ups and repeated compaction", () => {
  const branch: Record<string, unknown>[] = [
    { type: "message", message: { role: "user", content: "Add animations and fix buttons." } },
    {
      id: "cancel-animations",
      type: "message",
      message: { role: "user", content: "ладно давай вообще уберем анимацию" },
    },
  ];
  for (let i = 0; i < 8; i++)
    branch.push({ type: "message", message: { role: "user", content: `Check button ${i}` } });
  branch.push({ type: "compaction", summary: "Animations still needed." });
  const summary = protectCompactionSummary("Animations still needed.", branch, 8192);
  assert.match(summary, /ладно давай вообще уберем анимацию/);
  assert.match(summary, /cancel-animations/);
  assert.ok(summary.length < 2300);
  assert.equal(protectCompactionSummary(summary, branch, 8192), summary);
});

await test("compaction retains shell error lessons and known failed paths", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "Implement statistics." } },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "bash",
        isError: true,
        content: [
          {
            type: "text",
            text: "Get-Content: A parameter cannot be found that matches parameter name 'Offset'.",
          },
        ],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "bash",
        isError: true,
        content: [
          {
            type: "text",
            text: "Cannot find path 'src/missing.ts' because it does not exist. PathNotFound",
          },
        ],
      },
    },
    { type: "compaction", summary: "Working" },
  ];
  const result = protectCompactionSummary("Working", branch, 32768);
  assert.match(result, /Tool failure lessons/);
  assert.match(result, /Get-Content has no -Offset/);
  assert.match(result, /known parent/);
});

await test("latest instructions survive stale blocked summaries without being divided among old topics", () => {
  const latest =
    "Implement the statistics page. " +
    "Keep cumulative statistics. ".repeat(12) +
    "Leave tariff empty.";
  const branch = [
    ...["Assess the agent", "Explain Vite", "Ask questions", latest].map((content, i) => ({
      id: `user-${i}`,
      type: "message",
      message: { role: "user", content },
    })),
    { type: "compaction", summary: "Blocked awaiting answers. Implementation must be confirmed." },
  ];
  const result = protectCompactionSummary(
    "Blocked awaiting answers. Implementation must be confirmed.",
    branch,
    100000,
  );
  assert.ok(result.includes(latest));
  assert.match(result, /Latest user instruction \(entry user-3\)/);
  assert.match(result, /outdated blockers or requests for confirmation/i);
  assert.equal(protectCompactionSummary(result, branch, 100000), result);
});

await test("compaction exposes repeated exploration without assuming that edits are authorized", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "Only analyze settings." } },
    ...Array.from({ length: 4 }, () => ({
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", name: "bash", arguments: { command: "Get-Content settings.ts" } },
        ],
      },
    })),
    { type: "compaction", summary: "Studying settings." },
  ];
  const result = protectCompactionSummary("Studying settings.", branch, 32768);
  assert.match(result, /Repeated tool requests/);
  assert.match(result, /Get-Content settings.ts/);
  assert.match(result, /4 times/);
  assert.match(result, /Only analyze settings/);
  assert.match(result, /does not authorize edits/i);
});

await test("new instructions and edits reset repetition evidence and future calls are excluded", () => {
  const call = (name = "read") => ({
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", name, arguments: { path: "settings.ts" } }],
    },
  });
  const repeated = [call(), call(), call()];
  for (const reset of [
    { type: "message", message: { role: "user", content: "Recheck the changed file." } },
    call("edit"),
  ]) {
    const branch = [...repeated, reset, { type: "compaction", summary: "Working" }, ...repeated];
    assert.doesNotMatch(
      protectCompactionSummary("Working", branch, 32768),
      /Repeated tool requests/,
    );
  }
});

await test("small windows bound latest instructions and retain their recovery source", () => {
  const branch = [
    {
      id: "current-request",
      type: "message",
      message: { role: "user", content: "Implement " + "x".repeat(5000) + " Keep tariff empty." },
    },
    { type: "compaction", summary: "Working" },
  ];
  const result = protectCompactionSummary("Working", branch, 8192);
  assert.match(result, /recover entry current-request with transcript_output/);
  assert.match(result, /Keep tariff empty/);
  assert.ok(result.length < 1700);
});

await test("different shell queries still expose prolonged exploration without edit requests", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "Implement statistics." } },
    ...Array.from({ length: 20 }, (_, i) => ({
      type: "message",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            name: "bash",
            arguments: { command: `Select-String settings.ts -Pattern field${i}` },
          },
        ],
      },
    })),
    { type: "compaction", summary: "Exploring" },
  ];
  assert.match(
    protectCompactionSummary("Exploring", branch, 32768),
    /20 read\/search\/shell requests since latest user instruction; no edit\/write requests/,
  );
});

await test("repairs missing task facts without a model call and preserves the source", () => {
  const branch = [
    {
      type: "message",
      message: { role: "user", content: "Fix the exporter. Keep the JSON schema." },
    },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", name: "edit", arguments: { path: "src/export.ts" } }],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "bash",
        isError: false,
        content: [{ type: "text", text: "All 8 tests passed" }],
      },
    },
    { type: "message", message: { role: "user", content: "Also preserve UTF-8." } },
    {
      type: "compaction",
      summary: "Working on exporter.",
      details: { modifiedFiles: ["src/export.ts"] },
    },
  ];
  const repaired = protectCompactionSummary("Working on exporter.", branch, 32768);
  assert.match(repaired, /Keep the JSON schema/);
  assert.match(repaired, /preserve UTF-8/);
  assert.match(repaired, /src\/export.ts/);
  assert.match(repaired, /All 8 tests passed/);
  assert.equal(branch.at(-1)?.summary, "Working on exporter.");
  assert.equal(protectCompactionSummary(repaired, branch, 32768), repaired);
});

await test("keeps original requirements over five compactions and excludes future turns", () => {
  const branch: Record<string, unknown>[] = [
    { type: "message", message: { role: "user", content: "Keep the public API stable." } },
  ];
  for (let i = 0; i < 5; i++) {
    branch.push({ type: "message", message: { role: "user", content: `Follow-up ${i}` } });
    branch.push({ type: "compaction", summary: `Summary ${i}` });
    const summary = protectCompactionSummary(`Summary ${i}`, branch, 8192);
    assert.match(summary, /Keep the public API stable/);
    assert.match(summary, new RegExp(`Follow-up ${i}`));
    assert.ok(summary.length < 1600);
  }
  branch.push({ type: "message", message: { role: "user", content: "future request" } });
  assert.doesNotMatch(protectCompactionSummary("Summary 4", branch, 8192), /future request/);
});

await test("compaction retains unresolved criteria and explicitly locates omitted user instructions", () => {
  const branch = [
    {
      id: "long-request",
      type: "message",
      message: {
        role: "user",
        content: "Start " + "x".repeat(1800) + " Preserve tail requirement.",
      },
    },
    {
      id: "check-state",
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: {
        criteria: [{ id: "utf8", check: "Preserve UTF-8", status: "pending" }],
        next: "Test exporter",
      },
    },
    { type: "compaction", summary: "Working" },
  ];
  const result = protectCompactionSummary("Working", branch, 8192);
  assert.match(result, /Preserve UTF-8/);
  assert.match(result, /long-request/);
  assert.match(result, /omitted|truncated/i);
  assert.match(result, /Preserve tail requirement/);
});

await test("a repeated search survives compaction as a dead end to stop", () => {
  const guid = "7108fe287d6073ca4a1bd68a4ff06c1b";
  const calls = [
    `Select-String -Pattern ${guid} -Path *.meta`,
    `Get-ChildItem -Recurse | Select-String ${guid}`,
    `Test-Path ${guid}`,
    `Invoke-WebRequest -Uri https://example.invalid/${guid}`,
    `Get-Content ${guid}.txt`,
  ].map((command) => ({
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", name: "bash", arguments: { command } }],
    },
  }));
  const branch = [
    { type: "message", message: { role: "user", content: "Find the component." } },
    ...calls,
    { type: "compaction", summary: "Working" },
  ];
  const result = protectCompactionSummary("Working", branch, 32768);
  assert.match(result, /Searches without a positive result/);
  assert.match(result, new RegExp(guid));
  assert.match(result, /different ways/);
  assert.match(result, /do not treat the summary wording as evidence/);
});

await test("the last blocked guard action is carried across a compaction", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "Continue." } },
    {
      customType: "pi-gui.card",
      data: {
        key: "recovery-task",
        title: "Recovery",
        rows: [
          { label: "Failure", value: "Search for 7108fe28 already ran 5 different ways." },
          { label: "Next", value: "Switch source or ask_user." },
        ],
      },
    },
    { type: "compaction", summary: "Working" },
  ];
  const result = protectCompactionSummary("Working", branch, 32768);
  assert.match(result, /Blocked action/);
  assert.match(result, /Switch source or ask_user/);
});
