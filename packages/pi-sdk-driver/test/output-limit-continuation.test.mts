import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { JsonCatalogStore } from "@pi-gui/catalogs/node";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";
import {
  OUTPUT_LIMIT_CONTINUATION_TYPE,
  outputLimitContinuationExtension,
} from "../dist/output-limit-continuation.js";

interface Result {
  continue?: boolean;
  entries?: Array<{
    type?: string;
    customType?: string;
    display?: boolean;
    content?: string;
  }>;
}
type Handler = (event: unknown) => Result | void | Promise<Result | void>;

async function setup() {
  const hooks = new Map<string, Handler>();
  await outputLimitContinuationExtension({
    on: (name: string, handler: Handler) => {
      hooks.set(name, handler);
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  const end = (stopReason: string) =>
    hooks.get("agent_end")!({
      messages: [{ role: "assistant", stopReason, content: [] }],
    });
  const settle = (event: unknown = { outcome: "completed", context: { canContinue: false } }) =>
    hooks.get("agent_before_settle")!(event);
  const settled = () => hooks.get("agent_settled")!({ aborted: false });
  return { hooks, end, settle, settled };
}

await test("continues a response truncated by the output token limit", async () => {
  const h = await setup();
  await h.end("length");
  const result = (await h.settle()) as Result | undefined;
  assert.equal(result?.continue, true);
  const entry = result?.entries?.[0];
  assert.equal(entry?.type, "custom_message");
  assert.equal(entry?.customType, OUTPUT_LIMIT_CONTINUATION_TYPE);
  assert.equal(entry?.display, false);
  assert.match(entry?.content ?? "", /output token limit/i);
});

await test("bounds automatic continuations and resets after settlement", async () => {
  const h = await setup();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await h.end("length");
    const result = (await h.settle()) as Result | undefined;
    assert.equal(result?.continue, true, `continuation ${attempt + 1} should run`);
  }
  await h.end("length");
  assert.equal(await h.settle(), undefined);
  await h.settled();
  await h.end("length");
  const afterSettle = (await h.settle()) as Result | undefined;
  assert.equal(afterSettle?.continue, true);
});

await test("leaves completed, aborted, and tool-use runs untouched", async () => {
  const h = await setup();
  for (const stopReason of ["stop", "aborted", "error", "toolUse"]) {
    await h.end(stopReason);
    assert.equal(await h.settle(), undefined, stopReason);
  }
  await h.end("length");
  assert.equal(await h.settle({ outcome: "aborted", context: { canContinue: true } }), undefined);
});

type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];

function assistantStream(
  model: Parameters<StreamFunction>[0],
  text: string,
  stopReason: "length" | "stop",
) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: text ? [{ type: "text", text }] : [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
  stream.push({ type: "start", partial: { ...message, content: [] } });
  if (text) stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
  stream.push({ type: "done", reason: stopReason, message });
  return stream;
}

async function runtimeFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "pi-output-limit-"));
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
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      compaction: { enabled: false },
      cacheWarming: "off",
      retry: { enabled: false },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "limit-test": {
          baseUrl: "http://127.0.0.1:9/never-contact",
          apiKey: "LOCAL_TEST_CANARY",
          api: "openai-completions",
          models: [{ id: "scripted", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
        },
      },
    }),
  );
  let requests = 0;
  const streamFunction: StreamFunction = (model) => {
    requests += 1;
    return requests === 1
      ? assistantStream(model, "", "length")
      : assistantStream(model, "Recovered answer", "stop");
  };
  const driver = new PiSdkDriver({
    agentDir,
    catalogStorage: new JsonCatalogStore({ catalogFilePath: join(root, "catalogs.json") }),
    createAgentSessionRuntimeImpl: async (options) => {
      const runtime = await createAgentSessionRuntimeWithNpmFallback({
        ...options,
        tools: [],
      });
      runtime.session.agent.streamFunction = streamFunction;
      return runtime;
    },
  });
  const { workspace } = await driver.syncWorkspace(cwd, "Limit");
  const snapshot = await driver.createSession(workspace, {
    initialModel: { provider: "limit-test", modelId: "scripted" },
  });
  const ref = snapshot.ref;
  t.after(() => driver.closeSession(ref));
  return { driver, ref, requests: () => requests };
}

await test("auto-continues inside the real Pi runtime and completes once", async (t) => {
  const h = await runtimeFixture(t);
  const events: Array<{ type?: string }> = [];
  const settled = new Promise<void>((resolve, reject) => {
    h.driver.subscribe(h.ref, (event) => {
      events.push(event);
      if (event.type === "runCompleted") resolve();
      if (event.type === "runFailed") reject(new Error("unexpected run failure"));
    });
  });
  await h.driver.sendUserMessage(h.ref, { text: "Answer the request" });
  await settled;
  assert.equal(h.requests(), 2);
  assert.equal(events.filter((event) => event.type === "runCompleted").length, 1);
  assert.equal(events.filter((event) => event.type === "runFailed").length, 0);
});
