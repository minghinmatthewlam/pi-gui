import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { agentTestBaseUrl, ensureAgentTestService } from "./agent-test-service.js";

/** Local benchmark service. Configuration is host-owned, never supplied by the model. */
export const agentSelfCheckTool: ToolDefinition = {
  name: "agent_self_check",
  label: "Agent self-check",
  exposure: "deferred",
  defaultActive: false,
  description:
    "PIGUI verification on this chat's model. Code changes: plan expectations/errors/test paths+cases (file + unique test name) BEFORE implementation; baseline runs fixed suites/existing cases; write tests; red needs a new named assertion failure absent in baseline BEFORE implementation; implement; verify runs fixed+new tests unchanged. status(changeId) reports completion, regressions and readiness separately. UI expectations need tests/core real Electron evidence. promote retains verified tests in fixed coverage; scenarios lists registry; demote removes without deleting evidence; run starts a fixed health check. Calls return IDs; poll status/logs only as needed. No Docker/Linux or total deadline.",
  parameters: {
    type: "object",
    required: ["action"],
    properties: {
      action: {
        type: "string",
        enum: [
          "run",
          "status",
          "logs",
          "cancel",
          "plan",
          "baseline",
          "red",
          "verify",
          "promote",
          "demote",
          "scenarios",
        ],
      },
      changeId: {
        type: "string",
        description:
          "Change ID returned by plan; required for baseline/red/verify/promote and change status",
      },
      title: { type: "string", description: "Short title for plan" },
      expectations: {
        type: "array",
        description:
          "Before implementation: behavior, handled errors, and repository test files. UI requires a tests/core scenario.",
        items: {
          type: "object",
          required: ["id", "behavior", "errors", "tests", "cases"],
          properties: {
            id: { type: "string" },
            behavior: { type: "string" },
            errors: { type: "array", items: { type: "string" } },
            tests: { type: "array", items: { type: "string" } },
            cases: {
              type: "array",
              description:
                "Exact unique test names in their files. Baseline records existing results; RED must be a new failure of one of these cases.",
              items: {
                type: "object",
                required: ["file", "name"],
                properties: { file: { type: "string" }, name: { type: "string" } },
              },
            },
            ui: { type: "boolean" },
          },
        },
      },
      runId: {
        type: "string",
        description: "ID returned by run; omit for recent runs with status",
      },
      stageId: {
        type: "string",
        enum: [
          "mechanisms",
          "practical",
          "model",
          "hidden",
          "runtime",
          "change-tests",
          "regression-tests",
        ],
      },
      cursor: {
        type: "integer",
        minimum: 0,
        description: "Byte cursor from the previous logs response",
      },
    },
  },
  execute: (callId, input, signal, _onUpdate, ctx) =>
    executeAgentSelfCheck(callId, input, signal, ctx),
};

type SelfCheckContext = Pick<
  Parameters<ToolDefinition["execute"]>[4],
  "model" | "modelRegistry" | "sessionManager" | "thinkingLevel"
>;
export async function executeAgentSelfCheck(
  callId: string,
  input: unknown,
  signal: AbortSignal | undefined,
  ctx: SelfCheckContext,
): ReturnType<ToolDefinition["execute"]> {
  if (process.env.PI_GUI_SELF_CHECK_DISABLED === "1")
    throw new Error("Nested self-check runs are disabled inside benchmark workers.");
  const params = input as {
    action: string;
    runId?: string;
    stageId?: string;
    cursor?: number;
    changeId?: string;
    title?: string;
    expectations?: unknown[];
  };
  const base = agentTestBaseUrl();
  let route = "/api/runs";
  const init: RequestInit = {
    signal: signal ?? null,
    headers: { "Content-Type": "application/json" },
    redirect: "error",
  };
  const phase = ["baseline", "red", "verify"].includes(params.action);
  if (
    phase ||
    ["promote", "demote"].includes(params.action) ||
    (params.action === "status" && params.changeId)
  ) {
    if (!params.changeId) throw new Error("changeId is required");
    route =
      "/api/changes/" +
      encodeURIComponent(params.changeId) +
      (params.action === "status" ? "" : "/" + params.action);
  }
  if (params.action === "run" || phase) {
    const model = ctx.model as Model<Api> | undefined;
    if (!model) throw new Error("Select a model in this chat before starting self-check.");
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok) throw new Error(auth.error);
    const baseUrl = auth.baseUrl || model.baseUrl;
    // opencode's inference gateway rejects requests without a routing session.
    // The chat id is the same stable value the normal provider path sends.
    const opencodeSession = /opencode/i.test(`${model.provider} ${baseUrl ?? ""}`)
      ? { "x-opencode-session": ctx.sessionManager.getSessionId() }
      : {};
    init.method = "POST";
    init.body = JSON.stringify({
      connection: {
        provider: model.provider,
        modelId: model.id,
        baseUrl,
        api: model.api,
        apiKey: auth.apiKey,
        headers: { ...model.headers, ...auth.headers, ...opencodeSession },
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        reasoning: model.reasoning,
        input: model.input,
        compat: model.compat,
        thinkingLevel: ctx.thinkingLevel,
      },
      chatId: ctx.sessionManager.getSessionId(),
      idempotencyKey: callId,
    });
  } else if (params.action === "plan") {
    route = "/api/changes";
    init.method = "POST";
    init.body = JSON.stringify({
      title: params.title,
      expectations: params.expectations,
      chatId: ctx.sessionManager.getSessionId(),
      idempotencyKey: callId,
    });
  } else if (["promote", "demote"].includes(params.action)) {
    init.method = "POST";
    init.body = "{}";
  } else if (params.action === "scenarios") {
    route = "/api/scenarios";
  } else if (!(params.action === "status" && params.changeId)) {
    if (params.runId) route += "/" + encodeURIComponent(params.runId);
    if (params.action === "logs") {
      if (!params.runId || !params.stageId) throw new Error("logs needs runId and stageId.");
      route += `/stages/${encodeURIComponent(params.stageId)}/logs?offset=${params.cursor || 0}&limit=6000`;
    } else if (params.action === "cancel") {
      if (!params.runId) throw new Error("cancel needs runId.");
      route += "/cancel";
      init.method = "POST";
      init.body = "{}";
    } else if (params.action !== "status") throw new Error("Unknown self-check action.");
  }
  let response: Response;
  if (init.method === "POST" && params.action !== "cancel") await ensureAgentTestService();
  try {
    response = await fetch(new URL(route, base), init);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (params.action !== "run" && !phase && params.action !== "plan")
      throw new Error("Agent Test ещё не запущен. Начните тесты из Agent Test или вызовите run.");
    await ensureAgentTestService();
    response = await fetch(new URL(route, base), init);
  }
  const data = (await response.json()) as {
    error?: string;
    run?: Record<string, unknown>;
    runs?: Record<string, unknown>[];
    change?: Record<string, unknown>;
    scenarios?: unknown[];
  };
  if (!response.ok) throw new Error(data.error || `Self-check HTTP ${response.status}`);
  const compactRun = (run: Record<string, unknown>) => ({
    id: run.id,
    status: run.status,
    model: run.model,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    stages: Array.isArray(run.stages)
      ? (run.stages as Record<string, unknown>[]).map((stage) => ({
          id: stage.id,
          status: stage.status,
          reason: stage.reason,
          progress: stage.progress,
          lastOutputAt: stage.lastOutputAt,
          metrics: stage.metrics,
        }))
      : undefined,
  });
  const compactChange = (change: Record<string, unknown>) => {
    const report = change.report as
      | {
          completion?: string;
          readiness?: string;
          expectations?: { id: string; status: string }[];
          missing?: string[];
          regressions?: { status?: string; items?: unknown[]; preExistingFailures?: unknown[] };
        }
      | undefined;
    const phases = Object.fromEntries(
      ["baseline", "red", "verify"].map((name) => {
        const phase = change[name] as
          { run?: Record<string, unknown>; valid?: boolean; observed?: boolean } | undefined;
        return [
          name,
          phase
            ? {
                runId: phase.run?.id,
                status: phase.run?.status,
                valid: phase.valid,
                observed: phase.observed,
              }
            : undefined,
        ];
      }),
    );
    return {
      id: change.id,
      title: change.title,
      model: change.model,
      phases,
      report: report
        ? {
            completion: report.completion,
            readiness: report.readiness,
            expectations: report.expectations?.map((e) => ({ id: e.id, status: e.status })),
            regressions: {
              status: report.regressions?.status,
              count: report.regressions?.items?.length || 0,
              items: report.regressions?.items?.slice(0, 20),
              preExistingCount: report.regressions?.preExistingFailures?.length || 0,
            },
            missing: report.missing?.slice(0, 20),
            missingCount: report.missing?.length || 0,
          }
        : undefined,
    };
  };
  const output = data.change
    ? { change: compactChange(data.change) }
    : data.scenarios
      ? { retainedScenarios: data.scenarios.length, scenarios: data.scenarios.slice(0, 20) }
      : data.run
        ? { run: compactRun(data.run) }
        : data.runs
          ? { runs: data.runs.map(compactRun) }
          : data;
  return { content: [{ type: "text", text: JSON.stringify(output) }], details: undefined };
}
