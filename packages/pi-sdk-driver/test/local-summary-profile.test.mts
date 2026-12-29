import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { withLocalContextBudget } from "../dist/local-context-budget.js";

await test("real local summary requests disable reasoning without changing the coding request", async () => {
  const payloads: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => {
      text += String(part);
    });
    request.on("end", () => {
      payloads.push(JSON.parse(text) as Record<string, unknown>);
      response
        .writeHead(500, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { message: "fixture stop" } }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const model = {
      id: "local-summary",
      name: "Local",
      provider: "strata",
      api: "openai-completions" as const,
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      contextWindow: 32768,
      maxTokens: 4096,
      input: ["text" as const],
      reasoning: true,
      thinkingLevelMap: { off: "none" },
      compat: { thinkingFormat: "openai" as const, supportsReasoningEffort: true },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    let summary = true;
    const stream = withLocalContextBudget(streamSimple, undefined, () => summary);
    const context = {
      messages: [{ role: "user" as const, content: "Summarize this small fixture", timestamp: 1 }],
    };
    const options = { apiKey: "fixture", reasoning: "high" as const };
    await (await stream(model, context, options)).result();
    summary = false;
    await (await stream(model, context, options)).result();
    assert.equal(payloads[0]?.reasoning_effort, "none");
    assert.equal(payloads[1]?.reasoning_effort, "high");
    assert.equal(options.reasoning, "high");
  } finally {
    server.close();
  }
});
