import nodeTest from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SUBAGENT_SETTINGS, type SubagentSettings } from "@pi-gui/session-driver";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";
import { clampSubagentMaxParallel, resolveSubagentTarget } from "../dist/subagent-settings.js";

type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];

type TestBody = (context: nodeTest.TestContext) => void | Promise<void>;

/** Registers a test without top-level await, which deadlocks under no test isolation. */
function runTest(name: string, body: TestBody): void;
function runTest(name: string, options: nodeTest.TestOptions, body: TestBody): void;
function runTest(
  name: string,
  optionsOrBody: nodeTest.TestOptions | TestBody,
  maybeBody?: TestBody,
): void {
  const promise =
    typeof optionsOrBody === "function"
      ? nodeTest(name, optionsOrBody)
      : nodeTest(name, optionsOrBody, maybeBody ?? (() => undefined));
  promise.catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}

function assistantMessage(
  model: Parameters<StreamFunction>[0],
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
  return {
    role: "assistant",
    content,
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
}

runTest("subagent target resolves inherit, default and explicit loopback/cloud selections", () => {
  const parent = {
    model: { provider: "cloud-parent", modelId: "cloud-model" },
    thinkingLevel: "low",
  };
  assert.deepEqual(
    resolveSubagentTarget(
      {
        ...DEFAULT_SUBAGENT_SETTINGS,
        modelMode: "model",
        provider: "strata",
        modelId: "qwen4-35b-a3b-ud-q6_k_xl",
        effort: "high",
      },
      parent,
    ),
    {
      model: { provider: "strata", modelId: "qwen4-35b-a3b-ud-q6_k_xl" },
      thinkingLevel: "high",
    },
  );
  assert.deepEqual(
    resolveSubagentTarget(
      {
        ...DEFAULT_SUBAGENT_SETTINGS,
        modelMode: "model",
        provider: "cloud-parent",
        modelId: "cloud-model",
        effort: "medium",
      },
      { model: { provider: "strata", modelId: "local-model" }, thinkingLevel: "high" },
    ),
    {
      model: { provider: "cloud-parent", modelId: "cloud-model" },
      thinkingLevel: "medium",
    },
  );
  assert.deepEqual(
    resolveSubagentTarget(
      { ...DEFAULT_SUBAGENT_SETTINGS, modelMode: "inherit", effort: "inherit" },
      parent,
    ),
    { model: parent.model, thinkingLevel: "low" },
  );
  assert.deepEqual(
    resolveSubagentTarget(
      { ...DEFAULT_SUBAGENT_SETTINGS, modelMode: "default", effort: "default" },
      parent,
    ),
    {},
  );
  assert.deepEqual(clampSubagentMaxParallel(undefined), 1);
  assert.deepEqual(clampSubagentMaxParallel(99), 8);
  assert.deepEqual(clampSubagentMaxParallel(0), 1);
  assert.deepEqual(clampSubagentMaxParallel(3), 3);
});

runTest(
  "parallel subagent slots enforce the configured limit and release idempotently",
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pi-gui-subagent-slots-"));
    const agentDir = join(root, "agent");
    await mkdir(agentDir, { recursive: true });
    const workspace = { workspaceId: "ws", path: join(root, "workspace") };
    await mkdir(workspace.path, { recursive: true });
    const driver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs.json"),
      getSubagentSettings: () => ({ ...DEFAULT_SUBAGENT_SETTINGS, maxParallel: 2 }),
    });
    const first = driver.tryAcquireSubagentSlot(workspace);
    const second = driver.tryAcquireSubagentSlot(workspace);
    assert.ok(first);
    assert.ok(second);
    assert.equal(driver.tryAcquireSubagentSlot(workspace), undefined);
    first();
    first();
    const third = driver.tryAcquireSubagentSlot(workspace);
    assert.ok(third, "releasing a slot allows another subagent to start");
    third();
    second();
    const fourth = driver.tryAcquireSubagentSlot(workspace);
    assert.ok(fourth, "released slots are reusable");
    fourth();
    t.after(() => Promise.resolve());
  },
);

async function prepareSubagentAgent(prefix: string): Promise<{
  agentDir: string;
  workspacePath: string;
}> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const agentDir = join(root, "agent");
  const workspacePath = join(root, "workspace");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workspacePath, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      compaction: { enabled: false },
      defaultProvider: "cloud-parent",
      defaultModel: "cloud",
      enabledModels: ["cloud-parent/*", "local-sub/*"],
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "local-sub": {
          baseUrl: "http://127.0.0.1:9/never-contact",
          apiKey: "LOCAL_TEST_KEY",
          api: "openai-completions",
          models: [
            {
              id: "qwen",
              input: ["text"],
              reasoning: true,
              contextWindow: 32000,
              maxTokens: 2048,
              compat: { supportsReasoningEffort: true },
            },
          ],
        },
        "cloud-parent": {
          baseUrl: "https://api.example.invalid/v1",
          apiKey: "CLOUD_TEST_KEY",
          api: "openai-completions",
          models: [
            {
              id: "cloud",
              input: ["text"],
              reasoning: true,
              contextWindow: 32000,
              maxTokens: 2048,
              compat: { supportsReasoningEffort: true },
            },
          ],
        },
      },
    }),
  );
  return { agentDir, workspacePath };
}

async function runResearchCase(options: {
  subagentSettings: SubagentSettings;
  parentProvider: "local-sub" | "cloud-parent";
  parentModel: string;
  parentThinking: "low" | "medium" | "high";
}): Promise<{
  nestedRuns: Array<{
    provider: string | undefined;
    modelId: string | undefined;
    thinkingLevel: string;
  }>;
}> {
  const { agentDir, workspacePath } = await prepareSubagentAgent("pi-gui-subagent-research-");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    let parentRuntime: AgentSessionRuntime | undefined;
    let nestedRuntime: AgentSessionRuntime | undefined;
    const nestedRuns: Array<{
      provider: string | undefined;
      modelId: string | undefined;
      thinkingLevel: string;
    }> = [];
    let parentCalls = 0;
    const nestedStream: StreamFunction = (model) => {
      const stream = createAssistantMessageEventStream();
      nestedRuns.push({
        provider: nestedRuntime?.session.model?.provider,
        modelId: nestedRuntime?.session.model?.id,
        thinkingLevel: nestedRuntime?.session.thinkingLevel ?? "unknown",
      });
      const message = assistantMessage(model, [{ type: "text", text: "Research report." }], "stop");
      stream.push({ type: "start", partial: { ...message, content: [] } });
      stream.push({ type: "done", reason: "stop", message });
      return stream;
    };
    const parentStream: StreamFunction = (model) => {
      parentCalls += 1;
      const stream = createAssistantMessageEventStream();
      if (parentCalls === 1) {
        const message = assistantMessage(
          model,
          [
            {
              type: "toolCall",
              id: "research-call",
              name: "delegate_research",
              arguments: { task: "Where is the store?" },
            },
          ],
          "toolUse",
        );
        stream.push({ type: "start", partial: { ...message, content: [] } });
        stream.push({ type: "done", reason: "toolUse", message });
        return stream;
      }
      const message = assistantMessage(model, [{ type: "text", text: "DONE" }], "stop");
      stream.push({ type: "start", partial: { ...message, content: [] } });
      stream.push({ type: "done", reason: "stop", message });
      return stream;
    };
    const driver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs.json"),
      getSubagentSettings: () => options.subagentSettings,
      createAgentSessionRuntimeImpl: async (createOptions) => {
        const runtime = await createAgentSessionRuntimeWithNpmFallback(createOptions);
        if (!parentRuntime) {
          parentRuntime = runtime;
          runtime.session.agent.streamFunction = parentStream;
        } else {
          nestedRuntime = runtime;
          runtime.session.agent.streamFunction = nestedStream;
        }
        return runtime;
      },
    });
    const { ref } = await driver.createSession(
      { workspaceId: "research-ws", path: workspacePath },
      {
        initialModel: { provider: options.parentProvider, modelId: options.parentModel },
        initialThinkingLevel: options.parentThinking,
        extensionFlagValues: { "research-delegate": true },
      },
    );
    try {
      await parentRuntime!.session.prompt("Delegate the research.");
    } finally {
      await driver.closeSession(ref).catch(() => undefined);
    }
    return { nestedRuns };
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
}

runTest("createSession persists initial model and effort across close and reopen", async () => {
  const { agentDir, workspacePath } = await prepareSubagentAgent("pi-gui-subagent-reopen-");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const driver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs.json"),
    });
    const workspace = { workspaceId: "reopen-ws", path: workspacePath };
    const created = await driver.createSession(workspace, {
      title: "Subagent reopen",
      initialModel: { provider: "local-sub", modelId: "qwen" },
      initialThinkingLevel: "high",
    });
    assert.deepEqual(created.config, {
      provider: "local-sub",
      modelId: "qwen",
      thinkingLevel: "high",
    });
    await driver.closeSession(created.ref);
    const reopened = await driver.openSession(created.ref);
    assert.deepEqual(reopened.config, {
      provider: "local-sub",
      modelId: "qwen",
      thinkingLevel: "high",
    });
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
});

runTest(
  "delegate_research applies configured local and cloud models and effort, with safe fallback",
  { timeout: 30_000 },
  async () => {
    const localForCloudParent = await runResearchCase({
      subagentSettings: {
        ...DEFAULT_SUBAGENT_SETTINGS,
        modelMode: "model",
        provider: "local-sub",
        modelId: "qwen",
        effort: "high",
      },
      parentProvider: "cloud-parent",
      parentModel: "cloud",
      parentThinking: "low",
    });
    assert.equal(localForCloudParent.nestedRuns.length, 1);
    assert.deepEqual(localForCloudParent.nestedRuns[0], {
      provider: "local-sub",
      modelId: "qwen",
      thinkingLevel: "high",
    });

    const cloudForLocalParent = await runResearchCase({
      subagentSettings: {
        ...DEFAULT_SUBAGENT_SETTINGS,
        modelMode: "model",
        provider: "cloud-parent",
        modelId: "cloud",
        effort: "medium",
      },
      parentProvider: "local-sub",
      parentModel: "qwen",
      parentThinking: "high",
    });
    assert.deepEqual(cloudForLocalParent.nestedRuns[0], {
      provider: "cloud-parent",
      modelId: "cloud",
      thinkingLevel: "medium",
    });

    const inherited = await runResearchCase({
      subagentSettings: {
        ...DEFAULT_SUBAGENT_SETTINGS,
        modelMode: "inherit",
        effort: "inherit",
      },
      parentProvider: "cloud-parent",
      parentModel: "cloud",
      parentThinking: "high",
    });
    assert.deepEqual(inherited.nestedRuns[0], {
      provider: "cloud-parent",
      modelId: "cloud",
      thinkingLevel: "high",
    });

    const fallback = await runResearchCase({
      subagentSettings: {
        ...DEFAULT_SUBAGENT_SETTINGS,
        modelMode: "model",
        provider: "missing-provider",
        modelId: "missing-model",
        effort: "default",
      },
      parentProvider: "cloud-parent",
      parentModel: "cloud",
      parentThinking: "medium",
    });
    assert.equal(fallback.nestedRuns.length, 1);
    assert.equal(fallback.nestedRuns[0]?.provider, "cloud-parent");
    assert.equal(fallback.nestedRuns[0]?.modelId, "cloud");
  },
);
