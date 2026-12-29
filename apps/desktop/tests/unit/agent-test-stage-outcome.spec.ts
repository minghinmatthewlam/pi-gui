import { expect, test } from "@playwright/test";
import { stageOutcome } from "../../src/features/agent-test/stage-outcome";

test("finishing a stage with failed assertions does not report a successful outcome", () => {
  const stage = { id: "hidden", title: "Hidden", name: "hidden", status: "completed" as const };
  expect(stageOutcome({ ...stage, metrics: { passed: 0, failed: 9 } })).toBe("failed");
  expect(stageOutcome({ ...stage, checks: [{ id: "case", passed: false }] })).toBe("failed");
  expect(stageOutcome({ ...stage, metrics: { passed: 9, failed: 0 } })).toBe("completed");
  expect(stageOutcome({ ...stage, status: "running" })).toBe("running");
});
