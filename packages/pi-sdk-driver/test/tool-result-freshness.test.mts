import assert from "node:assert/strict";
import test from "node:test";
import {
  toolMayChangeSource,
  toolConfirmedSourceChange,
  workspaceChangeState,
} from "../dist/tool-result-freshness.js";

await test("only complete snapshot comparisons confirm source changes", () => {
  for (const [before, after, expected] of [
    [undefined, undefined, "unknown"],
    [undefined, "after", "unknown"],
    ["before", undefined, "unknown"],
    ["same", "same", "unchanged"],
    ["before", "after", "changed"],
  ] as const) {
    const changeState = workspaceChangeState(before, after);
    assert.equal(changeState, expected);
    const details = { piGuiWorkspace: { changed: changeState !== "unchanged", changeState } };
    assert.equal(toolConfirmedSourceChange(details), expected === "changed");
    assert.equal(toolMayChangeSource("bash", details), expected !== "unchanged");
  }
  assert.equal(toolConfirmedSourceChange({ piGuiWorkspace: { changed: true } }), false);
});

await test("unknown workspace effects continue to invalidate verification", () => {
  for (const workspace of [
    { changed: true },
    { changed: true, changeState: "unknown" },
    { changed: true, changeState: "unknown", fingerprint: "after" },
  ])
    assert.equal(toolMayChangeSource("bash", { piGuiWorkspace: workspace }), true);
  assert.equal(
    toolMayChangeSource("bash", { piGuiWorkspace: { changed: false, changeState: "unchanged" } }),
    false,
  );
  for (const tool of ["build_state", "ask_user", "goal_status", "project_docs"])
    assert.equal(toolMayChangeSource(tool, undefined), false, tool);
});
