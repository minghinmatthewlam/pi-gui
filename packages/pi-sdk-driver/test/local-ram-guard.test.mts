import assert from "node:assert/strict";
import test from "node:test";

await test("memory recovery reduces context and keeps the reply budget practical", async () => {
  const { recoveryWindow } = await import("../dist/local-ram-guard.js");
  assert.equal(recoveryWindow(32000, 4096), 16000);
  assert.equal(recoveryWindow(8192, 4096), undefined);
});

await test("an impossible recovery window does not unload the running model", async () => {
  const { withLocalRamGuard } = await import("../dist/local-ram-guard.js");
  const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
  const { createServer } = await import("node:http");
  const gib = 1024 ** 3;
  const lifecycle: string[] = [];
  const server = createServer((request, response) => {
    lifecycle.push(request.url ?? "");
    request.resume().on("end", () => {
      response.setHeader("Content-Type", "application/json");
      if (request.url?.endsWith("/models")) {
        response.end(
          JSON.stringify({
            models: [
              {
                key: "mock",
                loaded_instances: [{ id: "mock", config: { context_length: 8192, parallel: 1 } }],
              },
            ],
          }),
        );
      } else {
        response.end("{}");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const model = {
      id: "mock",
      name: "mock",
      provider: "lmstudio",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      input: ["text"],
      reasoning: false,
      contextWindow: 8192,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    } as const;
    const guard = withLocalRamGuard(
      () => {
        const stream = createAssistantMessageEventStream();
        stream.end({
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          timestamp: Date.now(),
          stopReason: "stop",
          content: [{ type: "text", text: "partial" }],
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        });
        return stream;
      },
      {
        limitGiB: () => 1,
        sample: () => ({
          processBytes: 2 * gib,
          availableBytes: 16 * gib,
          totalBytes: 32 * gib,
        }),
      },
      () => undefined,
      () => undefined,
    );
    const stream = await guard(
      { ...model, input: [...model.input] },
      { messages: [{ role: "user", content: "go", timestamp: 1 }] },
    );
    const answer = await stream.result();
    assert.equal(answer.stopReason, "error");
    assert.match(answer.errorMessage ?? "", /no smaller usable context window/);
    assert.deepEqual(lifecycle, ["/api/v1/models"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await test("RAM recovery discards the interrupted provider response and retries only that request", async () => {
  const { withLocalRamGuard } = await import("../dist/local-ram-guard.js");
  const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
  const { createServer } = await import("node:http");
  const gib = 1024 ** 3;
  let bytes = 0.5 * gib;
  const lifecycle: string[] = [];
  const server = createServer((request, response) => {
    lifecycle.push(request.url ?? "");
    request.resume().on("end", () => {
      response.setHeader("Content-Type", "application/json");
      if (request.url?.endsWith("/models")) {
        response.end(
          JSON.stringify({
            models: [
              {
                key: "mock",
                loaded_instances: [{ id: "mock", config: { context_length: 32000, parallel: 1 } }],
              },
            ],
          }),
        );
      } else if (request.url?.endsWith("/unload")) {
        bytes = 0;
        response.end("{}");
      } else {
        bytes = 0.4 * gib;
        response.end(
          JSON.stringify({ instance_id: "mock", load_config: { context_length: 16000 } }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const model = {
      id: "mock",
      name: "mock",
      provider: "lmstudio",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      input: ["text"],
      reasoning: false,
      contextWindow: 32000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    } as const;
    const messages = [
      { role: "user", content: "continue after completed tool", timestamp: 1 },
    ] as const;
    const windows: number[] = [];
    const statuses: string[] = [];
    const guard = withLocalRamGuard(
      (current, context, options) => {
        assert.deepEqual(context.messages, messages);
        windows.push(current.contextWindow);
        const stream = createAssistantMessageEventStream();
        const finish = (aborted: boolean) =>
          stream.end({
            role: "assistant",
            api: model.api,
            provider: model.provider,
            model: model.id,
            timestamp: Date.now(),
            stopReason: aborted ? "aborted" : "stop",
            content: [{ type: "text", text: aborted ? "discard me" : "continued" }],
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          });
        if (windows.length === 1) {
          bytes = 2 * gib;
          options?.signal?.addEventListener("abort", () => finish(true), { once: true });
        } else finish(false);
        return stream;
      },
      {
        limitGiB: () => 1,
        sample: () => ({ processBytes: bytes, availableBytes: 16 * gib, totalBytes: 32 * gib }),
      },
      (status) => statuses.push(status),
      () => undefined,
    );
    const stream = await guard({ ...model, input: [...model.input] }, { messages: [...messages] });
    const answer = await stream.result();
    assert.deepEqual(windows, [32000, 16000]);
    assert.deepEqual(lifecycle, ["/api/v1/models", "/api/v1/models/unload", "/api/v1/models/load"]);
    assert.deepEqual(answer.content, [{ type: "text", text: "continued" }]);
    assert.ok(statuses.some((status) => status.includes("Continuing this chat")));
    for await (const event of stream) assert.ok(!JSON.stringify(event).includes("discard me"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
