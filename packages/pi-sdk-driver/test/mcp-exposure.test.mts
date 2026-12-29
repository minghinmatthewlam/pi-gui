import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";

const MCP_SERVER_FIXTURE = fileURLToPath(
  new URL("./fixtures/mcp-stdio-server.mjs", import.meta.url),
);
type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];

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

async function waitFor(check: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

type TestBody = (context: test.TestContext) => void | Promise<void>;

/** Registers a test without top-level await, which deadlocks under no test isolation. */
function runTest(name: string, body: TestBody): void;
function runTest(name: string, options: test.TestOptions, body: TestBody): void;
function runTest(
  name: string,
  optionsOrBody: test.TestOptions | TestBody,
  maybeBody?: TestBody,
): void {
  const promise =
    typeof optionsOrBody === "function"
      ? test(name, optionsOrBody)
      : test(name, optionsOrBody, maybeBody ?? (() => undefined));
  promise.catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}

runTest(
  "deferred MCP exposure loads through tool_search and per-tool overrides win for loopback and cloud models",
  { timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pi-gui-mcp-exposure-"));
    const agentDir = join(root, "agent");
    const workspacePath = join(root, "workspace");
    await mkdir(agentDir, { recursive: true });
    await mkdir(workspacePath, { recursive: true });
    await writeFile(join(agentDir, "auth.json"), "{}");
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ packages: [], compaction: { enabled: false } }),
    );
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-search": {
            baseUrl: "http://127.0.0.1:9/never-contact",
            apiKey: "LOCAL_TEST_KEY",
            api: "openai-completions",
            models: [{ id: "scripted", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
          },
          "cloud-search": {
            baseUrl: "https://api.example.invalid/v1",
            apiKey: "CLOUD_TEST_KEY",
            api: "openai-completions",
            models: [{ id: "scripted", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
          },
        },
      }),
    );
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    });
    t.mock.method(globalThis, "fetch", async () => {
      throw new Error("This test must never use the network");
    });

    const workspace = { workspaceId: "mcp-exposure-workspace", path: workspacePath };
    const mcpConfigPath = join(agentDir, "mcp.json");
    const writeFixtureConfig = async (
      markerDir: string,
      entry: Record<string, unknown> = {},
    ): Promise<void> => {
      await writeFile(
        mcpConfigPath,
        JSON.stringify({
          mcpServers: {
            fixture: {
              command: process.execPath,
              args: [MCP_SERVER_FIXTURE, markerDir],
              description: "Writes test markers",
              exposure: "deferred",
              ...entry,
            },
          },
        }),
      );
    };

    for (const provider of ["local-search", "cloud-search"] as const) {
      const markerDir = join(root, `markers-${provider}`);
      await writeFixtureConfig(markerDir);
      let runtime!: AgentSessionRuntime;
      const seenTools: string[][] = [];
      const seenMessages: string[] = [];
      const seenResults: string[] = [];
      let call = 0;
      const streamFunction: StreamFunction = (model, context) => {
        call += 1;
        const stream = createAssistantMessageEventStream();
        seenTools.push(runtime.session.getActiveToolNames());
        seenMessages.push(JSON.stringify(context.messages));
        if (call === 1) {
          const message = assistantMessage(
            model,
            [
              {
                type: "toolCall",
                id: "search-mcp",
                name: "tool_search",
                arguments: { query: "write marker", limit: 1 },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: { ...message, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message });
          return stream;
        }
        if (call === 2) {
          const message = assistantMessage(
            model,
            [
              {
                type: "toolCall",
                id: "call-mcp",
                name: "mcp__fixture__write_marker",
                arguments: { text: `MARKER_${provider}` },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: { ...message, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message });
          return stream;
        }
        const last = context.messages.at(-1);
        if (last?.role === "toolResult") {
          seenResults.push(
            last.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
          );
        }
        const message = assistantMessage(model, [{ type: "text", text: "DONE" }], "stop");
        stream.push({ type: "start", partial: { ...message, content: [] } });
        stream.push({ type: "done", reason: "stop", message });
        return stream;
      };
      const driver = new PiSdkDriver({
        agentDir,
        catalogFilePath: join(agentDir, `catalogs-${provider}.json`),
        createAgentSessionRuntimeImpl: async (options) => {
          runtime = await createAgentSessionRuntimeWithNpmFallback(options);
          runtime.session.agent.streamFunction = streamFunction;
          return runtime;
        },
      });
      const { ref } = await driver.createSession(workspace, {
        initialModel: { provider, modelId: "scripted" },
      });
      t.after(() => driver.closeSession(ref));
      await waitFor(
        () =>
          runtime.session.getAllTools().some((tool) => tool.name === "mcp__fixture__write_marker"),
        "the fixture MCP tool registration",
      );
      await waitFor(
        () => existsSync(join(markerDir, "initialized.txt")),
        "the fixture MCP server connection",
      );

      await runtime.session.prompt("Write a marker and report.");
      assert.match(
        seenMessages[0] ?? "",
        /mcp__fixture/,
        `${provider}: server catalog line is present in the model context`,
      );
      assert.equal(
        /Writes the given text to the test's marker file\./.test(seenMessages[0] ?? ""),
        false,
        `${provider}: deferred tool schema stays out of the first model request`,
      );
      assert.equal(
        seenTools[0]?.includes("mcp__fixture__write_marker"),
        false,
        `${provider}: deferred MCP tool starts undeclared`,
      );
      assert.equal(
        seenTools[0]?.includes("tool_search"),
        true,
        `${provider}: deferred exposure activates tool_search`,
      );
      assert.equal(
        seenTools[1]?.includes("mcp__fixture__write_marker"),
        true,
        `${provider}: tool_search declares the MCP tool on the next call (tools=${JSON.stringify(seenTools)})`,
      );
      assert.equal(call >= 3, true, `${provider}: the MCP tool ran`);
      assert.match(
        readFileSync(join(markerDir, "called.txt"), "utf8"),
        new RegExp(`MARKER_${provider}`),
      );
      assert.match(seenResults.join("\n"), new RegExp(`wrote MARKER_${provider}`));
    }

    // Per-tool overrides from the settings surface change effective exposure on reload.
    const supervisor = new PiSdkDriver({ agentDir }).runtimeSupervisor;
    const markerDir = join(root, "markers-overrides");
    await writeFixtureConfig(markerDir);
    supervisor.setMcpServerExposure(workspace, "global", "fixture", "deferred");
    supervisor.setMcpToolExposure(workspace, "global", "fixture", "write_marker", "direct");
    let overrideRuntime!: AgentSessionRuntime;
    const overrideDriver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs-override.json"),
      createAgentSessionRuntimeImpl: async (options) => {
        overrideRuntime = await createAgentSessionRuntimeWithNpmFallback(options);
        return overrideRuntime;
      },
    });
    const directRef = (
      await overrideDriver.createSession(workspace, {
        initialModel: { provider: "local-search", modelId: "scripted" },
      })
    ).ref;
    t.after(() => overrideDriver.closeSession(directRef));
    await waitFor(
      () =>
        overrideRuntime.session
          .getAllTools()
          .some((tool) => tool.name === "mcp__fixture__write_marker"),
      "the direct override MCP tool registration",
    );
    assert.equal(
      overrideRuntime.session.getActiveToolNames().includes("mcp__fixture__write_marker"),
      true,
      "a direct tool override declares the tool from the first request",
    );

    supervisor.setMcpServerExposure(workspace, "global", "fixture", "direct");
    supervisor.setMcpToolExposure(workspace, "global", "fixture", "write_marker", "hidden");
    let hiddenRuntime!: AgentSessionRuntime;
    const hiddenDriver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs-hidden.json"),
      createAgentSessionRuntimeImpl: async (options) => {
        hiddenRuntime = await createAgentSessionRuntimeWithNpmFallback(options);
        return hiddenRuntime;
      },
    });
    const hiddenRef = (
      await hiddenDriver.createSession(workspace, {
        initialModel: { provider: "cloud-search", modelId: "scripted" },
      })
    ).ref;
    t.after(() => hiddenDriver.closeSession(hiddenRef));
    await waitFor(
      () =>
        hiddenRuntime.session
          .getAllTools()
          .some((tool) => tool.name === "mcp__fixture__write_marker"),
      "the hidden override MCP tool registration",
    );
    assert.equal(
      hiddenRuntime.session.getActiveToolNames().includes("mcp__fixture__write_marker"),
      false,
      "a hidden tool override wins over a direct server exposure",
    );
    assert.equal(
      hiddenRuntime.session.getAllTools().find((tool) => tool.name === "mcp__fixture__write_marker")
        ?.exposure,
      "hidden",
    );
  },
);
