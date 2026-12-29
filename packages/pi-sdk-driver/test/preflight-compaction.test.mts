import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import type { SessionDriverEvent } from "@pi-gui/session-driver";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";

type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];

await test("a prompt on a smaller-context model compacts before the first request", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-preflight-compaction-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "workspace");
  await mkdir(agentDir);
  await mkdir(cwd);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("preflight compaction test must never use the network");
  });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: true, reserveTokens: 4096, keepRecentTokens: 8 },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "preflight-test": {
          baseUrl: "http://127.0.0.1:9/v1",
          api: "openai-completions",
          apiKey: "local-test",
          models: [
            {
              id: "large",
              input: ["text"],
              contextWindow: 64000,
              maxTokens: 2048,
            },
            {
              id: "small",
              input: ["text"],
              contextWindow: 8192,
              maxTokens: 2048,
            },
          ],
        },
      },
    }),
  );
  const calls: { readonly model: string; readonly summary: boolean }[] = [];
  const reply: StreamFunction = (model, context) => {
    const serialized = JSON.stringify(context);
    const summary =
      serialized.includes("conversation to summarize") || serialized.includes("# Conversation");
    calls.push({ model: model.id, summary });
    const stream = createAssistantMessageEventStream();
    const input = summary ? 120 : 7000;
    const message: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: summary ? "Summary of earlier work" : "Done" }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    stream.push({ type: "start", partial: { ...message, content: [] } });
    stream.push({ type: "done", reason: "stop", message });
    return stream;
  };
  const driver = new PiSdkDriver({
    agentDir,
    catalogFilePath: join(root, "catalogs.json"),
    createAgentSessionRuntimeImpl: async (options) => {
      const runtime = await createAgentSessionRuntimeWithNpmFallback({ ...options, tools: [] });
      runtime.session.agent.streamFunction = reply;
      return runtime;
    },
  });
  const snapshot = await driver.createSession(
    { workspaceId: "preflight-workspace", path: cwd },
    { initialModel: { provider: "preflight-test", modelId: "large" } },
  );
  try {
    const events: SessionDriverEvent[] = [];
    const waitCompleted = (action: () => Promise<void>) =>
      new Promise<void>((resolve, reject) => {
        const unsubscribe = driver.subscribe(snapshot.ref, (event) => {
          events.push(event);
          if (event.type === "runCompleted") {
            unsubscribe();
            resolve();
          } else if (event.type === "runFailed") {
            unsubscribe();
            reject(new Error(event.error.message));
          }
        });
        action().catch(reject);
      });
    await waitCompleted(() =>
      driver.sendUserMessage(snapshot.ref, {
        text: "First task " + "previous project detail ".repeat(1000),
      }),
    );
    await waitCompleted(() =>
      driver.sendUserMessage(snapshot.ref, { text: "Follow up on the large model" }),
    );
    await driver.setSessionModel(snapshot.ref, {
      provider: "preflight-test",
      modelId: "small",
    });
    await waitCompleted(() =>
      driver.sendUserMessage(snapshot.ref, { text: "Continue on the smaller model" }),
    );
    const summaryIndex = calls.findIndex((call) => call.summary);
    assert.ok(summaryIndex >= 0, "expected a compaction summary before the second prompt");
    assert.equal(calls.at(-1)?.summary, false, "compaction must finish before the prompt");
    assert.ok(
      summaryIndex < calls.length - 1,
      "compaction must run before the smaller model's prompt request",
    );
    assert.equal(events.filter((event) => event.type === "runFailed").length, 0);
  } finally {
    await driver.closeSession(snapshot.ref);
  }
});
