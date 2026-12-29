import { readFile, open, stat, access } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import {
  agentTestBaseUrl,
  agentTestRoot,
  assertAgentTestHealth,
} from "@pi-gui/pi-sdk-driver/agent-test-service";
import type {
  AgentTestReply,
  AgentTestRequest,
  AgentTestRun,
  AgentTestChange,
} from "../../contracts/agent-test";
import { parseAgentTestReply } from "../../contracts/agent-test-validation";

const STAGES = new Set([
  "mechanisms",
  "practical",
  "model",
  "hidden",
  "runtime",
  "change-tests",
  "regression-tests",
]);
let lastOverviewProblem = "";
export function decodeAgentTestRequest(raw: unknown): AgentTestRequest {
  if (!raw || typeof raw !== "object" || !("action" in raw))
    throw Error("Invalid Agent Test request");
  const value = raw as Record<string, unknown>;
  if (value.action === "overview" || value.action === "run") return { action: value.action };
  if (["baseline", "red", "verify", "promote"].includes(String(value.action))) {
    if (typeof value.changeId !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(value.changeId))
      throw Error("Invalid change ID");
    return {
      action: value.action as "baseline" | "red" | "verify" | "promote",
      changeId: value.changeId,
    };
  }
  if (typeof value.runId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.runId))
    throw Error("Invalid run ID");
  if (value.action === "cancel" || value.action === "download")
    return { action: value.action, runId: value.runId };
  if (
    value.action === "logs" &&
    typeof value.stageId === "string" &&
    STAGES.has(value.stageId) &&
    Number.isSafeInteger(value.offset) &&
    Number(value.offset) >= 0
  )
    return {
      action: "logs",
      runId: value.runId,
      stageId: value.stageId,
      offset: Number(value.offset),
    };
  throw Error("Invalid Agent Test action");
}
class AgentTestResponseError extends Error {}
async function request(route: string, init?: RequestInit): Promise<AgentTestReply> {
  const response = await fetch(new URL(route, agentTestBaseUrl()), {
    ...init,
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  const data = (await response.json().catch(() => {
    throw new AgentTestResponseError("Agent Test вернул некорректный JSON");
  })) as AgentTestReply & { error?: string };
  if (!response.ok)
    throw new AgentTestResponseError(data.error || `Agent Test HTTP ${response.status}`);
  if (route === "/api/health") return data;
  const parsed = parseAgentTestReply(data);
  if (
    (route === "/api/runs" && !parsed.runs) ||
    (route === "/api/changes" && !parsed.changes) ||
    (/^\/api\/runs\/[^/]+$/.test(route) && !("run" in parsed))
  )
    throw new AgentTestResponseError("Agent Test вернул неполный ответ: " + route);
  return parsed;
}
async function offlineRuns(markInterrupted = true): Promise<AgentTestRun[]> {
  const root = path.join(agentTestRoot(), "data/runs");
  let saved: AgentTestRun[];
  try {
    saved = JSON.parse(await readFile(path.join(root, "runs.json"), "utf8")) as AgentTestRun[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const runs: AgentTestRun[] = [];
  for (const run of saved) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(run.id) || !Array.isArray(run.stages)) continue;
    if (markInterrupted && (run.status === "running" || run.status === "queued")) {
      run.status = "incomplete";
      for (const stage of run.stages)
        if (stage.status === "running" || stage.status === "pending") {
          stage.status = "incomplete";
          stage.reason = "Сервис выключен; этап не завершён";
        }
    }
    runs.push(run);
  }
  return runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export async function promoteAgentTestChange(id: string): Promise<void> {
  await request(`/api/changes/${encodeURIComponent(id)}/promote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}
export async function saveAgentTestReport(id: string, destination: string): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw Error("Invalid run ID");
  const run = (await offlineRuns(false)).find((item) => item.id === id);
  if (!run) throw Error("Прогон не найден");
  const target = await open(destination, "w");
  try {
    await target.writeFile(JSON.stringify(run, null, 2) + "\n");
    if (run.change) {
      try {
        const changes = JSON.parse(
          await readFile(
            path.join(agentTestRoot(), "data/runs/change-records/changes.json"),
            "utf8",
          ),
        ) as AgentTestChange[];
        const change = changes.find((item) => item.id === run.change?.id);
        if (change)
          await target.writeFile(
            "\n===== Проверка изменения =====\n" +
              JSON.stringify(
                { title: change.title, expectations: change.expectations, report: change.report },
                null,
                2,
              ) +
              "\n",
          );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    for (const stage of run.stages) {
      if (!STAGES.has(stage.id)) continue;
      await target.writeFile(`\n===== ${stage.title} (${stage.status}) =====\n`);
      try {
        for await (const chunk of createReadStream(
          path.join(agentTestRoot(), "data/runs", id, stage.id + ".log"),
        )) {
          const bytes = chunk as Buffer;
          let offset = 0;
          while (offset < bytes.length) {
            const result = await target.write(bytes, offset, bytes.length - offset);
            offset += result.bytesWritten;
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  } finally {
    await target.close();
  }
}
export async function inspectAgentTest(
  input: Exclude<
    AgentTestRequest,
    | { action: "run" }
    | { action: "download" }
    | { action: "baseline" | "red" | "verify" | "promote" }
  >,
): Promise<AgentTestReply> {
  if (input.action === "overview") {
    let reachable = false;
    try {
      const health = (await request("/api/health")) as AgentTestReply & { ok?: boolean };
      reachable = true;
      assertAgentTestHealth(health);
      const data = await request("/api/runs");
      const runs = await Promise.all(
        (data.runs || []).map(async (run) => {
          const detail = (await request(
            `/api/runs/${encodeURIComponent(run.id)}`,
          )) as AgentTestReply & { run: AgentTestRun };
          return detail.run;
        }),
      );
      const { changes } = await request("/api/changes");
      lastOverviewProblem = "";
      return { online: true, runs, changes: changes || [] };
    } catch (error) {
      reachable ||= error instanceof AgentTestResponseError;
      const problem = error instanceof Error ? error.message : String(error);
      const incompatible = /несовместим|устарел|перезапуст/i.test(problem);
      if (problem !== lastOverviewProblem) console.warn("[Agent Test] overview:", problem);
      lastOverviewProblem = problem;
      let changes: AgentTestChange[] = [];
      try {
        const saved: unknown = JSON.parse(
          await readFile(
            path.join(agentTestRoot(), "data/runs/change-records/changes.json"),
            "utf8",
          ),
        );
        changes = parseAgentTestReply({ changes: saved }, true).changes || [];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      for (const change of changes) {
        for (const phase of ["baseline", "red", "verify"] as const) {
          const entry = change[phase];
          if (
            !reachable &&
            !incompatible &&
            entry &&
            ["running", "queued"].includes(entry.run.status)
          ) {
            entry.run.status = "incomplete";
            entry.valid = false;
            if (phase === "red" && change.red) change.red.observed = false;
            change.report.readiness = "unverified";
            change.report.regressions.status = "unverified";
            change.report.missing.push("Сервис выключен; фаза " + phase + " не завершена");
            if (phase === "verify") change.report.completion = "incomplete";
          }
        }
      }
      let unavailable: string | undefined;
      if (!reachable && !incompatible) {
        try {
          await access(path.join(agentTestRoot(), "server.js"));
        } catch {
          unavailable =
            "Agent Test не установлен. Укажите установленный сервис в настройке PI_GUI_SELF_CHECK_ROOT.";
        }
      }
      return {
        online: reachable && !incompatible,
        runs: parseAgentTestReply({ runs: await offlineRuns(!reachable && !incompatible) }, true)
          .runs,
        changes,
        problem: incompatible
          ? problem
          : reachable
            ? `Не удалось обновить историю. Показаны сохранённые данные: ${problem}`
            : unavailable,
      };
    }
  }
  const runPath = `/api/runs/${encodeURIComponent(input.runId)}`;
  if (input.action === "cancel") {
    await request(runPath + "/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    return {};
  }

  try {
    return await request(
      `${runPath}/stages/${input.stageId}/logs?offset=${input.offset}&limit=65536`,
    );
  } catch {
    return readLog(input.runId, input.stageId, input.offset, 65536);
  }
}
async function readLog(
  id: string,
  stage: string,
  offset: number,
  limit: number,
): Promise<AgentTestReply> {
  const file = path.join(agentTestRoot(), "data/runs", id, stage + ".log");
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { text: "", cursor: 0, totalBytes: 0, hasMore: false };
    throw error;
  }
  offset = Math.min(size, offset);
  const buffer = Buffer.alloc(Math.min(limit + 4, size - offset));
  const handle = await open(file, "r");
  let bytes: number;
  try {
    bytes = (await handle.read(buffer, 0, buffer.length, offset)).bytesRead;
  } finally {
    await handle.close();
  }
  let length = Math.min(limit, bytes);
  if (length < bytes) while (length > 0 && (buffer[length]! & 0xc0) === 0x80) length--;
  return {
    text: buffer.subarray(0, length).toString("utf8"),
    cursor: offset + length,
    totalBytes: size,
    hasMore: offset + length < size,
  };
}
