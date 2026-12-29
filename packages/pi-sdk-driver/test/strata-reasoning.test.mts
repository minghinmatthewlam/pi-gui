import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CustomProviderStore } from "../dist/custom-provider-store.js";

async function fixture(
  t: TestContext,
  entry: Record<string, unknown>,
  saved: Record<string, unknown> = {},
) {
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    if (request.method === "GET") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [entry] }));
      return;
    }
    void (async () => {
      request.setEncoding("utf8");
      let body = "";
      for await (const chunk of request) body += String(chunk);
      requests.push(JSON.parse(body) as Record<string, unknown>);
      response.setHeader("content-type", "text/event-stream");
      const base = { id: "fixture", model: entry.id, object: "chat.completion.chunk", created: 1 };
      response.end(
        [
          { ...base, choices: [{ index: 0, delta: { content: "OK" }, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ]
          .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
          .join("") + "data: [DONE]\n\n",
      );
    })().catch((error: unknown) => {
      response.statusCode = 500;
      response.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "pi-strata-reasoning-"));
  const path = join(dir, "models.json");
  await writeFile(
    path,
    JSON.stringify({
      providers: {
        strata: {
          api: "openai-completions",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "LOCAL_TEST_CANARY",
          models: [{ id: entry.id, ...saved }],
        },
      },
    }),
  );
  await new CustomProviderStore(path).refreshStrataCapabilities();
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: path,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const model = new ModelRegistry(runtime).find("strata", String(entry.id));
  assert.ok(model);
  return { model, requests, runtime };
}

await test("Strata Qwen4 off reaches the HTTP wire without advertised effort metadata", async (t) => {
  const { model, requests, runtime } = await fixture(t, {
    id: "qwen4-35b-a3b-ud-q6_k_xl",
    owned_by: "strata",
  });
  for (const reasoning of ["off", "low", "high", "xhigh"] as const) {
    const result = await runtime.completeSimple(
      model,
      { messages: [{ role: "user", content: "Reply OK.", timestamp: 1 }] },
      { reasoning, maxTokens: 16 },
    );
    assert.equal(result.stopReason, "stop");
    assert.equal(requests.at(-1)?.reasoning_effort, reasoning);
  }
});

await test("advertised off remains an explicit wire value for a non-Qwen Strata model", async (t) => {
  const { model, requests, runtime } = await fixture(t, {
    id: "server-declared-model",
    supported_reasoning_efforts: ["off", "low", "high"],
  });
  await runtime.completeSimple(
    model,
    { messages: [{ role: "user", content: "Reply OK.", timestamp: 1 }] },
    { reasoning: "off", maxTokens: 16 },
  );
  assert.equal(requests.at(-1)?.reasoning_effort, "off");
});

await test("Strata discovery preserves an explicit off omission override", async (t) => {
  const { model } = await fixture(
    t,
    { id: "custom", supported_reasoning_efforts: ["off", "high"] },
    { reasoning: true, thinkingLevelMap: { off: null } },
  );
  assert.equal(model.thinkingLevelMap?.off, null);
});

await test("Strata NemoChonk and Glimmer get family fallback levels and off maps to none on the wire", async (t) => {
  const nemo = await fixture(t, { id: "nemochonk-compact", owned_by: "strata" });
  assert.equal(nemo.model.reasoning, true);
  assert.deepEqual(nemo.model.thinkingLevelMap, {
    off: "none",
    low: "low",
    high: "high",
    max: "max",
    minimal: null,
    medium: null,
    xhigh: null,
  });
  await nemo.runtime.completeSimple(
    nemo.model,
    { messages: [{ role: "user", content: "Reply OK.", timestamp: 1 }] },
    { reasoning: "off", maxTokens: 16 },
  );
  assert.equal(nemo.requests.at(-1)?.reasoning_effort, "none");
  await nemo.runtime.completeSimple(
    nemo.model,
    { messages: [{ role: "user", content: "Reply OK.", timestamp: 1 }] },
    { reasoning: "max", maxTokens: 16 },
  );
  assert.equal(nemo.requests.at(-1)?.reasoning_effort, "max");

  const glimmer = await fixture(t, { id: "glimmer-gsq-rco-iq3_xxs", owned_by: "strata" });
  assert.equal(glimmer.model.reasoning, true);
  assert.deepEqual(glimmer.model.thinkingLevelMap, {
    off: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    minimal: null,
  });
});

await test("Strata /api/native fills installed capabilities before a model is loaded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-strata-native-"));
  const path = join(dir, "models.json");
  await writeFile(
    path,
    JSON.stringify({
      providers: {
        strata: {
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:47831/v1",
          apiKey: "LOCAL_TEST_CANARY",
          models: [{ id: "nemochonk-compact" }, { id: "glimmer-heretic-iq3_m" }],
        },
      },
    }),
  );
  await new CustomProviderStore(path).refreshStrataCapabilities(async (url) => {
    if (String(url).endsWith("/api/native")) {
      return Response.json({
        installed: {
          models: [
            {
              model: "nemochonk-compact",
              context: 262144,
              images: "yes",
              visionEnabled: true,
            },
            {
              model: "glimmer-heretic-iq3_m",
              context: 262144,
              images: "off",
              visionEnabled: false,
            },
          ],
        },
      });
    }
    return Response.json({ data: [] });
  });
  const saved = JSON.parse(await readFile(path, "utf8")) as {
    providers: { strata: { models: Record<string, unknown>[] } };
  };
  const [nemo, glimmer] = saved.providers.strata.models;
  assert.equal(nemo?.contextWindow, 262144);
  assert.deepEqual(nemo?.input, ["text", "image"]);
  assert.equal(nemo?.reasoning, true);
  assert.equal((nemo?.thinkingLevelMap as Record<string, string | null>).off, "none");
  assert.equal(nemo?.maxTokens, 32768);
  assert.deepEqual(glimmer?.input, ["text"]);
  assert.equal(glimmer?.reasoning, true);
  assert.equal((glimmer?.thinkingLevelMap as Record<string, string | null>).off, null);
});

await test("Qwen4 fallback requires Strata ownership and no authoritative efforts list", async (t) => {
  for (const entry of [
    { id: "qwen4-other-server", owned_by: "other" },
    { id: "another-model", owned_by: "strata" },
    { id: "qwen4-explicit-none", owned_by: "strata", supported_reasoning_efforts: [] },
  ]) {
    const { model } = await fixture(t, entry);
    assert.equal(model.reasoning, false);
  }
});
