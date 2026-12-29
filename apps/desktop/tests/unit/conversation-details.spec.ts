import { expect, test } from "@playwright/test";
import type { TimelineToolCall } from "../../contracts/timeline-types";
import { responseDetails } from "../../src/features/conversation/response-details";
import { toolFailure, toolNoMatches } from "../../src/features/conversation/tool-error";

test("message metrics contain only work duration, input/output tokens and throughput", () => {
  expect(
    responseDetails({
      durationMs: 2500,
      input: 20,
      output: 100,
      model: "hidden-model",
      cacheRead: 999,
      toolCount: 7,
      firstChunkMs: 10,
      reports: 4,
      stopReason: "stop",
    }),
  ).toBe("Worked for 2.5 s · 20 input · 100 output · 40.0 tok/s avg");
  expect(responseDetails({ durationMs: 0, input: 0, output: 0 })).toBe(
    "Worked for 0.0 s · 0 input · 0 output",
  );
  expect(responseDetails({ input: 10 })).toBe("10 input");
  expect(responseDetails(undefined)).toBe("");
});

test("failed commands show the actual exception instead of preceding stdout", () => {
  expect(
    toolFailure({
      kind: "tool",
      id: "t",
      callId: "t",
      toolName: "bash",
      status: "error",
      label: "Ran python",
      createdAt: "",
      detail: "['_class_', '_dict_']",
      output: {
        content: [
          {
            type: "text",
            text: "['_class_', '_dict_']\nTraceback (most recent call last):\n  File \"main.py\", line 2\nTypeError: expected bytes, got str\nProcess exited with code 1",
          },
        ],
      },
    }),
  ).toEqual({
    title: "Command failed",
    summary: "TypeError: expected bytes, got str",
    kind: "generic",
  });
});

function shellFailure(command: string, text: string, exitCode: number): TimelineToolCall {
  return {
    kind: "tool",
    id: "t",
    callId: "t",
    toolName: "bash",
    status: "error",
    label: `Ran ${command}`,
    createdAt: "",
    input: { command },
    output: {
      content: [{ type: "text", text }],
      details: { piGuiShell: { exitCode } },
    },
  };
}

test("failed shell cards distinguish no matches, timeout, launch and check failures", () => {
  expect(
    toolFailure(shellFailure("rg -n TODO src", "(no output)\n\nCommand exited with code 1", 1)),
  ).toEqual({
    title: "No matches",
    summary: "The search found no matches.",
    kind: "no-matches",
  });
  expect(toolFailure(shellFailure("pnpm test", "Command timed out after 120 seconds", 1))).toEqual({
    title: "Timed out",
    summary: "Command timed out after 120 seconds",
    kind: "timeout",
  });
  expect(
    toolFailure(
      shellFailure(
        "rg -n TODO src",
        "rg: The term 'rg' is not recognized as the name of a cmdlet.\nCommand exited with code 1",
        1,
      ),
    ),
  ).toEqual({
    title: "Launch failed",
    summary: "rg: The term 'rg' is not recognized as the name of a cmdlet.",
    kind: "launch",
  });
  expect(
    toolFailure(
      shellFailure(
        "pnpm --filter @pi-gui/desktop typecheck",
        "src/a.ts(1,1): error TS2322: Type 'string' is not assignable.\nCommand exited with code 1",
        1,
      ),
    ),
  ).toEqual({
    title: "Check failed",
    summary: "src/a.ts(1,1): error TS2322: Type 'string' is not assignable.",
    kind: "check",
  });
});

test("a normalized search no-match result is recognized from shell metadata", () => {
  expect(
    toolNoMatches({
      kind: "tool",
      id: "t",
      callId: "t",
      toolName: "bash",
      status: "success",
      label: "Ran rg",
      createdAt: "",
      output: {
        content: [{ type: "text", text: "No matches." }],
        details: { piGuiShell: { exitCode: 1, noMatches: true } },
      },
    }),
  ).toBe(true);
});
