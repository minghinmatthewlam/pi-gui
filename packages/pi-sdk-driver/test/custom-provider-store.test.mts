import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PI_GUI_CUSTOM_PROVIDER_MARKER } from "../dist/custom-provider-types.js";
import { type CatalogLookup, CustomProviderStore } from "../dist/custom-provider-store.js";
import { createRuntimeDependencies } from "../dist/runtime-deps.js";

type SavedModels = { providers: Record<string, { models: { id: string; input?: string[] }[] }> };

const endpoint = {
  providerId: "local-endpoint",
  baseUrl: "http://localhost:8080/v1",
  models: [{ id: "test-model" }],
};

await test("OpenCode Flash endpoint aliases retain native image input through save and backfill", async () => {
  for (const baseUrl of ["https://opencode.ai/inference/go/v1", "https://opencode.ai/zen/v1"]) {
    const deps = createRuntimeDependencies({
      agentDir: await mkdtemp(join(tmpdir(), "pi-opencode-vision-")),
    });
    await deps.customProviderStore.set({
      providerId: "friends-opencode",
      baseUrl,
      models: [{ id: "deepseek-v4.1-flash" }],
    });
    const data = JSON.parse(await readFile(deps.modelsJsonPath, "utf8")) as SavedModels;
    assert.deepEqual(data.providers["friends-opencode"].models[0].input, ["text", "image"]);
    delete data.providers["friends-opencode"].models[0].input;
    await writeFile(deps.modelsJsonPath, JSON.stringify(data));
    await deps.customProviderStore.backfillCatalogModels();
    const restored = JSON.parse(await readFile(deps.modelsJsonPath, "utf8")) as SavedModels;
    assert.deepEqual(restored.providers["friends-opencode"].models[0].input, ["text", "image"]);
  }
});

await test("catalog image input preserves an explicitly text-only endpoint override", async () => {
  await withStore(
    async (store, path) => {
      await writeFile(
        path,
        JSON.stringify({
          providers: {
            "local-endpoint": {
              baseUrl: endpoint.baseUrl,
              [PI_GUI_CUSTOM_PROVIDER_MARKER]: true,
              models: [{ id: "test-model", input: ["text"] }],
            },
          },
        }),
      );
      await store.backfillCatalogModels();
      const data = JSON.parse(await readFile(path, "utf8")) as SavedModels;
      assert.deepEqual(data.providers["local-endpoint"].models[0].input, ["text"]);
    },
    () => ({ input: ["text", "image"] }),
  );
});

await test("Strata vision discovery fills missing capabilities without overwriting explicit model settings", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          strata: {
            baseUrl: "http://127.0.0.1:47831/v1",
            models: [
              { id: "vision", maxTokens: 1111 },
              { id: "manual", input: ["text"] },
              { id: "unknown" },
            ],
          },
        },
        future: true,
      }),
    );
    const request: typeof fetch = async (url) => {
      assert.equal(String(url), "http://127.0.0.1:47831/v1/models");
      return Response.json({
        data: [
          { id: "vision", architecture: { input_modalities: ["text", "image"] } },
          { id: "manual", architecture: { input_modalities: "text image" } },
        ],
      });
    };
    await store.refreshStrataCapabilities(request);
    const saved = JSON.parse(await readFile(path, "utf8")) as {
      providers: { strata: { models: unknown[] } };
      future: boolean;
    };
    assert.deepEqual(saved.providers.strata.models, [
      { id: "vision", maxTokens: 1111, input: ["text", "image"] },
      { id: "manual", input: ["text"] },
      { id: "unknown" },
    ]);
    assert.equal(saved.future, true);
  });
});

await test("Strata vision discovery drops stale image capability when the server now reports text-only", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          strata: {
            baseUrl: "http://127.0.0.1:47831/v1",
            models: [
              { id: "glimmer", input: ["text", "image"], contextWindow: 262144 },
              { id: "explicit-text", input: ["text"] },
            ],
          },
        },
      }),
    );
    await store.refreshStrataCapabilities(async () =>
      Response.json({
        data: [
          { id: "glimmer", architecture: { input_modalities: ["text"] } },
          { id: "explicit-text", architecture: { input_modalities: ["text", "image"] } },
        ],
      }),
    );
    const saved = JSON.parse(await readFile(path, "utf8")) as {
      providers: { strata: { models: { id: string; input?: string[] }[] } };
    };
    assert.deepEqual(saved.providers.strata.models, [
      { id: "glimmer", input: ["text"], contextWindow: 262144 },
      { id: "explicit-text", input: ["text"] },
    ]);
  });
});

await test("Strata refresh follows the loaded context even when capabilities are already configured", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          strata: {
            baseUrl: "http://127.0.0.1:47831/v1",
            models: [
              { id: "loaded", input: ["text"], contextWindow: 128000, maxTokens: 4096 },
              { id: "offline", input: ["text"], contextWindow: 12345 },
            ],
          },
        },
      }),
    );
    for (const context of [204800, 65536, 0, -1, "204800", null]) {
      await store.refreshStrataCapabilities(async () =>
        Response.json({ data: [{ id: "loaded", context_length: context }] }),
      );
      const saved = JSON.parse(await readFile(path, "utf8")) as {
        providers: {
          strata: { models: { id: string; contextWindow: number; maxTokens?: number }[] };
        };
      };
      assert.equal(
        saved.providers.strata.models[0].contextWindow,
        context === 204800 ? 204800 : 65536,
      );
      assert.equal(saved.providers.strata.models[0].maxTokens, 4096);
      assert.equal(saved.providers.strata.models[1].contextWindow, 12345);
    }
  });
});

await test("Strata capability discovery never contacts a remote or credential-bearing URL", async () => {
  for (const baseUrl of ["https://example.com/v1", "http://user:secret@localhost/v1"])
    await withStore(async (store, path) => {
      const original = JSON.stringify({
        providers: { strata: { baseUrl, models: [{ id: "vision" }] } },
      });
      await writeFile(path, original);
      await store.refreshStrataCapabilities(async () => {
        throw new Error("must not request");
      });
      assert.equal(await readFile(path, "utf8"), original);
    });
});

async function withStore(
  run: (store: CustomProviderStore, path: string) => Promise<void>,
  catalog?: CatalogLookup,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pi-custom-provider-"));
  // Retain synthetic fixtures for failure inspection, per repository policy.
  const path = join(dir, "models.json");
  await run(new CustomProviderStore(path, catalog), path);
}

for (const providers of [[], ["saved-value"], null, false, 0, "saved-value"]) {
  await test(`rejects malformed providers ${JSON.stringify(providers)} without changing bytes`, async () => {
    await withStore(async (store, path) => {
      const original = `${JSON.stringify({ providers, futureSetting: { retained: true } }, null, 4)}\n`;
      await writeFile(path, original);
      for (const operation of [
        () => store.list(),
        () => store.set(endpoint),
        () => store.delete(endpoint.providerId),
      ]) {
        await assert.rejects(operation, /JSON object for providers/);
        assert.equal(await readFile(path, "utf8"), original);
      }
    });
  });
}

await test("missing file or providers supports saving and reopening an endpoint", async () => {
  for (const initial of [undefined, "", '{"futureSetting":{"retained":true}}']) {
    await withStore(async (store, path) => {
      if (initial !== undefined) await writeFile(path, initial);
      assert.deepEqual(await store.list(), []);
      assert.equal(await store.delete(endpoint.providerId), false);
      await store.set(endpoint);
      assert.deepEqual(await new CustomProviderStore(path).list(), [endpoint]);
      if (initial) {
        const saved = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        assert.deepEqual(saved.futureSetting, {
          retained: true,
        });
      }
      assert.equal(await store.delete(endpoint.providerId), true);
      assert.deepEqual(await store.list(), []);
    });
  }
});

await test("set and delete preserve unrelated upstream fields and providers", async () => {
  await withStore(async (store, path) => {
    const original = {
      futureSetting: { retained: true },
      providers: {
        upstream: { api: "future-api", customField: ["preserved"] },
      },
    };
    await writeFile(path, JSON.stringify(original));
    await store.set(endpoint);
    const saved = JSON.parse(await readFile(path, "utf8")) as {
      futureSetting: unknown;
      providers: Record<string, unknown>;
    };
    assert.deepEqual(saved.futureSetting, original.futureSetting);
    assert.deepEqual(saved.providers.upstream, original.providers.upstream);
    assert.equal(await store.delete(endpoint.providerId), true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), original);
  });
});

await test("malformed existing target configs are never overwritten", async () => {
  for (const config of [null, false, 0, "saved-value", [], {}]) {
    await withStore(async (store, path) => {
      const original = JSON.stringify({ providers: { [endpoint.providerId]: config } });
      await writeFile(path, original);
      await assert.rejects(() => store.set(endpoint), /not managed by pi-gui/);
      assert.equal(await store.delete(endpoint.providerId), false);
      assert.equal(await readFile(path, "utf8"), original);
    });
  }
});

await test("the queue recovers once malformed saved data is repaired externally", async () => {
  await withStore(async (store, path) => {
    await writeFile(path, '{"providers":[]}');
    await assert.rejects(() => store.set(endpoint), /JSON object for providers/);
    await writeFile(path, '{"providers":{}}');
    await store.set(endpoint);
    assert.deepEqual(await store.list(), [endpoint]);
  });
});

await test("syncs loaded LM Studio context and preserves settings on unloaded models", async () => {
  await withStore(async (store, path) => {
    const existing = { id: "manual", contextWindow: 8192, maxTokens: 1024 };
    const reconfigured = {
      id: "previous",
      name: "Keep my name",
      contextWindow: 24576,
      maxTokens: 4096,
    };
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          lmstudio: { baseUrl: "http://127.0.0.1:1235/v1", models: [existing, reconfigured] },
        },
      }),
    );
    const request: typeof fetch = async (url) => {
      assert.equal(String(url), "http://127.0.0.1:1235/api/v0/models");
      return Response.json({
        data: [
          { id: "manual", type: "llm" },
          { id: "previous", type: "llm", loaded_context_length: 32000 },
          { id: "bonsai", type: "vlm", max_context_length: 262144, loaded_context_length: 16384 },
          { id: "embedding", type: "embeddings" },
        ],
      });
    };
    await store.refreshLmStudioModels(request);
    await store.refreshLmStudioModels(request);
    const { providers } = JSON.parse(await readFile(path, "utf8")) as {
      providers: { lmstudio: { models: Record<string, unknown>[] } };
    };
    const [manual, previous, bonsai] = providers.lmstudio.models;
    assert.equal(providers.lmstudio.models.length, 3);
    assert.deepEqual(manual, existing);
    assert.deepEqual(previous, { ...reconfigured, contextWindow: 32000 });
    assert.ok(bonsai);
    assert.equal(bonsai.id, "bonsai");
    assert.equal(bonsai.contextWindow, 16384);
    assert.deepEqual(bonsai.input, ["text", "image"]);
  });
});

await test("LM Studio refresh drops stale image capability when a model is now text-only", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          lmstudio: {
            baseUrl: "http://127.0.0.1:1235/v1",
            models: [{ id: "was-vision", input: ["text", "image"], contextWindow: 16384 }],
          },
        },
      }),
    );
    await store.refreshLmStudioModels(async () =>
      Response.json({
        data: [{ id: "was-vision", type: "llm", loaded_context_length: 16384 }],
      }),
    );
    const data = JSON.parse(await readFile(path, "utf8")) as {
      providers: { lmstudio: { models: { input?: string[] }[] } };
    };
    assert.deepEqual(data.providers.lmstudio.models[0]?.input, ["text"]);
  });
});

await test("shrinking loaded context also clamps an existing output budget", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          lmstudio: {
            baseUrl: "http://127.0.0.1:1235/v1",
            models: [{ id: "small", contextWindow: 32768, maxTokens: 8192 }],
          },
        },
      }),
    );
    await store.refreshLmStudioModels(async () =>
      Response.json({ data: [{ id: "small", type: "llm", loaded_context_length: 4096 }] }),
    );
    const data = JSON.parse(await readFile(path, "utf8")) as {
      providers: { lmstudio: { models: { contextWindow: number; maxTokens: number }[] } };
    };
    assert.equal(data.providers.lmstudio.models[0]!.contextWindow, 4096);
    assert.equal(data.providers.lmstudio.models[0]!.maxTokens, 2048);
  });
});

const goCost = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
const goLevels = { xhigh: "xhigh", max: "max" };
const goCatalog: CatalogLookup = (_providerId, modelId) =>
  modelId.startsWith("claude-haiku-5-5") || modelId === "manual"
    ? { contextWindow: 1_000_000, cost: goCost, reasoning: true, thinkingLevelMap: goLevels }
    : undefined;
const goDeclared = {
  contextWindow: 1_000_000,
  cost: goCost,
  reasoning: true,
  thinkingLevelMap: goLevels,
  compat: { supportsReasoningEffort: true },
};
const goModels = [
  { id: "claude-haiku-5-5" },
  { id: "not-in-catalog" },
  { id: "manual", contextWindow: 200_000 },
];
const goEndpoint = {
  providerId: "opencode-go",
  baseUrl: "https://opencode.ai/inference/go",
  apiKey: "test-key",
  models: goModels,
};
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

await test("a saved endpoint keeps the window, price and effort levels pi's catalog declares", async () => {
  await withStore(async (store, path) => {
    await store.set(goEndpoint);
    const data = JSON.parse(await readFile(path, "utf8")) as {
      providers: { "opencode-go": { models: unknown[] } };
    };
    assert.deepEqual(data.providers["opencode-go"].models, [
      { id: "claude-haiku-5-5", ...goDeclared },
      { id: "not-in-catalog" },
      {
        id: "manual",
        contextWindow: 200_000,
        cost: goCost,
        reasoning: true,
        thinkingLevelMap: goLevels,
        compat: { supportsReasoningEffort: true },
      },
    ]);
  }, goCatalog);
});

await test("backfill restores catalog capabilities for saved endpoint models once; explicit values win", async () => {
  const saved = [
    { id: "claude-haiku-5-5" },
    {
      id: "claude-haiku-5-5-fast",
      contextWindow: 200_000,
      reasoning: false,
      compat: { supportsDeveloperRole: true },
    },
    { id: "claude-haiku-5-5-max", reasoning: true, compat: { supportsReasoningEffort: false } },
    { id: "not-in-catalog" },
  ];
  await withStore(async (store, path) => {
    const original = {
      providers: {
        "opencode-go": {
          baseUrl: goEndpoint.baseUrl,
          api: "openai-completions",
          apiKey: "test-key",
          [PI_GUI_CUSTOM_PROVIDER_MARKER]: true,
          models: saved,
        },
      },
    };
    await writeFile(path, JSON.stringify(original, null, 4));
    await store.backfillCatalogModels();
    const data = JSON.parse(await readFile(path, "utf8")) as typeof original;
    assert.deepEqual(data.providers["opencode-go"].models, [
      { id: "claude-haiku-5-5", ...goDeclared },
      {
        id: "claude-haiku-5-5-fast",
        contextWindow: 200_000,
        cost: goCost,
        reasoning: false,
        compat: { supportsDeveloperRole: true },
      },
      {
        id: "claude-haiku-5-5-max",
        contextWindow: 1_000_000,
        cost: goCost,
        reasoning: true,
        thinkingLevelMap: goLevels,
        compat: { supportsReasoningEffort: false },
      },
      { id: "not-in-catalog" },
    ]);
    const bytes = await readFile(path, "utf8");
    await store.backfillCatalogModels();
    assert.equal(await readFile(path, "utf8"), bytes);
  }, goCatalog);
});

await test("backfill leaves a hand-written built-in provider entry alone", async () => {
  await withStore(async (store, path) => {
    const original = `${JSON.stringify({ providers: { "opencode-go": { baseUrl: goEndpoint.baseUrl, api: "openai-completions", models: goModels } } }, null, 4)}\n`;
    await writeFile(path, original);
    await store.backfillCatalogModels();
    assert.equal(await readFile(path, "utf8"), original);
  }, goCatalog);
});

await test("pi's own catalog supplies endpoint model capabilities through the runtime dependencies", async () => {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const declared = new ModelRegistry(runtime)
    .getAll()
    .find((model) => model.provider === "opencode-go" && (model.contextWindow ?? 0) > 128_000);
  assert.ok(declared, "the bundled catalog declares an OpenCode Go model above the 128000 default");
  const deps = createRuntimeDependencies({
    agentDir: await mkdtemp(join(tmpdir(), "pi-custom-provider-deps-")),
  });
  await deps.customProviderStore.set({
    providerId: declared.provider,
    baseUrl: goEndpoint.baseUrl,
    apiKey: "test-key",
    models: [{ id: declared.id }],
  });
  const data = JSON.parse(await readFile(deps.modelsJsonPath, "utf8")) as {
    providers: Record<string, { models: Record<string, unknown>[] }>;
  };
  const saved = data.providers[declared.provider]?.models[0];
  assert.equal(saved?.contextWindow, declared.contextWindow);
  assert.deepEqual(saved?.cost, declared.cost);
  assert.equal(saved?.reasoning, declared.reasoning);
  assert.deepEqual(saved?.thinkingLevelMap, declared.thinkingLevelMap);
});

await test("OpenCode DeepSeek endpoints inherit the million-token window under custom provider names", async () => {
  for (const baseUrl of ["https://opencode.ai/inference/go/v1", "https://opencode.ai/zen/go/v1/"]) {
    const deps = createRuntimeDependencies({
      agentDir: await mkdtemp(join(tmpdir(), "pi-opencode-window-")),
    });
    await deps.customProviderStore.set({
      providerId: "friends-opencode",
      baseUrl,
      models: [{ id: "deepseek-v4-pro" }, { id: "hy3" }, { id: "grok-4.7" }],
    });
    const data = JSON.parse(await readFile(deps.modelsJsonPath, "utf8")) as {
      providers: Record<string, { models: { contextWindow?: number }[] }>;
    };
    assert.equal(data.providers["friends-opencode"].models[0].contextWindow, 1_000_000);
    assert.equal(data.providers["friends-opencode"].models[1].contextWindow, 256_000);
    assert.equal(data.providers["friends-opencode"].models[2].contextWindow, 500_000);
    delete data.providers["friends-opencode"].models[0].contextWindow;
    await writeFile(deps.modelsJsonPath, JSON.stringify(data));
    await deps.customProviderStore.backfillCatalogModels();
    const restored = JSON.parse(await readFile(deps.modelsJsonPath, "utf8")) as typeof data;
    assert.equal(restored.providers["friends-opencode"].models[0].contextWindow, 1_000_000);
  }
});

await test("an unrelated endpoint cannot inherit OpenCode's context just by reusing a model ID", async () => {
  const deps = createRuntimeDependencies({
    agentDir: await mkdtemp(join(tmpdir(), "pi-unrelated-window-")),
  });
  await deps.customProviderStore.set({
    providerId: "unrelated",
    baseUrl: "https://other.example/v1",
    models: [{ id: "deepseek-v4-pro" }],
  });
  const data = JSON.parse(await readFile(deps.modelsJsonPath, "utf8")) as {
    providers: Record<string, { models: { contextWindow?: number }[] }>;
  };
  assert.equal(data.providers.unrelated.models[0].contextWindow, undefined);
});

await test("LM Studio models reporting reasoning efforts get exactly the levels pi can send", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          lmstudio: {
            baseUrl: "http://127.0.0.1:1235/v1",
            models: [
              {
                id: "stale",
                name: "stale",
                input: ["text"],
                reasoning: false,
                contextWindow: 8192,
                maxTokens: 4096,
                cost: zeroCost,
              },
            ],
          },
        },
      }),
    );
    await store.refreshLmStudioModels(async () =>
      Response.json({
        data: [
          {
            id: "stale",
            type: "llm",
            loaded_context_length: 8192,
            supported_reasoning_efforts: ["low", "high", "mystery-effort"],
          },
          { id: "fresh", type: "llm", supported_reasoning_efforts: [] },
        ],
      }),
    );
    const data = JSON.parse(await readFile(path, "utf8")) as {
      providers: { lmstudio: { models: unknown[] } };
    };
    assert.deepEqual(data.providers.lmstudio.models, [
      {
        id: "stale",
        name: "stale",
        input: ["text"],
        reasoning: true,
        thinkingLevelMap: { low: "low", high: "high" },
        compat: { supportsReasoningEffort: true },
        contextWindow: 8192,
        maxTokens: 4096,
        cost: zeroCost,
      },
      {
        id: "fresh",
        name: "fresh",
        input: ["text"],
        reasoning: false,
        contextWindow: 24576,
        maxTokens: 4096,
        cost: zeroCost,
      },
    ]);
  });
});

await test("Strata models reporting reasoning efforts get exactly the levels pi can send", async () => {
  await withStore(async (store, path) => {
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          strata: {
            baseUrl: "http://127.0.0.1:47831/v1",
            models: [{ id: "thinker" }, { id: "plain" }],
          },
        },
      }),
    );
    await store.refreshStrataCapabilities(async () =>
      Response.json({
        data: [
          {
            id: "thinker",
            architecture: { input_modalities: ["text"] },
            supported_reasoning_efforts: ["minimal", "medium"],
          },
          {
            id: "plain",
            architecture: { input_modalities: ["text"] },
            supported_reasoning_efforts: [],
          },
        ],
      }),
    );
    const data = JSON.parse(await readFile(path, "utf8")) as {
      providers: { strata: { models: unknown[] } };
    };
    assert.deepEqual(data.providers.strata.models, [
      {
        id: "thinker",
        reasoning: true,
        thinkingLevelMap: { minimal: "minimal", medium: "medium" },
        compat: { supportsReasoningEffort: true },
      },
      { id: "plain" },
    ]);
  });
});

await test(
  "saved provider keys are owner-only on POSIX",
  { skip: process.platform === "win32" },
  async () => {
    const { stat } = await import("node:fs/promises");
    await withStore(async (store, path) => {
      await store.set({ ...endpoint, apiKey: "secret-key" } as never);
      assert.equal((await stat(path)).mode & 0o777, 0o600);
    });
  },
);
