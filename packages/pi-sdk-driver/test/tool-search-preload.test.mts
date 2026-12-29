import assert from "node:assert/strict";
import test from "node:test";

await test("small local windows load one implicit generic search result; explicit limits and large/cloud routes remain intact", async () => {
  const { installToolSearchPreload } = await import("../dist/tool-search-preload.js");
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  installToolSearchPreload({
    on: (name: string, handler: never) => handlers.set(name, handler),
    getAllTools: () => [],
  } as never);
  const handler = handlers.get("tool_call")!;
  for (const [contextWindow, baseUrl, expected] of [
    [12288, "http://127.0.0.1:1235/v1", 1],
    [32768, "http://127.0.0.1:1235/v1", undefined],
    [12288, "https://cloud.example.invalid/v1", 1],
  ] as const) {
    const event = {
      toolName: "tool_search",
      input: { query: "files check file content" } as { query: string; limit?: number },
    };
    await handler(event, { model: { api: "openai-completions", baseUrl, contextWindow } });
    assert.equal(event.input.limit, expected);
  }
  const explicit = {
    toolName: "tool_search",
    input: { query: "files check file content", limit: 3 },
  };
  await handler(explicit, {
    model: { api: "openai-completions", baseUrl: "http://127.0.0.1:1235/v1", contextWindow: 12288 },
  });
  assert.equal(explicit.input.limit, 3);
});

await test("an exact tool name is answered from the registry, not by BM25 rank", async () => {
  const { installToolSearchPreload } = await import("../dist/tool-search-preload.js");
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let active: string[] = [];
  const tools = [
    { name: "project_verify", exposure: "deferred", description: "Run a declared project check" },
    { name: "task_checklist", exposure: "deferred", description: "Track task criteria" },
    { name: "read", exposure: "direct", description: "Read a file" },
  ];
  installToolSearchPreload({
    on: (name: string, handler: never) => handlers.set(name, handler),
    getAllTools: () => tools,
    getActiveTools: () => active,
    setActiveTools: (next: string[]) => {
      active = [...next];
    },
  } as never);
  const ctx = {
    model: {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:1234/v1",
      contextWindow: 131072,
    },
  };
  const call = {
    toolCallId: "call-1",
    toolName: "tool_search",
    input: { query: "task_checklist" },
  };
  await handlers.get("tool_call")!(call, ctx);
  // The ranker would answer with project_verify here; a one-slot search keeps the schema cost low
  // and the result is replaced below with the registered tool itself.
  assert.equal((call.input as { limit?: number }).limit, 1);

  // Simulate the SDK search having activated an unrelated tool as well.
  active = ["project_verify", "task_checklist"];
  const result = await handlers.get("tool_result")!(
    {
      toolCallId: "call-1",
      toolName: "tool_search",
      input: call.input,
      content: [],
      isError: false,
    },
    ctx,
  );
  const text = (result as { content: { text: string }[] }).content[0]!.text;
  assert.match(text, /^Loaded 1 tool\. It is available from your next call:/);
  assert.match(text, /- task_checklist: Track task criteria/);
  assert.deepEqual((result as { details: { loaded: string[] } }).details.loaded, [
    "task_checklist",
  ]);
  // Only the requested tool stays active: the ranker's extra pick is dropped again.
  assert.deepEqual(active, ["task_checklist"]);
});

await test("an active or direct exact name is reported without a pointless search", async () => {
  const { installToolSearchPreload } = await import("../dist/tool-search-preload.js");
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let active: string[] = ["read"];
  installToolSearchPreload({
    on: (name: string, handler: never) => handlers.set(name, handler),
    getAllTools: () => [
      { name: "read", exposure: "direct", description: "Read a file" },
      { name: "task_checklist", exposure: "deferred", description: "Track task criteria" },
    ],
    getActiveTools: () => active,
    setActiveTools: (next: string[]) => {
      active = [...next];
    },
  } as never);
  const ctx = {
    model: {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:4321/v1",
      contextWindow: 131072,
    },
  };
  const direct = { toolCallId: "call-a", toolName: "tool_search", input: { query: "read" } };
  await handlers.get("tool_call")!(direct, ctx);
  const directResult = await handlers.get("tool_result")!(
    {
      toolCallId: "call-a",
      toolName: "tool_search",
      input: direct.input,
      content: [],
      isError: false,
    },
    ctx,
  );
  assert.match(
    (directResult as { content: { text: string }[] }).content[0]!.text,
    /`read` is already available in this turn; call it directly\.|`read` is already declared to you/,
  );
  assert.deepEqual(active, ["read"]);

  // A multi-word query still goes through the normal search path.
  const fuzzy = { toolName: "tool_search", input: { query: "task_checklist checks" } };
  await handlers.get("tool_call")!(fuzzy, ctx);
  assert.equal((fuzzy.input as { limit?: number }).limit, 2);
  assert.ok(active.includes("task_checklist"));
});

await test("preloads deferred tools partially up to the configured context budget", async () => {
  const { selectDeferredToolPreload } = await import("../dist/tool-search-preload.js");
  const grep = {
    name: "grep",
    exposure: "deferred",
    description: "Search project files",
    parameters: {},
  } as const;
  const mcp = { ...grep, name: "mcp__docs__lookup", description: "x".repeat(2400) };
  const recovery = { ...grep, name: "transcript_output" };
  assert.deepEqual(selectDeferredToolPreload([grep, recovery], [], 8192, 2), ["grep"]);
  assert.deepEqual(selectDeferredToolPreload([grep, mcp], [], 8192, 2), ["grep"]);
  assert.deepEqual(selectDeferredToolPreload([mcp, grep], [], 8192, 2), ["grep"]);
  assert.deepEqual(selectDeferredToolPreload([grep, mcp], [], 8192, 15), [
    "grep",
    "mcp__docs__lookup",
  ]);
  assert.deepEqual(selectDeferredToolPreload([grep], ["grep"], 8192, 2), []);
  assert.deepEqual(selectDeferredToolPreload([grep], [], 8192, 0), []);
});

async function runPreloadConfig(
  config: string | undefined,
  contextWindow = 32_768,
  baseUrl = "http://127.0.0.1:1234/v1",
): Promise<{
  activated: string[][];
  notices: string[];
}> {
  const { mkdir, mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { installToolSearchPreload } = await import("../dist/tool-search-preload.js");
  const cwd = await mkdtemp(join(tmpdir(), "tool-search-config-"));
  if (config !== undefined) {
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(join(cwd, ".pi", "tool-search.json"), config);
  }
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const activated: string[][] = [];
  const pi = {
    on: (name: string, handler: never) => handlers.set(name, handler),
    getAllTools: () => [
      { name: "grep", exposure: "deferred", description: "Search project files", parameters: {} },
    ],
    getActiveTools: () => ["tool_search"],
    setActiveTools: (names: string[]) => activated.push(names),
  };
  installToolSearchPreload(pi as never);
  const notices: string[] = [];
  await handlers.get("before_agent_start")!(
    {},
    {
      cwd,
      model: {
        api: "openai-completions",
        baseUrl,
        contextWindow,
      },
      ui: { notify: (message: string) => notices.push(message) },
    },
  );
  return { activated, notices };
}

await test("a malformed preload config is reported once instead of failing silently", async () => {
  const { activated, notices } = await runPreloadConfig("{ not json");
  assert.deepEqual(activated, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /not valid JSON/);
});

await test("an out-of-range preload percent is reported and skipped", async () => {
  for (const percent of [150, -5]) {
    const { activated, notices } = await runPreloadConfig(
      JSON.stringify({ preloadPercent: percent }),
    );
    assert.deepEqual(activated, []);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /outside 0-100/);
  }
  const nonNumeric = await runPreloadConfig(JSON.stringify({ preloadPercent: "high" }));
  assert.deepEqual(nonNumeric.activated, []);
  assert.match(nonNumeric.notices[0]!, /must be a number from 0 to 100/);
});

await test("preloadPercent 0 stays a silent opt-out and a valid percent preloads once", async () => {
  const disabled = await runPreloadConfig(JSON.stringify({ preloadPercent: 0 }));
  assert.deepEqual(disabled.activated, []);
  assert.deepEqual(disabled.notices, []);

  const enabled = await runPreloadConfig(JSON.stringify({ preloadPercent: 2 }));
  assert.deepEqual(enabled.activated, [["tool_search", "grep"]]);
  assert.deepEqual(enabled.notices, []);
});

await test("large loopback and cloud windows preload deferred tools by default while small windows stay deferred", async () => {
  const { defaultDeferredToolPreloadPercent } = await import("../dist/tool-search-preload.js");
  assert.equal(defaultDeferredToolPreloadPercent(32_768), 0);
  assert.ok(defaultDeferredToolPreloadPercent(131_072) > 0);
  assert.ok(defaultDeferredToolPreloadPercent(1_000_000) > 0);

  const local = await runPreloadConfig(undefined, 131_072);
  assert.deepEqual(local.activated, [["tool_search", "grep"]]);
  assert.deepEqual(local.notices, []);
  const cloud = await runPreloadConfig(undefined, 1_000_000, "https://api.example.invalid/v1");
  assert.deepEqual(cloud.activated, [["tool_search", "grep"]]);
  assert.deepEqual(cloud.notices, []);
  const small = await runPreloadConfig(undefined, 32_768);
  assert.deepEqual(small.activated, []);
  const optedOut = await runPreloadConfig(JSON.stringify({ preloadPercent: 0 }), 1_000_000);
  assert.deepEqual(optedOut.activated, []);
  assert.deepEqual(optedOut.notices, []);
});

await test("an exact deferred tool name is activated even with an explicit result limit", async () => {
  const { installToolSearchPreload } = await import("../dist/tool-search-preload.js");
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let active = ["tool_search"];
  const pi = {
    on: (name: string, handler: never) => handlers.set(name, handler),
    getAllTools: () => [
      { name: "project_verify", exposure: "deferred", description: "x", parameters: {} },
      { name: "task_checklist", exposure: "deferred", description: "y", parameters: {} },
    ],
    getActiveTools: () => active,
    setActiveTools: (names: string[]) => {
      active = names;
    },
  };
  installToolSearchPreload(pi as never);
  const event = { toolName: "tool_search", input: { query: "task_checklist", limit: 1 } };
  await handlers.get("tool_call")!(event, {
    model: { api: "openai-completions", baseUrl: "http://127.0.0.1:1234/v1", contextWindow: 32768 },
  });
  assert.deepEqual(active, ["tool_search", "task_checklist"]);
  assert.equal((event.input as { limit?: number }).limit, 1);
});
