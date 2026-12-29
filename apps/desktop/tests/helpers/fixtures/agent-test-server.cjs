// Hermetic UI/lifecycle fixture. Real runner/security behavior is tested in AgentTestServices.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "data"),
  runsRoot = path.join(root, "runs");
fs.mkdirSync(runsRoot, { recursive: true });
fs.writeFileSync(path.join(root, "server.pid"), String(process.pid));
const runs = [],
  changes = [];
let appliedState = "";
const save = () => {
  fs.writeFileSync(path.join(runsRoot, "runs.json"), JSON.stringify(runs));
  fs.mkdirSync(path.join(runsRoot, "change-records"), { recursive: true });
  fs.writeFileSync(path.join(runsRoot, "change-records/changes.json"), JSON.stringify(changes));
  for (const run of runs) {
    const directory = path.join(runsRoot, run.id);
    fs.mkdirSync(directory, { recursive: true });
    for (const stage of run.stages)
      fs.writeFileSync(
        path.join(directory, stage.id + ".log"),
        "PIGUI fixture log · процесс идёт\n",
      );
  }
};
const start = (connection, change) => {
  const run = {
    id: `fixture-${runs.length + 1}`,
    status: "running",
    createdAt: new Date().toISOString(),
    model: { provider: connection.provider, id: connection.modelId },
    stages: ["mechanisms", "practical", "model", "hidden", "runtime"].map((id, i) => ({
      id,
      title: id,
      name: `PIGUI · ${id}`,
      status: i === 0 ? "running" : "pending",
      metrics: {},
    })),
    ...(change ? { change } : {}),
  };
  runs.push(run);
  save();
  return run;
};
const server = http.createServer(async (req, res) => {
  try {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {},
      url = new URL(req.url, "http://localhost"),
      p = url.pathname;
    const send = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const stateFile = path.join(root, "view-state.json");
    if (fs.existsSync(stateFile)) {
      const state = fs.readFileSync(stateFile, "utf8");
      if (state !== appliedState) {
        const value = JSON.parse(state);
        runs.splice(0, runs.length, ...value.runs);
        changes.splice(0, changes.length, ...value.changes);
        appliedState = state;
        save();
      }
    }
    if (p === "/__fixture__/shutdown") {
      send({ ok: true });
      server.close(() => process.exit(0));
      return;
    }
    if (p === "/api/health") {
      const mode = fs.existsSync(path.join(root, "health-mode"))
        ? fs.readFileSync(path.join(root, "health-mode"), "utf8")
        : "fresh";
      return send({
        ok: true,
        service: "pigui-agent-test",
        apiVersion: mode === "incompatible" ? 2 : 3,
        fresh: mode !== "stale",
      });
    }
    if (p === "/api/runs")
      return send(req.method === "POST" ? { run: start(body.connection) } : { runs });
    if (p === "/api/changes") {
      if (req.method === "POST") {
        const change = {
          id: `change-${changes.length + 1}`,
          title: body.title,
          createdAt: new Date().toISOString(),
          expectations: body.expectations,
          report: {
            completion: "pending",
            readiness: "unverified",
            regressions: { status: "unverified", items: [], preExistingFailures: [] },
            expectations: [],
            missing: [],
          },
        };
        changes.push(change);
        save();
        return send({ change }, 201);
      }
      return send({ changes });
    }
    const changeMatch = p.match(/^\/api\/changes\/([^/]+)\/(baseline|red|verify)$/);
    if (changeMatch) {
      const change = changes.find((c) => c.id === changeMatch[1]);
      const phase = changeMatch[2];
      const run = start(body.connection, { id: change.id, phase });
      change[phase] = { run, valid: false };
      save();
      return send({ run });
    }
    const match = p.match(/^\/api\/runs\/([^/]+)(.*)$/);
    if (match) {
      const run = runs.find((r) => r.id === match[1]);
      if (!run) return send({ error: "Missing fixture run" }, 404);
      if (match[2] === "/cancel") {
        run.status = "cancelled";
        for (const stage of run.stages) stage.status = "cancelled";
        save();
        return send({ run });
      }
      if (match[2].includes("/logs"))
        return send({
          text: "PIGUI fixture log · процесс идёт\n",
          cursor: 100,
          totalBytes: 100,
          hasMore: false,
        });
      return send({ run });
    }
    send({ error: "Unknown fixture route" }, 404);
  } catch (error) {
    res.writeHead(500);
    res.end(JSON.stringify({ error: error.message }));
  }
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("message", (message) => {
  if (message?.type === "shutdown") server.close(() => process.exit(0));
});
