import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateComposerSuggestion } from "../dist/composer-suggestion-generator.js";

await test("composer suggestion is bounded, tool-free, redacted and reports usage", async () => {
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
        'data: {"id":"hint","object":"chat.completion.chunk","created":1,"model":"hint","choices":[{"index":0,"delta":{"content":"Suggestion: \\"Запусти проверки и покажи результат. Убедись, что все тесты проходят.\\""},"finish_reason":null}]}\n\ndata: {"id":"hint","object":"chat.completion.chunk","created":1,"model":"hint","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":321,"completion_tokens":12,"total_tokens":333}}\n\ndata: [DONE]\n\n',
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-composer-suggestion-"));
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
                id: "hint",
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
    const tailMarker = "TAIL_MARKER_SHOULD_NOT_APPEAR";
    const result = await generateComposerSuggestion(
      { workspaceId: agentDir, path: agentDir },
      {
        context: `User: Исправь тест.\nAssistant: Тест падает.\n${syntheticToken} ${"detail ".repeat(1000)} ${tailMarker}`,
        language: "ru",
        model: { provider: "local", modelId: "hint" },
      },
      { agentDir },
    );
    assert.equal(
      result?.text,
      "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
    );
    assert.equal(result?.usage?.output, 12);
    assert.equal(result?.usage?.total, 333);
    assert.ok((result?.usage?.input ?? 0) > 0);
    assert.equal(requests.length, 1);
    const request = requests[0]!;
    assert.equal(request.model, "hint");
    assert.ok(Number(request.max_tokens ?? request.max_completion_tokens) <= 1024);
    assert.ok(!request.tools || (Array.isArray(request.tools) && request.tools.length === 0));
    assert.equal(request.reasoning_effort, "off");
    const serialized = JSON.stringify(request);
    assert.equal(serialized.includes(syntheticToken), false);
    assert.equal(serialized.includes(tailMarker), false);
    assert.ok(serialized.includes("Исправь тест."));
    assert.ok(serialized.includes("two short sentences"));
    assert.ok(serialized.includes("how to verify it"));
    assert.ok(serialized.length < 5000);

    const empty = await generateComposerSuggestion(
      { workspaceId: agentDir, path: agentDir },
      { context: "   ", model: { provider: "local", modelId: "hint" } },
      { agentDir },
    );
    assert.equal(empty, null);
    assert.equal(requests.length, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});

function sendHintCompletion(
  response: import("node:http").ServerResponse,
  content: string,
  finishReason: "stop" | "length",
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
): void {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunks: string[] = [];
  if (content) {
    chunks.push(
      `data: ${JSON.stringify({
        id: "hint",
        object: "chat.completion.chunk",
        created: 1,
        model: "hint",
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
      })}`,
    );
  }
  chunks.push(
    `data: ${JSON.stringify({
      id: "hint",
      object: "chat.completion.chunk",
      created: 1,
      model: "hint",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage,
    })}`,
  );
  chunks.push("data: [DONE]");
  response.end(`${chunks.join("\n\n")}\n\n`);
}

async function writeHintAgentDir(port: number): Promise<string> {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-composer-suggestion-retry-"));
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        local: {
          api: "openai-completions",
          apiKey: "local",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          models: [
            {
              id: "hint",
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
  return agentDir;
}

await test("composer suggestion retries a reasoning-truncated reply with a larger budget", async () => {
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      if (requests.length === 1) {
        sendHintCompletion(response, "", "length", {
          prompt_tokens: 100,
          completion_tokens: 1024,
          total_tokens: 1124,
        });
      } else {
        sendHintCompletion(
          response,
          "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
          "stop",
          {
            prompt_tokens: 120,
            completion_tokens: 12,
            total_tokens: 132,
          },
        );
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const agentDir = await writeHintAgentDir(address.port);
    const result = await generateComposerSuggestion(
      { workspaceId: agentDir, path: agentDir },
      {
        context: "User: Исправь тест.\nAssistant: Тест падает.",
        language: "ru",
        model: { provider: "local", modelId: "hint" },
      },
      { agentDir },
    );
    assert.equal(
      result?.text,
      "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
    );
    assert.equal(requests.length, 2);
    assert.equal(Number(requests[1]?.max_tokens ?? requests[1]?.max_completion_tokens), 2048);
    assert.equal(result?.usage?.total, 1256);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});

await test("composer suggestion retries generic acknowledgements and rejects a repeated one", async () => {
  const requests: Record<string, unknown>[] = [];
  const replies = [
    "Ок,",
    "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
    "Ок,",
    "Ок,",
    "Проверь состояние проекта PIGUI и предложи следующие шаги",
    "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
  ];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      sendHintCompletion(response, replies[requests.length - 1] ?? "Ок,", "stop", {
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const agentDir = await writeHintAgentDir(address.port);
    const workspace = { workspaceId: agentDir, path: agentDir };
    const options = {
      context: "User: Исправь тест.\nAssistant: Тест падает.",
      language: "ru" as const,
      model: { provider: "local", modelId: "hint" },
    };
    const result = await generateComposerSuggestion(workspace, options, { agentDir });
    assert.equal(
      result?.text,
      "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
    );
    assert.equal(requests.length, 2);
    assert.ok(JSON.stringify(requests[1]).includes("too generic"));
    assert.ok(JSON.stringify(requests[1]).includes("two short sentences"));
    assert.equal(result?.usage?.total, 220);

    const repeated = await generateComposerSuggestion(workspace, options, { agentDir });
    assert.equal(repeated, null);
    assert.equal(requests.length, 4);

    const meta = await generateComposerSuggestion(workspace, options, { agentDir });
    assert.equal(
      meta?.text,
      "Запусти проверки и покажи результат. Убедись, что все тесты проходят.",
    );
    assert.equal(requests.length, 6);
    assert.ok(JSON.stringify(requests[5]).includes("too generic"));
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});

await test("composer suggestion keeps two short sentences up to 400 characters and truncates longer replies", async () => {
  const longerSuggestion =
    "Поправь парсинг пустых строк в composer-suggestion-generator.ts и сохрани ограничение длины ответа. После правки добавь регрессионный тест на пустой ввод и прогони composer-suggestion-generator.test.mts, чтобы убедиться, что все проверки проходят.";
  const oversizedSuggestion = `Поправь ${"очень длинное описание действия ".repeat(20)}и проверь результат. Убедись, что все тесты проходят.`;
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      sendHintCompletion(
        response,
        requests.length === 1 ? longerSuggestion : oversizedSuggestion,
        "stop",
        { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const agentDir = await writeHintAgentDir(address.port);
    const workspace = { workspaceId: agentDir, path: agentDir };
    const options = {
      context: "User: Исправь парсинг.\nAssistant: Пустая строка ломает парсинг.",
      language: "ru" as const,
      model: { provider: "local", modelId: "hint" },
    };
    assert.ok(longerSuggestion.length > 240 && longerSuggestion.length <= 400);
    const kept = await generateComposerSuggestion(workspace, options, { agentDir });
    assert.equal(kept?.text, longerSuggestion);
    assert.ok(oversizedSuggestion.length > 400);
    const bounded = await generateComposerSuggestion(workspace, options, { agentDir });
    assert.ok(bounded?.text.endsWith("..."));
    assert.ok((bounded?.text.length ?? 0) <= 400);
    assert.ok((bounded?.text.length ?? 0) > 390);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});
