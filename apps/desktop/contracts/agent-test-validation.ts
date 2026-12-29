import type { AgentTestChange, AgentTestReply, AgentTestRun } from "./agent-test";

const statuses = ["queued", "pending", "running", "completed", "incomplete", "cancelled"];
function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error(`Некорректный ответ Agent Test: ${field}`);
  return value as Record<string, unknown>;
}
function text(value: unknown, field: string): void {
  if (typeof value !== "string") throw Error(`Некорректный ответ Agent Test: ${field}`);
}
function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw Error(`Некорректный ответ Agent Test: ${field}`);
  return value as unknown[];
}
function choice(value: unknown, choices: readonly string[], field: string): void {
  if (typeof value !== "string" || !choices.includes(value))
    throw Error(`Некорректный ответ Agent Test: ${field}`);
}
function boolean(value: unknown, field: string): void {
  if (typeof value !== "boolean") throw Error(`Некорректный ответ Agent Test: ${field}`);
}
function metrics(value: unknown): void {
  for (const entry of Object.values(object(value, "metrics")))
    if (
      entry !== null &&
      typeof entry !== "string" &&
      !(typeof entry === "number" && Number.isFinite(entry))
    )
      throw Error("Некорректный ответ Agent Test: metrics");
}
function parseRun(value: unknown, legacy: boolean): AgentTestRun {
  const row = object(value, "run");
  text(row.id, "run.id");
  text(row.createdAt, "run.createdAt");
  choice(row.status, statuses, "run.status");
  const stages = array(row.stages, "run.stages").map((value) => {
    const stage = { ...object(value, "stage") };
    text(stage.id, "stage.id");
    choice(stage.status, statuses, "stage.status");
    if (legacy) {
      stage.title ??= stage.id;
      stage.name ??= stage.title;
    }
    text(stage.title, "stage.title");
    text(stage.name, "stage.name");
    if (stage.metrics !== undefined) metrics(stage.metrics);
    if (stage.checks !== undefined)
      for (const check of array(stage.checks, "stage.checks")) {
        const item = object(check, "check");
        text(item.id, "check.id");
        if (item.passed !== undefined) boolean(item.passed, "check.passed");
      }
    return stage;
  });
  if (row.metrics !== undefined) {
    metrics(row.metrics);
    const usage = object(row.metrics, "run.metrics");
    for (const field of ["tokens", "knownTokens"])
      if (
        usage[field] !== undefined &&
        usage[field] !== null &&
        (typeof usage[field] !== "number" ||
          !Number.isFinite(usage[field]) ||
          Number(usage[field]) < 0)
      )
        throw Error(`Некорректный ответ Agent Test: ${field}`);
  }
  if (row.model !== undefined) text(object(row.model, "model").id, "model.id");
  return { ...row, stages } as unknown as AgentTestRun;
}
function parseChange(value: unknown, legacy: boolean): AgentTestChange {
  const row = { ...object(value, "change") };
  text(row.id, "change.id");
  text(row.title, "change.title");
  text(row.createdAt, "change.createdAt");
  const expectations = array(row.expectations ?? (legacy ? [] : undefined), "expectations");
  for (const value of expectations) {
    const item = object(value, "expectation");
    text(item.id, "expectation.id");
    text(item.behavior, "expectation.behavior");
    for (const entry of array(item.errors, "expectation.errors")) text(entry, "error");
    for (const entry of array(item.tests, "expectation.tests")) text(entry, "test");
  }
  for (const phase of ["baseline", "red", "verify"]) {
    if (row[phase] === undefined) continue;
    const entry = object(row[phase], phase);
    boolean(entry.valid, `${phase}.valid`);
    row[phase] = { ...entry, run: parseRun(entry.run, legacy) };
  }
  const report =
    row.report === undefined
      ? {
          completion: "pending",
          readiness: "unverified",
          regressions: { status: "unverified", items: [], preExistingFailures: [] },
          expectations: expectations.map((value) => ({
            id: object(value, "expectation").id,
            status: "unverified",
          })),
          missing: ["В старой записи нет отчёта. Результат не подтверждён."],
        }
      : object(row.report, "report");
  choice(report.completion, statuses, "report.completion");
  choice(report.readiness, ["ready", "not-ready", "unverified"], "report.readiness");
  const regressions = object(report.regressions, "regressions");
  choice(regressions.status, ["none", "found", "unverified"], "regressions.status");
  for (const field of ["items", "preExistingFailures"])
    for (const value of array(regressions[field], field)) {
      const item = object(value, field);
      text(item.id, "regression.id");
      text(item.stageId, "regression.stageId");
    }
  for (const value of array(report.expectations, "report.expectations")) {
    const item = object(value, "report.expectation");
    text(item.id, "report.expectation.id");
    choice(item.status, ["passed", "failed", "unverified"], "report.expectation.status");
  }
  for (const value of array(report.missing, "report.missing")) text(value, "report.missing");
  return { ...row, expectations, report } as unknown as AgentTestChange;
}

/** Canonical public boundary, also exercised against the real external service. */
export function parseAgentTestReply(value: unknown, legacy = false): AgentTestReply {
  const row = { ...object(value, "reply") };
  if (row.online !== undefined) boolean(row.online, "online");
  if (row.problem !== undefined) text(row.problem, "problem");
  if (row.runs !== undefined)
    row.runs = array(row.runs, "runs").map((run) => parseRun(run, legacy));
  if (row.run !== undefined) row.run = parseRun(row.run, legacy);
  if (row.changes !== undefined)
    row.changes = array(row.changes, "changes").map((change) => parseChange(change, legacy));
  if (row.change !== undefined) row.change = parseChange(row.change, legacy);
  if (row.text !== undefined) text(row.text, "text");
  for (const field of ["cursor", "totalBytes"])
    if (row[field] !== undefined && (!Number.isSafeInteger(row[field]) || Number(row[field]) < 0))
      throw Error(`Некорректный ответ Agent Test: ${field}`);
  if (row.hasMore !== undefined) boolean(row.hasMore, "hasMore");
  if (row.scenarios !== undefined) array(row.scenarios, "scenarios");
  return row as unknown as AgentTestReply;
}
