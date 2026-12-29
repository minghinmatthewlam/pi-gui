import assert from "node:assert/strict";
import test from "node:test";
import {
  SMALL_CONTEXT_WINDOW_TOKENS,
  compactionDefaults,
  isSmallContextWindow,
  summaryExcerptChars,
} from "../dist/context-policy.js";

await test("the small-window boundary is inclusive and an unknown window is not small", () => {
  assert.equal(SMALL_CONTEXT_WINDOW_TOKENS, 12_288);
  assert.equal(isSmallContextWindow(SMALL_CONTEXT_WINDOW_TOKENS), true);
  assert.equal(isSmallContextWindow(SMALL_CONTEXT_WINDOW_TOKENS + 1), false);
  assert.equal(isSmallContextWindow(1), true);
  assert.equal(isSmallContextWindow(0), false);
  assert.equal(isSmallContextWindow(-1), false);
  assert.equal(isSmallContextWindow(Number.NaN), false);
});

await test("small windows reserve 40% and keep 10% of the window", () => {
  assert.deepEqual(compactionDefaults(12_288), {
    reserveTokens: 4_916,
    keepRecentTokens: 1_228,
  });
});

await test("large windows reserve 30% and keep 18% of the window", () => {
  assert.deepEqual(compactionDefaults(32_768), {
    reserveTokens: 9_831,
    keepRecentTokens: 5_898,
  });
});

await test("summary excerpts stay short for small windows and larger otherwise", () => {
  assert.equal(summaryExcerptChars(4_096), 180);
  assert.equal(summaryExcerptChars(12_288), 180);
  assert.equal(summaryExcerptChars(12_289), 440);
  assert.equal(summaryExcerptChars(0), 440);
});
