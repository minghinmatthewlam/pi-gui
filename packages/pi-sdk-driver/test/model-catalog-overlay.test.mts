import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  catalogModelKey,
  mergeCatalogModels,
  ModelCatalogOverlay,
} from "../dist/model-catalog-overlay.js";

const DEEPSEEK_STORE = {
  deepseek: {
    models: [
      {
        id: "deepseek-flash",
        name: "DeepSeek V4.1 Flash",
        api: "openai-completions",
        baseUrl: "https://api.deepseek.com",
        provider: "deepseek",
        reasoning: true,
        thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
        input: ["text", "image"],
        cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        compat: { supportsStore: false, thinkingFormat: "deepseek" },
        inputLimits: { images: { resize: { maxWidth: 2000 } } },
        type: "chat",
      },
      {
        id: "deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        api: "openai-completions",
        baseUrl: "https://api.deepseek.com",
        provider: "deepseek",
        reasoning: true,
        input: ["text"],
        cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
        contextWindow: 1_000_000,
        maxTokens: 384_000,
      },
    ],
    checkedAt: 1_790_608_982_433,
    lastModified: 1_790_253_610_000,
    etag: 'W/"bff63d130895f0d43f35dff747454ff4"',
  },
  "scai-endpoint": {
    models: [
      {
        // Invalid entries must not poison the rest of the catalog.
        id: "missing-api",
        baseUrl: "https://scai.my/v1",
      },
      null,
      "not-a-model",
    ],
  },
  "not-an-entry": 42,
};

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pi-catalog-overlay-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await test("resolves a catalog-only model with the metadata the runtime needs", async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, "models-store.json");
    await writeFile(storePath, `${JSON.stringify(DEEPSEEK_STORE, null, 2)}\n`, "utf8");

    const overlay = new ModelCatalogOverlay(storePath);
    await overlay.refresh();

    const model = overlay.find("deepseek", "deepseek-flash");
    assert.ok(model);
    assert.equal(model.id, "deepseek-flash");
    assert.equal(model.provider, "deepseek");
    assert.equal(model.name, "DeepSeek V4.1 Flash");
    assert.equal(model.api, "openai-completions");
    assert.equal(model.baseUrl, "https://api.deepseek.com");
    assert.equal(model.reasoning, true);
    assert.deepEqual(model.input, ["text", "image"]);
    assert.deepEqual(model.thinkingLevelMap, {
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      max: "max",
    });
    assert.equal(model.contextWindow, 1_000_000);
    assert.equal(model.maxTokens, 384_000);
    assert.equal(model.cost.input, 0.3);
    assert.deepEqual(model.compat, { supportsStore: false, thinkingFormat: "deepseek" });
    // Cache-only keys with no slot in the model shape are not leaked through.
    assert.equal("inputLimits" in model, false);
    assert.equal("type" in model, false);
    assert.deepEqual(
      overlay.list().map((entry) => catalogModelKey(entry.provider, entry.id)),
      ["deepseek:deepseek-flash", "deepseek:deepseek-v4-pro"],
    );
  });
});

await test("the provider in the cache key wins over a mismatched entry field", async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, "models-store.json");
    await writeFile(
      storePath,
      JSON.stringify({
        deepseek: {
          models: [
            {
              id: "deepseek-flash",
              api: "openai-completions",
              baseUrl: "https://api.deepseek.com",
              provider: "somewhere-else",
            },
          ],
        },
      }),
      "utf8",
    );

    const overlay = new ModelCatalogOverlay(storePath);
    await overlay.refresh();

    assert.equal(overlay.find("deepseek", "deepseek-flash")?.provider, "deepseek");
    assert.equal(overlay.find("somewhere-else", "deepseek-flash"), undefined);
  });
});

await test("a missing cache leaves the overlay empty instead of throwing", async () => {
  await withTempDir(async (dir) => {
    const overlay = new ModelCatalogOverlay(join(dir, "models-store.json"));
    await overlay.refresh();

    assert.deepEqual(overlay.list(), []);
    assert.equal(overlay.find("deepseek", "deepseek-flash"), undefined);
  });
});

await test("a corrupt cache is ignored and never drops a previous snapshot", async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, "models-store.json");
    await writeFile(storePath, `${JSON.stringify(DEEPSEEK_STORE)}\n`, "utf8");
    const overlay = new ModelCatalogOverlay(storePath);
    await overlay.refresh();
    assert.ok(overlay.find("deepseek", "deepseek-flash"));

    await writeFile(storePath, "{ this is not json", "utf8");
    await overlay.refresh();
    assert.ok(overlay.find("deepseek", "deepseek-flash"));

    await writeFile(storePath, JSON.stringify(["not", "an", "object"]), "utf8");
    await overlay.refresh();
    assert.deepEqual(overlay.list(), []);
    await overlay.refresh();
    assert.deepEqual(overlay.list(), []);
  });
});

await test("fills defaults for absent metadata and drops malformed models", async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, "models-store.json");
    await writeFile(
      storePath,
      JSON.stringify({
        openai: {
          models: [
            {
              id: "gpt-5.9-catalog",
              api: "openai-completions",
              baseUrl: "https://api.openai.com/v1",
              input: ["text", "audio"],
              contextWindow: 0,
              maxTokens: -1,
              cost: { input: "free" },
            },
            { id: "  ", api: "openai-completions", baseUrl: "https://api.openai.com/v1" },
            { id: "no-base-url", api: "openai-completions" },
          ],
        },
      }),
      "utf8",
    );

    const overlay = new ModelCatalogOverlay(storePath);
    await overlay.refresh();

    const models = overlay.list();
    assert.equal(models.length, 1);
    const model = models[0];
    assert.ok(model);
    assert.equal(model.name, "gpt-5.9-catalog");
    assert.equal(model.reasoning, false);
    // Unsupported modalities are filtered out rather than passed through.
    assert.deepEqual(model.input, ["text"]);
    assert.equal(model.contextWindow, 128_000);
    assert.equal(model.maxTokens, 16_384);
    assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });
});

await test("merges catalog models additively and only for known providers", () => {
  const registryModels = [stubModel("deepseek", "deepseek-v4-flash", "Bundled Flash")];
  const catalogModels = [
    stubModel("deepseek", "deepseek-v4-flash", "Catalog Flash"),
    stubModel("deepseek", "deepseek-flash", "DeepSeek V4.1 Flash"),
    stubModel("deepseek", "deepseek-flash", "Duplicate entry"),
    stubModel("unknown-provider", "ghost-model", "Ghost"),
    stubModel("deepseek", "future-transport", "Future", "openai-websocket"),
  ];
  const providers = new Set(["deepseek"]);

  const merged = mergeCatalogModels(registryModels, catalogModels, { providers });

  assert.deepEqual(
    merged.map((model) => catalogModelKey(model.provider, model.id)),
    ["deepseek:deepseek-v4-flash", "deepseek:deepseek-flash"],
  );
  // Bundled metadata is never overwritten by a possibly stale cache.
  assert.equal(merged[0]?.name, "Bundled Flash");
  assert.equal(merged[1]?.name, "DeepSeek V4.1 Flash");

  const unfiltered = mergeCatalogModels(registryModels, catalogModels);
  assert.deepEqual(
    unfiltered.map((model) => catalogModelKey(model.provider, model.id)),
    ["deepseek:deepseek-v4-flash", "deepseek:deepseek-flash", "unknown-provider:ghost-model"],
  );
});

function stubModel(provider: string, id: string, name: string, api = "openai-completions") {
  return {
    id,
    provider,
    name,
    api,
    baseUrl: "https://example.invalid/v1",
    reasoning: false,
    input: ["text"] as ("text" | "image")[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };
}
