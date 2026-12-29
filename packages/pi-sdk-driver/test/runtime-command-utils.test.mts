import test from "node:test";
import assert from "node:assert/strict";
import {
  matchKnownSkillName,
  matchSkillSlashCommand,
  normalizeRuntimeCommandName,
  skillSlashCommand,
} from "../dist/runtime-command-utils.js";

await test("skill usage telemetry reads the command from the raw input text", () => {
  assert.equal(matchSkillSlashCommand("/skill:review-pr fix the flaky test"), "review-pr");
  // The file-attachment preamble is prepended before send; telemetry must keep
  // matching the raw input text, not the mangled prompt.
  assert.equal(matchSkillSlashCommand("/skill:summarize"), "summarize");
  assert.equal(matchSkillSlashCommand("please /skill:review-pr"), undefined);
  assert.equal(matchSkillSlashCommand("just chatting"), undefined);
});

await test("slash commands round-trip through the normalizer", () => {
  assert.equal(normalizeRuntimeCommandName(skillSlashCommand("review-pr")), "skill:review-pr");
});

await test("skill telemetry resolves the typed name against the session's skills", () => {
  const known = ["review-pr", "summarize"];
  // Known skills resolve to their own canonical (normalized) name.
  assert.equal(matchKnownSkillName("review-pr", known), "review-pr");
  assert.equal(matchKnownSkillName("Review-PR", known), "review-pr");
  assert.equal(matchKnownSkillName("/skill:summarize", known), "summarize");
  // Unknown skills must not count (R9 live run: junk sidecar records).
  assert.equal(matchKnownSkillName("nonexistent", known), undefined);
  assert.equal(matchKnownSkillName("", known), undefined);
  assert.equal(matchKnownSkillName("review-pr", []), undefined);
});
