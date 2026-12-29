import type { AgentTestStage } from "../../../contracts/agent-test";

export function stageOutcome(stage: AgentTestStage): AgentTestStage["status"] | "failed" {
  return stageCheckCounts(stage).failed > 0 ? "failed" : stage.status;
}

export function stageCheckCounts(stage: AgentTestStage) {
  const count = (value: unknown) =>
    Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  return {
    passed: Math.max(
      count(stage.metrics?.passed),
      stage.checks?.filter((check) => check.passed === true).length ?? 0,
    ),
    failed: Math.max(
      count(stage.metrics?.failed),
      stage.checks?.filter((check) => check.passed === false).length ?? 0,
    ),
  };
}
