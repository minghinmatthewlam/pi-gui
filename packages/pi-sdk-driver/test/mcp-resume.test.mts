import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";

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

async function startFixtureServer(): Promise<{
  readonly url: string;
  readonly state: { ready: boolean };
  readonly close: () => Promise<void>;
}> {
  const state = { ready: true };
  const server: Server = createServer((request, response) => {
    if (!state.ready) {
      response.writeHead(503, { "Content-Type": "text/plain" });
      response.end("not ready");
      return;
    }
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      const message = JSON.parse(body || "{}") as {
        id?: number;
        method?: string;
      };
      if (message.method === "initialize") {
        response.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": "fixture-session",
        });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "UnityMCP", version: "1.0.0" },
              instructions: "Unity MCP Editor control for Unity projects.",
            },
          }),
        );
        return;
      }
      if (message.method === "notifications/initialized") {
        response.writeHead(202);
        response.end();
        return;
      }
      if (message.method === "tools/list") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [
                {
                  name: "execute_code",
                  description: "Execute C# code in the Unity Editor.",
                  inputSchema: {
                    type: "object",
                    properties: { code: { type: "string" } },
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      if (message.method === "tools/call") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: "code executed" }] },
          }),
        );
        return;
      }
      if (message.id !== undefined) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }));
        return;
      }
      response.writeHead(202);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server has no port");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    state,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type TestBody = (context: test.TestContext) => void | Promise<void>;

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
  "resuming a session restores MCP tools and tool_search finds unity mcp without a reload",
  { timeout: 90_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pi-gui-mcp-resume-"));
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
          "local-resume": {
            baseUrl: "http://127.0.0.1:9/never-contact",
            apiKey: "LOCAL_TEST_KEY",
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
    const originalFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (!target.startsWith("http://127.0.0.1:")) {
        throw new Error("This test must never use the network");
      }
      return originalFetch(url, init);
    });
    const fixture = await startFixtureServer();
    t.after(() => fixture.close());
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          UnityMCP: {
            url: fixture.url,
            description: "Unity MCP Editor control",
            exposure: "codemode",
          },
        },
      }),
    );

    let runtime!: AgentSessionRuntime;
    let nextToolSearch = false;
    const seenResults: string[] = [];
    const streamFunction: StreamFunction = (model, context) => {
      const stream = createAssistantMessageEventStream();
      if (nextToolSearch) {
        nextToolSearch = false;
        const message = assistantMessage(
          model,
          [
            {
              type: "toolCall",
              id: "search-unity-mcp",
              name: "tool_search",
              arguments: { query: "unity mcp", limit: 8 },
            },
          ],
          "toolUse",
        );
        stream.push({ type: "start", partial: { ...message, content: [] } });
        stream.push({ type: "done", reason: "toolUse", message });
        return stream;
      }
      const lastResult = context.messages.filter((m) => m.role === "toolResult").at(-1);
      if (lastResult) {
        seenResults.push(
          lastResult.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
        );
      }
      const message = assistantMessage(model, [{ type: "text", text: "DONE" }], "stop");
      stream.push({ type: "start", partial: { ...message, content: [] } });
      stream.push({ type: "done", reason: "stop", message });
      return stream;
    };
    const driver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs.json"),
      createAgentSessionRuntimeImpl: async (options) => {
        runtime = await createAgentSessionRuntimeWithNpmFallback(options);
        runtime.session.agent.streamFunction = streamFunction;
        return runtime;
      },
    });
    const workspace = { workspaceId: "mcp-resume-workspace", path: workspacePath };
    const { ref } = await driver.createSession(workspace, {
      initialModel: { provider: "local-resume", modelId: "scripted" },
    });
    t.after(() => driver.closeSession(ref));
    await waitFor(
      () =>
        runtime.session.getAllTools().some((tool) => tool.name === "mcp__UnityMCP__execute_code"),
      "the UnityMCP fixture tool on first open",
    );

    // Resume normally: tool_search finds the MCP tools without any /reload.
    await driver.closeSession(ref);
    await driver.openSession(ref);
    await waitFor(
      () =>
        runtime.session.getAllTools().some((tool) => tool.name === "mcp__UnityMCP__execute_code"),
      "the UnityMCP fixture tool after resume",
    );
    nextToolSearch = true;
    await runtime.session.prompt("Find the unity mcp tools.");
    assert.match(
      seenResults.at(-1) ?? "",
      /mcp__UnityMCP__execute_code/,
      "tool_search finds the MCP tool right after resume",
    );

    // Resume while the MCP server is unreachable: the failed connection must be retried when
    // tool_search runs, not stay dead until a manual /reload or /mcp reconnect.
    await driver.closeSession(ref);
    fixture.state.ready = false;
    await driver.openSession(ref);
    await waitFor(() => Boolean(runtime), "the resumed runtime");
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    assert.equal(
      runtime.session.getAllTools().some((tool) => tool.name.startsWith("mcp__UnityMCP__")),
      false,
      "the server was down while the resumed session connected",
    );
    fixture.state.ready = true;
    seenResults.length = 0;
    nextToolSearch = true;
    await runtime.session.prompt("Find the unity mcp tools after Unity starts.");
    assert.match(
      seenResults.at(-1) ?? "",
      /mcp__UnityMCP__execute_code/,
      "tool_search reconnects a failed MCP server and finds its tools without a reload",
    );
    assert.ok(
      runtime.session.getActiveToolNames().includes("mcp__UnityMCP__execute_code"),
      "the found MCP tool is available for the next call",
    );
  },
);
