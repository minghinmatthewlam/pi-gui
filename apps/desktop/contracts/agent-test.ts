export type AgentTestStatus =
  "queued" | "pending" | "running" | "completed" | "incomplete" | "cancelled";
export interface AgentTestStage {
  id: string;
  title: string;
  name: string;
  status: AgentTestStatus;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  lastOutputAt?: string;
  progress?: { message?: string; tool?: string };
  modelActivity?: { time: string; state: string };
  metrics?: Record<string, number | string | null>;
  checks?: { id: string; passed?: boolean; error?: string }[];
}
export interface AgentTestRun {
  metrics?: { tokens?: number | null; knownTokens?: number };
  id: string;
  status: AgentTestStatus;
  model?: { id: string; provider?: string };
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  cancelling?: boolean;
  stages: AgentTestStage[];
  change?: { id: string; phase: "baseline" | "red" | "verify" };
}
export interface AgentTestChange {
  id: string;
  title: string;
  createdAt: string;
  expectations: { id: string; behavior: string; errors: string[]; tests: string[]; ui?: boolean }[];
  baseline?: { run: AgentTestRun; valid: boolean };
  red?: { run: AgentTestRun; valid: boolean; observed: boolean };
  verify?: { run: AgentTestRun; valid: boolean };
  report: {
    completion: AgentTestStatus;
    readiness: "ready" | "not-ready" | "unverified";
    regressions: {
      status: "none" | "found" | "unverified";
      items: { id: string; stageId: string }[];
      preExistingFailures: { id: string; stageId: string }[];
    };
    expectations: { id: string; status: "passed" | "failed" | "unverified" }[];
    missing: string[];
  };
}
export type AgentTestRequest =
  | { action: "overview" }
  | { action: "run" }
  | { action: "baseline"; changeId: string }
  | { action: "red"; changeId: string }
  | { action: "verify"; changeId: string }
  | { action: "promote"; changeId: string }
  | { action: "cancel"; runId: string }
  | { action: "logs"; runId: string; stageId: string; offset: number }
  | { action: "download"; runId: string };
export interface AgentTestReply {
  problem?: string;
  online?: boolean;
  runs?: AgentTestRun[];
  changes?: AgentTestChange[];
  text?: string;
  cursor?: number;
  totalBytes?: number;
  hasMore?: boolean;
}
