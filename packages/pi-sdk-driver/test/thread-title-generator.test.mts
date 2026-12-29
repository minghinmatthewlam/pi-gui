import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateThreadTitle } from "../dist/thread-title-generator.js";

await test("local title generation is bounded, tool-free and does not inherit reasoning", async () => {
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(
        'data: {"id":"title","object":"chat.completion.chunk","created":1,"model":"title","choices":[{"index":0,"delta":{"content":"Исправить дубликаты чатов"},"finish_reason":null}]}\n\ndata: {"id":"title","object":"chat.completion.chunk","created":1,"model":"title","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":8,"total_tokens":108}}\n\ndata: [DONE]\n\n',
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-title-budget-"));
    await writeFile(join(agentDir, "auth.json"), "{}");
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          local: {
            api: "openai-completions",
            apiKey: "local",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [
              {
                id: "title",
                contextWindow: 8192,
                maxTokens: 4096,
                reasoning: true,
                thinkingLevelMap: { off: "off", high: "high" },
                compat: { supportsReasoningEffort: true },
              },
            ],
          },
        },
      }),
    );
    const syntheticToken = "ghp_" + "b".repeat(36);
    const prompt = "Исправь дублирование чатов. " + syntheticToken + " " + "detail ".repeat(1000);
    const title = await generateThreadTitle(
      { workspaceId: agentDir, path: agentDir },
      { prompt, model: { provider: "local", modelId: "title" }, thinkingLevel: "high" },
      { agentDir },
    );
    assert.equal(title, "Исправить дубликаты чатов");
    assert.equal(requests.length, 1);
    const request = requests[0]!;
    assert.ok(Number(request.max_tokens ?? request.max_completion_tokens) <= 48);
    assert.ok(!request.tools || (Array.isArray(request.tools) && request.tools.length === 0));
    assert.ok(JSON.stringify(request.messages).length < 1600);
    assert.ok(!JSON.stringify(request).includes('"reasoning_effort":"high"'));
    assert.equal(request.reasoning_effort, "off");
    assert.equal(JSON.stringify(request).includes(syntheticToken), false);
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          local: {
            api: "openai-completions",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [{ id: "title", contextWindow: 8192, maxTokens: 4096 }],
          },
        },
      }),
    );
    const withoutKey = await generateThreadTitle(
      { workspaceId: agentDir, path: agentDir },
      { prompt: "Исправь дубликаты чатов", model: { provider: "local", modelId: "title" } },
      { agentDir },
    );
    assert.equal(withoutKey, "Исправить дубликаты чатов");
    assert.equal(requests.length, 2);
    assert.ok(Number(requests[1]!.max_tokens ?? requests[1]!.max_completion_tokens) <= 48);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});
