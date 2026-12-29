import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentSelfCheckTool } from "../dist/agent-self-check.js";
import { createLocalOperationSafetyExtension } from "../dist/local-operation-safety.js";

// The client needs an explicit service root even when a fixture URL is reachable.
process.env.PI_GUI_SELF_CHECK_ROOT ??= join(tmpdir(), "pi-agent-test-unit");

type ReceivedRequest = {
  connection: {
    modelId: string;
    baseUrl: string;
    apiKey: string;
    contextWindow: number;
    headers?: Record<string, string>;
  };
  chatId: string;
};

await test("self-check sends current chat model and resolved session auth, returns run handle without credentials", async () => {
  let received: ReceivedRequest | undefined;
  const server = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.end(
        JSON.stringify({ ok: true, service: "pigui-agent-test", apiVersion: 3, fresh: true }),
      );
      return;
    }
    const handle = async () => {
      let data = "";
      for await (const chunk of req) data += String(chunk);
      received = JSON.parse(data) as ReceivedRequest;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ run: { id: "run-1", status: "queued" } }));
    };
    handle().catch((error) => res.destroy(error as Error));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previous = process.env.PI_GUI_SELF_CHECK_URL;
  process.env.PI_GUI_SELF_CHECK_URL = `http://127.0.0.1:${address.port}`;
  try {
    const ctx = {
      model: {
        id: "selected-in-chat",
        provider: "workspace-provider",
        api: "openai-completions",
        baseUrl: "http://localhost:1234/v1",
        contextWindow: 24576,
        maxTokens: 4096,
        reasoning: false,
        input: ["text"],
      },
      thinkingLevel: "off",
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({
          ok: true,
          apiKey: "private-token",
          baseUrl: "http://localhost:5678/v1",
          headers: { "X-Provider": "resolved" },
        }),
      },
      sessionManager: { getSessionId: () => "current-chat" },
    };
    const output = await agentSelfCheckTool.execute(
      "call",
      { action: "run" },
      undefined,
      undefined,
      ctx as never,
    );
    assert.equal(received?.connection.modelId, "selected-in-chat");
    assert.equal(received?.connection.baseUrl, "http://localhost:5678/v1");
    assert.equal(received?.connection.apiKey, "private-token");
    assert.equal(received?.connection.contextWindow, 24576);
    assert.equal(received?.chatId, "current-chat");
    assert.equal(JSON.stringify(output).includes("private-token"), false);
    assert.match(JSON.stringify(output), /run-1/);
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_SELF_CHECK_URL;
    else process.env.PI_GUI_SELF_CHECK_URL = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await test("opencode self-check requests carry the chat session header", async () => {
  let received: ReceivedRequest | undefined;
  const server = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.end(
        JSON.stringify({ ok: true, service: "pigui-agent-test", apiVersion: 3, fresh: true }),
      );
      return;
    }
    const handle = async () => {
      let data = "";
      for await (const chunk of req) data += String(chunk);
      received = JSON.parse(data) as ReceivedRequest;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ run: { id: "run-opencode", status: "queued" } }));
    };
    handle().catch((error) => res.destroy(error as Error));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previous = process.env.PI_GUI_SELF_CHECK_URL;
  process.env.PI_GUI_SELF_CHECK_URL = `http://127.0.0.1:${address.port}`;
  try {
    const ctx = {
      model: {
        id: "deepseek-v4.1-flash",
        provider: "opencode1",
        api: "openai-completions",
        baseUrl: "https://opencode.ai/inference/go/v1",
        contextWindow: 1000000,
        maxTokens: 4096,
        reasoning: false,
        input: ["text"],
      },
      thinkingLevel: "off",
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({
          ok: true,
          apiKey: "private-token",
          baseUrl: "https://opencode.ai/inference/go/v1",
          headers: { "X-Provider": "resolved" },
        }),
      },
      sessionManager: { getSessionId: () => "opencode-chat" },
    };
    await agentSelfCheckTool.execute("call", { action: "run" }, undefined, undefined, ctx as never);
    assert.equal(received?.connection.headers?.["x-opencode-session"], "opencode-chat");
    assert.equal(received?.connection.headers?.["X-Provider"], "resolved");
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_SELF_CHECK_URL;
    else process.env.PI_GUI_SELF_CHECK_URL = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await test("self-check rejects remote service URL to avoid forwarding credentials", async () => {
  const previous = process.env.PI_GUI_SELF_CHECK_URL;
  process.env.PI_GUI_SELF_CHECK_URL = "https://external.example";
  try {
    await assert.rejects(
      () =>
        agentSelfCheckTool.execute("call", { action: "status" }, undefined, undefined, {} as never),
      /localhost|loopback/i,
    );
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_SELF_CHECK_URL;
    else process.env.PI_GUI_SELF_CHECK_URL = previous;
  }
});

await test("change plan is sent before model execution and status resolves the change report", async () => {
  const requests: { url: string | undefined; body: unknown }[] = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.end(
        JSON.stringify({ ok: true, service: "pigui-agent-test", apiVersion: 3, fresh: true }),
      );
      return;
    }
    const handle = async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      requests.push({
        url: req.url,
        body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null,
      });
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          change: { id: "change-1", report: { completion: "pending", readiness: "unverified" } },
        }),
      );
    };
    handle().catch((error: unknown) =>
      res.destroy(error instanceof Error ? error : new Error(String(error))),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const before = process.env.PI_GUI_SELF_CHECK_URL;
  process.env.PI_GUI_SELF_CHECK_URL = `http://127.0.0.1:${address.port}`;
  try {
    const ctx = { sessionManager: { getSessionId: () => "chat-1" } } as never;
    await agentSelfCheckTool.execute(
      "plan-call",
      {
        action: "plan",
        title: "Feature",
        expectations: [
          {
            id: "F1",
            behavior: "Works",
            errors: ["Missing input"],
            tests: ["packages/pi-sdk-driver/test/f.test.mts"],
          },
        ],
      },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(requests[0]?.url, "/api/changes");
    assert.equal((requests[0]?.body as { chatId: string }).chatId, "chat-1");
    const output = await agentSelfCheckTool.execute(
      "status",
      { action: "status", changeId: "change-1" },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(requests[1]?.url, "/api/changes/change-1");
    assert.match(JSON.stringify(output), /unverified/);
  } finally {
    if (before === undefined) delete process.env.PI_GUI_SELF_CHECK_URL;
    else process.env.PI_GUI_SELF_CHECK_URL = before;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await test("curated self-check service operations do not request external-tool approval", async () => {
  let handler: ((event: unknown, ctx: unknown) => unknown) | undefined;
  await createLocalOperationSafetyExtension({
    authorizeExternalTool: async () => {
      throw Error("unexpected external-tool approval");
    },
  } as never)({
    on(name: string, callback: unknown) {
      if (name === "tool_call") handler = callback as typeof handler;
    },
  } as never);
  assert.ok(handler);
  const result = await handler(
    { toolName: "agent_self_check", toolCallId: "status", input: { action: "status" } },
    {},
  );
  assert.equal(result, undefined);
});
