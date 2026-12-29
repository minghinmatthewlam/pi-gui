import { expect, test } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { makeTestDirectory } from "../../scripts/test-storage.cjs";
import {
  decodeAgentTestRequest,
  inspectAgentTest,
  saveAgentTestReport,
} from "../../electron/platform/agent-test";

test("Agent Test rejects arbitrary paths, URLs and oversized log offsets", () => {
  for (const request of [
    { action: "logs", runId: "../../secret", stageId: "model", offset: 0 },
    { action: "logs", runId: "a", stageId: "../auth", offset: 0 },
    { action: "logs", runId: "a", stageId: "model", offset: -1 },
    { action: "fetch", url: "https://remote.test" },
  ])
    expect(() => decodeAgentTestRequest(request)).toThrow();
});

test("reachable service with failed runs endpoint preserves running history and explains the failure", async () => {
  const root = await makeTestDirectory("ats-partial-api-");
  await mkdir(path.join(root, "data/runs/change-records"), { recursive: true });
  const run = {
    id: "active",
    status: "running",
    createdAt: "2026-12-03",
    stages: [{ id: "model", name: "Model", title: "Model", status: "running" }],
  };
  await writeFile(path.join(root, "data/runs/runs.json"), JSON.stringify([run]));
  await writeFile(
    path.join(root, "data/runs/change-records/changes.json"),
    JSON.stringify([
      {
        id: "legacy",
        title: "Legacy plan",
        createdAt: "2026-12-03",
        expectations: [],
        baseline: { run, valid: true },
      },
    ]),
  );
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health")
      res.end(
        JSON.stringify({ ok: true, apiVersion: 3, service: "pigui-agent-test", fresh: true }),
      );
    else {
      res.writeHead(500);
      res.end(JSON.stringify({ error: "runs store unavailable" }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No port");
  const beforeRoot = process.env.PI_GUI_SELF_CHECK_ROOT,
    beforeUrl = process.env.PI_GUI_SELF_CHECK_URL;
  const warn = console.warn;
  const logs: string[] = [];
  console.warn = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  process.env.PI_GUI_SELF_CHECK_ROOT = root;
  process.env.PI_GUI_SELF_CHECK_URL = `http://127.0.0.1:${address.port}`;
  try {
    const reply = await inspectAgentTest({ action: "overview" });
    expect(reply.online).toBe(true);
    expect(reply.problem).toContain("runs store unavailable");
    expect(reply.runs?.[0]?.status).toBe("running");
    expect(reply.changes?.[0]?.baseline?.run.status).toBe("running");
    expect(reply.changes?.[0]?.report.readiness).toBe("unverified");
    expect(logs.join("\n")).toContain("runs store unavailable");
  } finally {
    console.warn = warn;
    if (beforeRoot === undefined) delete process.env.PI_GUI_SELF_CHECK_ROOT;
    else process.env.PI_GUI_SELF_CHECK_ROOT = beforeRoot;
    if (beforeUrl === undefined) delete process.env.PI_GUI_SELF_CHECK_URL;
    else process.env.PI_GUI_SELF_CHECK_URL = beforeUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
test("offline history and Unicode logs remain readable without starting the service", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ats-offline-proof-"));
  await mkdir(path.join(root, "data/runs/run-1"), { recursive: true });
  await writeFile(
    path.join(root, "data/runs/runs.json"),
    JSON.stringify([
      {
        id: "run-1",
        status: "running",
        createdAt: "2026-12-02",
        stages: [{ id: "model", status: "running", title: "Модель" }],
      },
    ]),
  );
  await writeFile(path.join(root, "data/runs/run-1/model.log"), "Привет 🌍\n");
  const beforeRoot = process.env.PI_GUI_SELF_CHECK_ROOT;
  const beforeUrl = process.env.PI_GUI_SELF_CHECK_URL;
  process.env.PI_GUI_SELF_CHECK_ROOT = root;
  process.env.PI_GUI_SELF_CHECK_URL = "http://127.0.0.1:1";
  try {
    const history = await inspectAgentTest({ action: "overview" });
    expect(history.online).toBe(false);
    expect(history.runs?.[0]?.status).toBe("incomplete");
    expect(history.runs?.[0]?.stages[0]?.reason).toContain("выключен");
    const log = await inspectAgentTest({
      action: "logs",
      runId: "run-1",
      stageId: "model",
      offset: 0,
    });
    expect(log.text).toBe("Привет 🌍\n");
    await writeFile(
      path.join(root, "data/runs/run-1/model.log"),
      "x".repeat(9 * 1024 * 1024) + "\nКОНЕЦ ЖУРНАЛА\n",
    );
    const report = path.join(root, "report.txt");
    await saveAgentTestReport("run-1", report);
    const saved = await (await import("node:fs/promises")).readFile(report, "utf8");
    expect(saved.endsWith("КОНЕЦ ЖУРНАЛА\n")).toBe(true);
    expect(saved.length).toBeGreaterThan(9 * 1024 * 1024);
  } finally {
    if (beforeRoot === undefined) delete process.env.PI_GUI_SELF_CHECK_ROOT;
    else process.env.PI_GUI_SELF_CHECK_ROOT = beforeRoot;
    if (beforeUrl === undefined) delete process.env.PI_GUI_SELF_CHECK_URL;
    else process.env.PI_GUI_SELF_CHECK_URL = beforeUrl;
  }
});
