import { expect, test } from "@playwright/test";
import { extractDiffFromOutput, summarizeDiff } from "../../src/ui/diff-inline";

test("uses Pi's numbered patch to report exact changed lines", () => {
  const patch = "--- a/file\n+++ b/file\n@@ -12,2 +12,3 @@\n-old\n+new\n+more\n context\n";
  const diff = extractDiffFromOutput({ details: { diff: "old format", patch } });
  expect(diff).toBe(patch);
  expect(summarizeDiff(patch)).toEqual({ added: 2, removed: 1, lines: "L12–13" });
  expect(summarizeDiff("@@ -9,2 +8,0 @@\n-one\n-two")).toEqual({
    added: 0,
    removed: 2,
    lines: "L9–10 (before)",
  });
});
