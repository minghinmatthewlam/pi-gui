import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { parseAgentTestReply } from "../../contracts/agent-test-validation";

const sample = () =>
  JSON.parse(
    readFileSync(
      path.resolve(__dirname, "../../contracts/fixtures/agent-test-overview.json"),
      "utf8",
    ),
  ) as {
    runs: { status: string; metrics: { tokens: unknown } }[];
    changes: { report?: unknown }[];
  };
test("canonical public fixture is validated and missing legacy report stays unverified", () => {
  expect(parseAgentTestReply(sample()).runs?.[0]?.metrics?.tokens).toBe(125);
  const legacy = sample();
  delete legacy.changes[0]!.report;
  expect(parseAgentTestReply(legacy).changes?.[0]?.report.readiness).toBe("unverified");
  const bad = sample();
  bad.runs[0]!.status = "success-ish";
  expect(() => parseAgentTestReply(bad)).toThrow("run.status");
  const invalid = sample();
  invalid.runs[0]!.metrics.tokens = "125";
  expect(() => parseAgentTestReply(invalid)).toThrow("tokens");
});
