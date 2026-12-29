import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import http from "node:http";
import { AgentTestService } from "../dist/agent-test-service.js";
import { assertAgentTestHealth } from "../dist/agent-test-service.js";
import {
  agentTestAgentDir,
  agentTestRoot,
  agentTestServiceEnv,
} from "../dist/agent-test-service.js";

await test("incompatible and stale health are distinct errors", () => {
  assert.throws(() => assertAgentTestHealth({ ok: true }), /несовместим/i);
  assert.throws(
    () =>
      assertAgentTestHealth({ ok: true, service: "pigui-agent-test", apiVersion: 3, fresh: false }),
    /устарел|перезапуст/i,
  );
  assert.doesNotThrow(() =>
    assertAgentTestHealth({ ok: true, service: "pigui-agent-test", apiVersion: 3, fresh: true }),
  );
});

await test("the spawned service points the app's agent dir at its own data folder", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ats-agent-dir-"));
  const env = agentTestServiceEnv(root, { PATH: "kept" }, "8787", 42);
  assert.equal(env.PI_CODING_AGENT_DIR, agentTestAgentDir(root));
  assert.equal(env.PI_CODING_AGENT_DIR, path.join(root, "data", "agent"));
  assert.equal(env.PORT, "8787");
  assert.equal(env.ATS_PARENT_PID, "42");
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(env.PATH, "kept");

  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((r) => probe.close(() => r()));
  const envFile = path.join(root, "env.txt");
  await writeFile(
    path.join(root, "server.js"),
    `require('node:fs').writeFileSync(${JSON.stringify(envFile)}, String(process.env.PI_CODING_AGENT_DIR));
     const http=require('node:http');const s=http.createServer((q,r)=>r.end(JSON.stringify({ok:true,pid:process.pid,service:"pigui-agent-test",apiVersion:3,fresh:true})));s.listen(process.env.PORT,'127.0.0.1');process.on('message',m=>{if(m.type==='shutdown')s.close(()=>process.exit());});`,
  );
  const service = new AgentTestService({ root, baseUrl: `http://127.0.0.1:${port}` });
  try {
    await service.ensure();
    const { readFile } = await import("node:fs/promises");
    assert.equal(await readFile(envFile, "utf8"), agentTestAgentDir(root));
  } finally {
    await service.stop();
  }
});

await test("lazy concurrent starts share one owned process and stop it without touching another server", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ats-owner-proof-"));
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((r) => probe.close(() => r()));
  await writeFile(
    path.join(root, "server.js"),
    `const http=require('node:http');const s=http.createServer((q,r)=>r.end(JSON.stringify({ok:true,pid:process.pid,service:"pigui-agent-test",apiVersion:3,fresh:true})));s.listen(process.env.PORT,'127.0.0.1');process.on('message',m=>{if(m.type==='shutdown')s.close(()=>process.exit());});`,
  );
  const service = new AgentTestService({ root, baseUrl: `http://127.0.0.1:${port}` });
  try {
    assert.equal(service.ownedPid, undefined);
    await Promise.all([service.ensure(), service.ensure()]);
    const pid = service.ownedPid;
    assert.ok(pid);
    const external = new AgentTestService({ root, baseUrl: `http://127.0.0.1:${port}` });
    await external.ensure();
    assert.equal(external.ownedPid, undefined);
    await external.stop();
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).pid, pid);
    await service.stop();
    assert.throws(() => process.kill(pid, 0));
  } finally {
    await service.stop();
  }
});

await test("missing service installation is explained without starting a process", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ats-missing-proof-"));
  const service = new AgentTestService({ root, baseUrl: "http://127.0.0.1:1" });
  await assert.rejects(() => service.ensure(), /не установлен/);
  assert.equal(service.ownedPid, undefined);
});

await test("incompatible external service is rejected without spawning or stopping its owner", async () => {
  const server = http.createServer((_req, res) =>
    res.end(JSON.stringify({ ok: true, apiVersion: 2 })),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const service = new AgentTestService({
    root: "missing-service",
    baseUrl: `http://127.0.0.1:${address.port}`,
  });
  try {
    await assert.rejects(service.ensure(), /несовместим/i);
    assert.equal(service.ownedPid, undefined);
    await service.stop();
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/health`)).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await test("the Agent Test root is explicit rather than a machine-specific default", () => {
  const previous = process.env.PI_GUI_SELF_CHECK_ROOT;
  try {
    delete process.env.PI_GUI_SELF_CHECK_ROOT;
    assert.throws(() => agentTestRoot(), /PI_GUI_SELF_CHECK_ROOT/);
    process.env.PI_GUI_SELF_CHECK_ROOT = "D:/fixtures/agent-test";
    assert.equal(agentTestRoot(), path.resolve("D:/fixtures/agent-test"));
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_SELF_CHECK_ROOT;
    else process.env.PI_GUI_SELF_CHECK_ROOT = previous;
  }
});
