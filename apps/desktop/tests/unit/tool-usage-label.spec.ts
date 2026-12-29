import { expect, test } from "@playwright/test";
import type { TimelineToolCall } from "../../contracts/timeline-types";
import { toolUsageLabel } from "../../contracts/tool-labels";
import { groupCompletedTools } from "../../src/features/conversation/timeline-tool-groups";

function call(toolName: string, input: unknown, id: string): TimelineToolCall {
  return {
    kind: "tool",
    id,
    callId: id,
    toolName,
    status: "success",
    label: `Ran ${toolName}`,
    createdAt: "2026-12-08T00:00:00.000Z",
    input,
  };
}

test("a skill or MCP call gets its own English row label", () => {
  expect(
    toolUsageLabel("read", {
      path: "C:\\Users\\Idel\\.pi\\agent\\skills\\universal-modder\\SKILL.md",
    }),
  ).toEqual({ kind: "skill", label: "Using skill: universal-modder" });
  expect(toolUsageLabel("read", { path: ".agents/skills/verify-pi-gui/SKILL.md" })).toEqual({
    kind: "skill",
    label: "Using skill: verify-pi-gui",
  });
  expect(toolUsageLabel("read", { path: "src/app.ts" })).toBeUndefined();
  expect(toolUsageLabel("mcp__serena__find_symbol", {})).toEqual({
    kind: "mcp",
    label: "Using MCP: serena/find_symbol",
  });
  expect(toolUsageLabel("read_mcp_resource", {})).toEqual({
    kind: "mcp",
    label: "Using MCP: read_mcp_resource",
  });
  expect(toolUsageLabel("bash", { command: "ls" })).toBeUndefined();
});

test("skill and MCP calls stay out of the grouped commands row", () => {
  const grouped = groupCompletedTools([
    call("read", { path: "src/a.ts" }, "a"),
    call("read", { path: "src/b.ts" }, "b"),
    call("read", { path: ".agents/skills/verify-pi-gui/SKILL.md" }, "skill"),
    call("read", { path: "src/c.ts" }, "c"),
    call("mcp__serena__find_symbol", { query: "X" }, "mcp"),
  ]);
  expect(
    grouped.map((item) =>
      item.kind === "tool-group" ? "group" : item.kind === "tool" ? item.callId : item.kind,
    ),
  ).toEqual(["group", "skill", "c", "mcp"]);
  expect(grouped[0]?.kind === "tool-group" ? grouped[0].calls.length : 0).toBe(2);
});
