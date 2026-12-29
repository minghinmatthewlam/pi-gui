import assert from "node:assert/strict";
import test from "node:test";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { withLocalContextBudget } from "../dist/local-context-budget.js";
import { transcriptOutputTool } from "../dist/transcript-output.js";

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const baseModel = {
  id: "route-test",
  name: "Route fixture",
  provider: "route-test",
  api: "openai-completions" as const,
  contextWindow: 32768,
  maxTokens: 4096,
  input: ["text" as const],
  reasoning: false,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

await test("local and cloud-compatible routes preserve streaming, saved argument tools and cancellation", async () => {
  const sizes: number[] = [];
  for (const baseUrl of ["http://127.0.0.1:1235/v1", "https://api.cloud-fixture.invalid/v1"]) {
    const model = { ...baseModel, baseUrl };
    const messages: unknown[] = [
      { role: "system", content: "Route fixture", toolsAdded: [transcriptOutputTool] },
    ];
    for (let i = 0; i < 3; i++)
      messages.push(
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: `old-${i}`,
              name: "write",
              arguments: { path: "test.txt", content: "HISTORICAL_MARKER\n".repeat(500) },
            },
          ],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          stopReason: "toolUse",
          timestamp: 0,
        },
        {
          role: "toolResult",
          toolCallId: `old-${i}`,
          toolName: "write",
          content: [{ type: "text", text: "written" }],
          isError: false,
          timestamp: 0,
        },
      );
    messages.push({ role: "user", content: "Recover historical argument", timestamp: 1 });
    const original = JSON.stringify(messages);
    const branch = messages
      .filter((row) => (row as { role: string }).role !== "system")
      .map((message, index) => ({ type: "message", id: `entry-${index}`, message }));
    let requests = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.url, `${baseUrl}/chat/completions`);
      assert.equal(request.headers.get("authorization"), "Bearer fixture-key");
      const body = await request.text();
      if (requests++ === 0) sizes.push(Buffer.byteLength(body));
      const delta =
        requests === 1
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "recover",
                  type: "function",
                  function: {
                    name: "transcript_output",
                    arguments: JSON.stringify({
                      id: "old-0",
                      source: "arguments",
                      field: "/content",
                      offset: 0,
                      limit: 80,
                    }),
                  },
                },
              ],
            }
          : { role: "assistant", content: "ROUTE_OK" };
      const finish = requests === 1 ? "tool_calls" : "stop";
      return new Response(
        `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    const stream = withLocalContextBudget(streamSimple);
    const reply = await (
      await stream(model, { messages } as never, { apiKey: "fixture-key", fetch })
    ).result();
    assert.equal(reply.stopReason, "toolUse");
    const call = reply.content.find((part) => part.type === "toolCall");
    assert.ok(call && call.type === "toolCall");
    const recovered = await transcriptOutputTool.execute(
      call.id,
      call.arguments,
      undefined,
      undefined,
      { model, sessionManager: { getBranch: () => branch } } as never,
    );
    assert.match(JSON.stringify(recovered.content), /HISTORICAL_MARKER/);
    assert.equal(JSON.stringify(messages), original);
    messages.push(reply, {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: recovered.content,
      isError: false,
      timestamp: 2,
    });
    const response = await stream(model, { messages } as never, { apiKey: "fixture-key", fetch });
    let sawTextDelta = false;
    for await (const event of response) if (event.type === "text_delta") sawTextDelta = true;
    assert.equal(sawTextDelta, true);
    assert.match(JSON.stringify((await response.result()).content), /ROUTE_OK/);
    const controller = new AbortController();
    const cancelled = await stream(model, { messages } as never, {
      apiKey: "fixture-key",
      signal: controller.signal,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException("Aborted", "AbortError"));
          if (request.signal.aborted) abort();
          else request.signal.addEventListener("abort", abort, { once: true });
        });
      },
    });
    controller.abort();
    assert.equal((await cancelled.result()).stopReason, "aborted");
  }
  // The projection follows the window, not the hostname: equal windows get the same body.
  assert.ok(
    Math.abs(sizes[0]! - sizes[1]!) <= sizes[0]! * 0.01,
    "equal context windows get the same historical asset projection",
  );
});
