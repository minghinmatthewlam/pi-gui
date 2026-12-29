import assert from "node:assert/strict";
import test from "node:test";
import {
  formatVerificationSummary,
  summarizeVerificationOutput,
  verificationSummaryExtension,
} from "../dist/verification-summary.js";

type ToolResultEvent = {
  toolName: string;
  toolCallId?: string;
  isError: boolean;
  content: { type: string; text?: string }[];
  input: Record<string, unknown>;
  details?: unknown;
  structuredContent?: unknown;
};
type ToolResultHandler = (event: ToolResultEvent) => unknown;

async function installHandler(): Promise<ToolResultHandler> {
  let handler: ToolResultHandler | undefined;
  const pi = {
    on: (event: string, candidate: unknown) => {
      if (event === "tool_result") handler = candidate as ToolResultHandler;
      return () => {};
    },
  };
  await verificationSummaryExtension(
    pi as unknown as Parameters<typeof verificationSummaryExtension>[0],
  );
  assert.ok(handler, "extension must register a tool_result handler");
  return handler;
}

await test("parses cargo test summaries across multiple suites", () => {
  const text = [
    "test result: ok. 10 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s",
    "test result: ok. 35 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.12s",
  ].join("\n");
  assert.deepEqual(summarizeVerificationOutput(text), {
    passed: 45,
    failed: 0,
    ignored: 1,
    suites: 2,
    runner: "cargo",
  });
});

await test("parses node --test, pytest, jest/vitest, dotnet and maven summaries", () => {
  assert.deepEqual(
    summarizeVerificationOutput(
      ["ℹ tests 21", "ℹ suites 1", "ℹ pass 19", "ℹ fail 2", "ℹ skipped 0", "ℹ todo 0"].join("\n"),
    ),
    { passed: 19, failed: 2, ignored: 0, suites: 1, runner: "node-test" },
  );
  assert.deepEqual(summarizeVerificationOutput("=== 1 failed, 10 passed, 2 skipped in 0.12s ==="), {
    passed: 10,
    failed: 1,
    ignored: 2,
    runner: "pytest",
  });
  assert.deepEqual(
    summarizeVerificationOutput(
      ["Test Suites: 1 failed, 2 passed, 3 total", "Tests: 1 failed, 8 passed, 9 total"].join("\n"),
    ),
    { passed: 8, failed: 1, ignored: 0, suites: 3, runner: "jest/vitest" },
  );
  assert.deepEqual(summarizeVerificationOutput("Failed: 0, Passed: 12, Skipped: 2, Total: 14"), {
    passed: 12,
    failed: 0,
    ignored: 2,
    runner: "dotnet",
  });
  assert.deepEqual(
    summarizeVerificationOutput("Tests run: 7, Failures: 1, Errors: 1, Skipped: 2"),
    { passed: 3, failed: 2, ignored: 2, runner: "maven" },
  );
  assert.equal(summarizeVerificationOutput("all good"), undefined);
});

await test("formats exact verification facts for the model", () => {
  assert.equal(
    formatVerificationSummary({ passed: 47, failed: 0, ignored: 1, suites: 3, runner: "cargo" }, 0),
    "[Verification summary: exit=0; passed=47; failed=0; ignored=1; suites=3; runner=cargo.]",
  );
  assert.equal(formatVerificationSummary(undefined, 1), "[Verification summary: exit=1.]");
  assert.equal(formatVerificationSummary(undefined, undefined), undefined);
});

await test("appends summary and structured details to verification shell results", async () => {
  const handler = await installHandler();
  const event: ToolResultEvent = {
    toolName: "bash",
    isError: false,
    content: [
      {
        type: "text",
        text: [
          "test result: ok. 10 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out",
          "test result: ok. 37 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
        ].join("\n"),
      },
    ],
    input: { command: "cd native && cargo test --manifest-path Cargo.toml 2>&1 | tail -20" },
    details: { piGuiShell: { exitCode: 0 }, piGuiWorkspace: { changed: false } },
  };
  const result = handler(event) as {
    content: { type: string; text?: string }[];
    details: Record<string, unknown>;
  };
  assert.match(
    result.content.at(-1)?.text ?? "",
    /exit=0; passed=47; failed=0; ignored=1; suites=2; runner=cargo/,
  );
  assert.deepEqual(result.details.piGuiWorkspace, { changed: false });
  assert.deepEqual(result.details.piGuiVerification, {
    exitCode: 0,
    passed: 47,
    failed: 0,
    ignored: 1,
    suites: 2,
    runner: "cargo",
  });
});

await test("adds exit-only facts and ignores non-verification or already annotated results", async () => {
  const handler = await installHandler();
  const ignored = handler({
    toolName: "bash",
    isError: false,
    content: [{ type: "text", text: "test result: ok. 1 passed; 0 failed; 0 ignored;" }],
    input: { command: "echo hello" },
  });
  assert.equal(ignored, undefined);

  const annotated = handler({
    toolName: "bash",
    isError: false,
    content: [{ type: "text", text: "test result: ok. 1 passed; 0 failed; 0 ignored;" }],
    input: { command: "cargo test" },
    details: { piGuiVerification: { passed: 1 } },
  });
  assert.equal(annotated, undefined);

  const exitOnly = handler({
    toolName: "powershell",
    isError: false,
    content: [{ type: "text", text: "Finished `dev` profile" }],
    input: { command: "cargo clippy --all-targets" },
    details: { piGuiShell: { exitCode: 0 } },
  }) as { content: { text?: string }[]; details: Record<string, unknown> };
  assert.match(exitOnly.content.at(-1)?.text ?? "", /\[Verification summary: exit=0\.\]/);
  assert.deepEqual(exitOnly.details.piGuiVerification, { exitCode: 0 });
});

await test("successful checks name their call ID and confirm read-only custom Node checks", async () => {
  const handler = await installHandler();
  const result = handler({
    toolName: "bash",
    toolCallId: "call_probe_7",
    isError: false,
    content: [{ type: "text", text: "highlight output ok" }],
    input: { command: "node tmp-highlight-test.cjs" },
    details: { piGuiShell: { exitCode: 0 }, piGuiWorkspace: { changed: false } },
  }) as {
    content: { text?: string }[];
    details: Record<string, unknown>;
  };
  assert.match(JSON.stringify(result.content), /Check ID: call_probe_7/);
  assert.match(result.content.at(-1)?.text ?? "", /\[Verification summary: exit=0\.\]/);
  assert.deepEqual(result.details.piGuiVerification, { exitCode: 0 });

  const mutable = handler({
    toolName: "bash",
    toolCallId: "call_probe_8",
    isError: false,
    content: [{ type: "text", text: "highlight output ok" }],
    input: { command: "node tmp-highlight-test.cjs" },
    details: { piGuiShell: { exitCode: 0 }, piGuiWorkspace: { changed: true } },
  });
  assert.equal(mutable, undefined);
});
