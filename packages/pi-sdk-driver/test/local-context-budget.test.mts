import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import {
  compactToolResults as projectToolResults,
  guardLocalOutputBudget,
} from "../dist/local-context-budget.js";

// Projection tests use only the message fields relevant to their fixture.
function projectMessages<T extends readonly unknown[]>(
  project: (
    messages: Parameters<typeof projectToolResults>[0],
  ) => Parameters<typeof projectToolResults>[0],
  fixture: T,
): T {
  return project(fixture as unknown as Parameters<typeof projectToolResults>[0]) as unknown as T;
}

function compactToolResults<T extends readonly unknown[]>(fixture: T, window?: number): T {
  return projectMessages((messages) => projectToolResults(messages, window), fixture);
}
import type { AddressInfo } from "node:net";

function fixtureText(message: unknown): string {
  const part = (message as { content?: { text?: unknown }[] } | undefined)?.content?.[0];
  assert.ok(typeof part?.text === "string");
  return part.text;
}

await test("fresh Computer Use frame metadata and helper description cannot be split by generic text compaction", () => {
  const metadata = JSON.stringify({
    frame: "current",
    elements: Array.from({ length: 35 }, (_, i) => ({
      label: `button-${i}`,
      role: "button",
      x: i,
      y: i,
      value: "value ".repeat(12),
    })),
  });
  const current = {
    role: "toolResult",
    toolName: "computer_use",
    toolCallId: "gui",
    isError: false,
    timestamp: 0,
    content: [
      { type: "text", text: metadata },
      { type: "text", text: "description ".repeat(200) },
    ],
  };
  const projected = compactToolResults([current]);
  assert.equal(fixtureText(projected[0]), metadata);
  assert.equal((JSON.parse(fixtureText(projected[0])) as { frame: string }).frame, "current");
});

function projectPayload<T>(project: (payload: unknown) => unknown, payload: T): T {
  return project(payload) as T;
}

function serverPort(address: string | AddressInfo | null): number {
  assert.ok(address && typeof address === "object");
  return address.port;
}

await test("project verification retains failures from the middle of verbose check output", () => {
  const text =
    "begin\n" +
    "ok\n".repeat(3000) +
    "ERROR broken compiler output\n" +
    "ok\n".repeat(3000) +
    "end";
  const [result] = compactToolResults([
    {
      role: "toolResult",
      toolName: "project_verify",
      isError: true,
      content: [{ type: "text", text }],
    },
  ]);
  assert.match(result.content[0].text, /ERROR broken compiler output/);
  assert.ok(result.content[0].text.length < text.length);
});

await test("model projection preserves both ends of compiler output and leaves the original intact", () => {
  const content = "error[E0599] at src/main.rs:37\n" + "x".repeat(6000) + "\nexit code 101";
  const original = [{ role: "toolResult", content: [{ type: "text", text: content }] }];
  const [message] = compactToolResults(original);
  assert.match(message.content[0].text, /^error\[E0599\]/);
  assert.match(message.content[0].text, /exit code 101$/);
  assert.ok(message.content[0].text.length < 3700);
  assert.equal(original[0].content[0].text, content);
});

await test("generic shell projection keeps a failure in the middle of verbose output", () => {
  const content =
    "starting\n" +
    "progress\n".repeat(700) +
    "ERROR: database migration failed at migrations/012.sql:48\n" +
    "progress\n".repeat(700) +
    "exit code 1";
  const original = [
    {
      role: "toolResult",
      toolName: "powershell",
      isError: true,
      content: [{ type: "text", text: content }],
    },
  ];
  const text = fixtureText(compactToolResults(original)[0]);
  assert.match(text, /migration failed at migrations\/012.sql:48/);
  assert.match(text, /exit code 1/);
  assert.ok(text.length <= 3600);
  assert.equal(fixtureText(original[0]), content);
});

await test("blocks an exhausted output budget before provider transmission", () => {
  assert.throws(() => guardLocalOutputBudget({ max_tokens: 1 }, 4096), /available context size/i);
  assert.doesNotThrow(() => guardLocalOutputBudget({ max_tokens: 1 }, 1));
  assert.doesNotThrow(() => guardLocalOutputBudget({ max_tokens: 4096 }, 4096));
});

await test("compact project search ranks multi-term evidence and caps results", async () => {
  const { RankedCodeIndex, codeChunks } = await import("../dist/project-search-ranking.js");
  const files = {
    "a.ts": "context",
    "b.ts": "unrelated\ncontext budget",
    "c.ts": "budget",
    "d.ts": "context",
    "e.ts": "context",
  };
  const index = new RankedCodeIndex(
    Object.entries(files).flatMap(([path, text]) => codeChunks(path, text)),
  );
  const result = index.search("context budget");
  assert.equal(result.length, 3);
  assert.equal(result[0].path, "b.ts");
  assert.equal(result[0].line, 2);
});

await test("Pi's real request builder never sends the exhausted local request", async () => {
  const { streamSimple, isContextOverflow } = await import("@earendil-works/pi-ai/compat");
  const { withLocalContextBudget } = await import("../dist/local-context-budget.js");
  const { createServer } = await import("node:http");
  let sent = 0;
  const server = createServer((_request, response) => {
    sent += 1;
    response.writeHead(500).end("request should not reach the server");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const model = {
      id: "local-test",
      name: "Local test",
      provider: "lmstudio",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${serverPort(server.address())}/v1`,
      contextWindow: 24576,
      maxTokens: 4096,
      input: ["text"],
      reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    const stream = await withLocalContextBudget(streamSimple)(
      model,
      {
        messages: [{ role: "user", content: "x".repeat(80_000), timestamp: Date.now() }],
      },
      { apiKey: "test" },
    );
    const result = await stream.result();
    assert.equal(result.stopReason, "error");
    assert.equal(isContextOverflow(result, model.contextWindow), true, result.errorMessage);
    assert.equal(sent, 0);
  } finally {
    server.close();
    await once(server, "close");
  }
});

await test("project search indexes actual workspace files with line references", async () => {
  const { projectPointersExtension } = await import("../dist/project-pointers.js");
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const cwd = await mkdtemp(join(tmpdir(), "pi-project-pointers-"));
  await writeFile(join(cwd, "budget.txt"), "unrelated\ncontext budget\n");
  let tool: { execute(...args: unknown[]): Promise<unknown> } | undefined;
  await projectPointersExtension(cwd)({
    registerTool(value) {
      tool = value as unknown as typeof tool;
    },
  });
  assert.ok(tool);
  const answer = await tool.execute("probe", { query: "context budget" }, undefined);
  assert.match(fixtureText(answer), /budget\.txt:2: context budget/);
});

await test(
  "Pi compacts and retries a live turn after the local budget guard",
  { timeout: 15_000 },
  async () => {
    const { createAgentSessionRuntimeWithNpmFallback } =
      await import("../dist/npm-package-fallback.js");
    const { createServer } = await import("node:http");
    const { mkdir, mkdtemp, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const received: { summary: boolean; outputBudget?: number }[] = [];
    const respond = async (
      request: import("node:http").IncomingMessage,
      response: import("node:http").ServerResponse,
    ) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const payload = JSON.parse(body) as {
        messages: unknown;
        max_completion_tokens?: number;
        max_tokens?: number;
      };
      const text = JSON.stringify(payload.messages);
      const summary = text.includes("# Conversation") || text.includes("Summarize");
      const outputBudget = payload.max_completion_tokens ?? payload.max_tokens;
      received.push({ summary, ...(outputBudget === undefined ? {} : { outputBudget }) });
      const promptTokens = received.length === 1 ? 19500 : 1000;
      const chunk = { id: "test", object: "chat.completion.chunk", created: 1, model: "swift" };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        "data: " +
          JSON.stringify({
            ...chunk,
            choices: [
              {
                index: 0,
                delta: { content: summary ? "Summary of old work" : "Done" },
                finish_reason: null,
              },
            ],
          }) +
          "\n\n",
      );
      response.write(
        "data: " +
          JSON.stringify({
            ...chunk,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: 4,
              total_tokens: promptTokens + 4,
            },
          }) +
          "\n\n",
      );
      response.end("data: [DONE]\n\n");
    };
    const server = createServer((request, response) => {
      respond(request, response).catch(() => response.destroy());
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const agentDir = await mkdtemp(join(tmpdir(), "pi-budget-recovery-"));
      const cwd = join(agentDir, "workspace");
      await mkdir(cwd);
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify({
          packages: [],
          defaultProvider: "lmstudio",
          defaultModel: "swift",
          cacheWarming: "off",
          compaction: { enabled: true, reserveTokens: 1024, keepRecentTokens: 128 },
        }),
      );
      await writeFile(
        join(agentDir, "models.json"),
        JSON.stringify({
          providers: {
            lmstudio: {
              baseUrl: `http://127.0.0.1:${serverPort(server.address())}/v1`,
              api: "openai-completions",
              apiKey: "local",
              models: [{ id: "swift", contextWindow: 24576, maxTokens: 4096, input: ["text"] }],
            },
          },
        }),
      );
      const { session } = await createAgentSessionRuntimeWithNpmFallback({
        cwd,
        agentDir,
        tools: [],
      });
      await session.prompt("First task " + "previous project detail ".repeat(300));
      await session.prompt("Second task " + "new project detail ".repeat(500));
      assert.ok(session.sessionManager.getBranch().some((entry) => entry.type === "compaction"));
      assert.equal(received.filter((request) => request.summary).length, 1);
      assert.equal(received.at(-1)?.summary, false);
      assert.ok(
        received.every(
          (request) => request.outputBudget === undefined || request.outputBudget >= 256,
        ),
      );
    } finally {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }
  },
);

await test("small local windows leave a practical summary reserve and compactable history", async () => {
  const { configureLocalCompaction } = await import("../dist/local-context-budget.js");
  const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const model = {
    id: "swift",
    provider: "lmstudio",
    baseUrl: "http://127.0.0.1:1235/v1",
    api: "openai-completions",
    contextWindow: 24576,
  };
  const settings = SettingsManager.fromStorage({
    withLock(_scope, callback) {
      callback("{}");
    },
  });
  configureLocalCompaction(settings, model);
  assert.deepEqual(settings.getCompactionSettings(model), {
    enabled: true,
    reserveTokens: 7373,
    keepRecentTokens: 4423,
  });
  const small = { ...model, contextWindow: 8192 };
  configureLocalCompaction(settings, small);
  assert.deepEqual(settings.getCompactionSettings(small), {
    enabled: true,
    reserveTokens: 3277,
    keepRecentTokens: 819,
  });
  const explicit = SettingsManager.fromStorage({
    withLock(_scope, callback) {
      callback('{"compaction":{"keepRecentTokens":256}}');
    },
  });
  configureLocalCompaction(explicit, model);
  assert.equal(explicit.getCompactionSettings(model).keepRecentTokens, 256);
});

await test("a large local window keeps pi's window-based compaction defaults", async () => {
  const { configureLocalCompaction } = await import("../dist/local-context-budget.js");
  const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const model = {
    id: "inkling",
    provider: "strata",
    baseUrl: "http://127.0.0.1:47831/v1",
    api: "openai-completions",
    contextWindow: 204_800,
  };
  const settings = SettingsManager.fromStorage({
    withLock(_scope, callback) {
      callback("{}");
    },
  });
  configureLocalCompaction(settings, model);
  assert.deepEqual(settings.getCompactionSettings(model), {
    enabled: true,
    reserveTokens: Math.ceil(204_800 * 0.3),
    keepRecentTokens: Math.floor(204_800 * 0.18),
  });

  // An explicit user reserve still wins: the threshold belongs to the user and the model window.
  const explicit = SettingsManager.fromStorage({
    withLock(_scope, callback) {
      callback('{"compaction":{"reserveTokens":12345}}');
    },
  });
  configureLocalCompaction(explicit, model);
  assert.equal(explicit.getCompactionSettings(model).reserveTokens, 12345);
});

await test("local overflow creates a bounded summary without asking the model", async () => {
  const { localOverflowCompactionExtension } = await import("../dist/local-context-budget.js");
  let handler: (
    event: unknown,
    ctx: unknown,
  ) => { compaction: { summary: string; firstKeptEntryId: string } };
  let compactFailed: (event: unknown, ctx: unknown) => void;
  await localOverflowCompactionExtension({
    on(event, callback) {
      if (event === "session_before_compact") handler = callback as unknown as typeof handler;
      if (event === "session_compact_failed")
        compactFailed = callback as unknown as typeof compactFailed;
    },
  });
  const model = { api: "openai-completions", baseUrl: "http://127.0.0.1:1235/v1" };
  const event = {
    reason: "overflow",
    signal: new AbortController().signal,
    preparation: {
      firstKeptEntryId: "retain",
      tokensBefore: 23000,
      messagesToSummarize: [
        { role: "user", content: "Fix the compiler errors." },
        {
          role: "toolResult",
          toolName: "bash",
          isError: true,
          content: [{ type: "text", text: "error[E0599] in src/main.rs\n" + "x".repeat(20_000) }],
        },
      ],
      turnPrefixMessages: [],
      fileOps: { read: new Set(["src/main.rs"]), edited: new Set(), written: new Set() },
    },
  };
  const { compaction } = handler(event, { model });
  assert.equal(compaction.firstKeptEntryId, "retain");
  assert.match(compaction.summary, /Fix the compiler errors/);
  assert.match(compaction.summary, /error\[E0599\]/);
  const threshold = { ...event, reason: "threshold" };
  assert.equal(handler(threshold, { model }), undefined);
  assert.ok(
    handler(threshold, { model: { ...model, contextWindow: 12_288 } })?.compaction.summary.length <=
      1500,
  );
  assert.ok(compactFailed!);
  compactFailed!(
    {
      reason: "threshold",
      errorMessage:
        "Auto-compaction failed: Summary failed: generation hit the token cap and the summary is incomplete",
    },
    { model },
  );
  assert.match(handler(threshold, { model }).compaction.summary, /Fix the compiler errors/);
  assert.ok(compaction.summary.length < 6000);
  // A local overflow summary must carry blocked actions and dead ends forward.
  const repeated = Array.from({ length: 5 }, (_, index) => ({
    role: "assistant",
    content: [
      {
        type: "toolCall",
        name: "bash",
        arguments: {
          command: `Invoke-WebRequest -Uri "https://packages.unity.com/com.unity.animation.rigging/-/v${index}.tgz"`,
        },
      },
    ],
  }));
  const withBlocked = handler(
    {
      ...event,
      preparation: {
        ...event.preparation,
        messagesToSummarize: [
          { role: "user", content: "Fix the compiler errors." },
          ...repeated,
          {
            role: "toolResult",
            toolName: "bash",
            isError: true,
            content: [
              {
                type: "text",
                text: "Search for 7108fe28 already ran 5 different ways with no new result; this variant is blocked.",
              },
            ],
          },
        ],
      },
    },
    { model },
  ).compaction.summary;
  assert.match(withBlocked, /Blocked actions/);
  assert.match(withBlocked, /Known dead ends/);
  assert.match(withBlocked, /not runtime proof/);
  let summary = compaction.summary;
  for (let turn = 0; turn < 5; turn++) {
    summary = handler(
      {
        ...event,
        preparation: {
          ...event.preparation,
          previousSummary: summary,
          messagesToSummarize: [
            { role: "user", content: `Follow-up ${turn} ` + "data ".repeat(180) },
          ],
        },
      },
      { model },
    ).compaction.summary;
  }
  assert.match(summary, /^Initial user request: Fix the compiler errors\.$/m);
  assert.match(summary, /Follow-up 4/);
  const compactSmall = handler(
    {
      ...event,
      preparation: {
        ...event.preparation,
        previousSummary: summary,
        messagesToSummarize: Array.from({ length: 8 }, (_, index) => ({
          role: "assistant",
          content: "long detail ".repeat(110) + `result-${index}`,
        })),
      },
    },
    { model: { ...model, contextWindow: 8192 } },
  ).compaction.summary;
  assert.ok(compactSmall.length <= 1500);
  assert.match(compactSmall, /Fix the compiler errors/);
  assert.match(compactSmall, /result-7/);
  assert.match(compactSmall, /Read files: src\/main\.rs/);
  assert.equal(handler({ ...event, reason: "manual" }, { model }), undefined);
  // Capability, not hostname: a small cloud window still gets the bounded summary, a large one
  // keeps Pi's own compaction.
  assert.equal(
    handler(event, {
      model: { ...model, baseUrl: "https://example.com", contextWindow: 200_000 },
    }),
    undefined,
  );
  assert.ok(
    handler(event, {
      model: { ...model, baseUrl: "https://example.com", contextWindow: 12_288 },
    })?.compaction.summary,
  );
});

await test("Cargo projection retains diagnostics and paths from the middle of long output", () => {
  const raw =
    "Checking sysmon\n" +
    "irrelevant build output\n".repeat(250) +
    "error[E0599]: method missing\n --> src/main.rs:37:9\n" +
    "  help: use another API\n" +
    "irrelevant diagnostic detail\n".repeat(250) +
    "error: could not compile `sysmon` due to 1 previous error\nexit code 101";
  const original = [
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "build",
          name: "bash",
          arguments: { command: "cargo check --offline 2>&1" },
        },
      ],
    },
    {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "build",
      content: [{ type: "text", text: raw }],
    },
  ];
  const summary = fixtureText(compactToolResults(original)[1]);
  assert.match(summary, /error\[E0599\]: method missing/);
  assert.match(summary, /src\/main\.rs:37:9/);
  assert.match(summary, /could not compile/);
  assert.match(summary, /exit code 101/);
  assert.ok(summary.length < 1000);
  assert.equal(fixtureText(original[1]), raw);
});

await test("Pi GUI activates tool_search while keeping deferred schemas out of the initial loadout", async () => {
  const { piAddonExtensions } = await import("../dist/pi-addon-extensions.js");
  const { createAgentSessionRuntimeWithNpmFallback } =
    await import("../dist/npm-package-fallback.js");
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const cwd = await mkdtemp(join(tmpdir(), "pi-deferred-tool-test-"));
  await writeFile(join(cwd, "settings.json"), '{"packages":[]}');
  const { session } = await createAgentSessionRuntimeWithNpmFallback({
    cwd,
    agentDir: cwd,
    resourceLoaderOptions: {
      extensionFactories: [
        ...piAddonExtensions(),
        {
          name: "test-tool",
          factory(pi) {
            pi.registerTool({
              name: "test_scheduled_task",
              label: "Schedule task",
              description: "Schedule a recurring task",
              exposure: "deferred",
              parameters: { type: "object", properties: {} },
              async execute() {
                return { content: [], details: undefined };
              },
            });
          },
        },
      ],
    },
  });
  assert.ok(session.getActiveToolNames().includes("tool_search"));
  assert.ok(!session.getActiveToolNames().includes("grep"));
  const searchTool = session.getAllTools().find((tool) => tool.name === "tool_search");
  assert.match(searchTool?.description ?? "", /Find deferred tools/);
  assert.ok((searchTool?.description?.length ?? 0) <= 160);
  assert.deepEqual((searchTool?.parameters as { required?: string[] } | undefined)?.required, [
    "query",
  ]);
  assert.ok(
    session.getAllTools().some((tool) => tool.name === "grep" && tool.exposure === "deferred"),
  );
  assert.ok(!session.getActiveToolNames().includes("test_scheduled_task"));
  assert.ok(session.getAllTools().some((tool) => tool.name === "test_scheduled_task"));
});

await test("local projection shortens only Pi's built-in documentation and preserves its paths", async () => {
  const { compactPiDocs } = await import("../dist/local-context-budget.js");
  const docs =
    "<docs>\nPi documentation (read only when the user asks about pi itself, its SDK, extensions, themes, skills, or TUI):\n" +
    "- Main documentation: C:/pi/README.md\n- Additional docs: C:/pi/docs\n- Examples: C:/pi/examples (extensions, custom tools, SDK)\n" +
    "- When asked about: " +
    "long built-in topic list ".repeat(60) +
    "\n</docs>";
  const input = [
    { role: "system", sections: { docs, rules: "Project rules" } },
    { role: "system", sections: { docs: "User-defined documentation" } },
  ];
  const output = projectMessages(compactPiDocs, input);
  assert.ok(output[0].sections.docs.length < docs.length / 2);
  for (const path of ["C:/pi/README.md", "C:/pi/docs", "C:/pi/examples"]) {
    assert.ok(output[0].sections.docs.includes(path));
  }
  assert.equal(output[0].sections.rules, "Project rules");
  assert.equal(input[0].sections.docs, docs);
  assert.equal(output[1], input[1]);
});

await test("local tool prompt removes only repeated built-in snippets with matching schemas", async () => {
  const { compactToolPrompt } = await import("../dist/local-context-budget.js");
  const tools =
    "<tools>\n- read: Read file contents\n- edit: Follow a project-specific rule\n- custom: Find diagrams\n\nIn addition to the tools above, you may have access to other custom tools depending on the project.\n</tools>";
  const input = [
    {
      role: "system",
      sections: { tools },
      toolsAdded: [{ name: "read", description: "Read file contents" }],
    },
  ];
  const [message] = projectMessages(compactToolPrompt, input);
  assert.doesNotMatch(message.sections.tools, /Read file contents/);
  assert.match(message.sections.tools, /project-specific rule/);
  assert.match(message.sections.tools, /Find diagrams/);
  assert.equal(input[0].sections.tools, tools);
});

await test("duplicate read projection keeps the latest identical read and preserves revisions and ranges", async () => {
  const { compactRepeatedReads } = await import("../dist/local-context-budget.js");
  const original = "source line\n".repeat(130);
  const changed = original + "changed";
  const input = [];
  for (const [id, offset, text] of [
    ["rev1", 1, changed],
    ["a", 1, original],
    ["a2", 1, original],
    ["other-range", 2, original],
  ]) {
    input.push(
      {
        role: "assistant",
        content: [
          { type: "toolCall", id, name: "read", arguments: { path: "src/main.rs", offset } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "read",
        isError: false,
        content: [{ type: "text", text }],
      },
    );
  }
  const output = projectMessages(compactRepeatedReads, input);
  assert.equal(output[1], input[1]);
  assert.match(fixtureText(output[3]), /identical later read/i);
  assert.equal(output[5], input[5]);
  assert.equal(output[7], input[7]);
  assert.equal(input[3].content[0].text, original);
});

await test("successful matching Cargo check supersedes only its older failed diagnostics in the projection", async () => {
  const { compactResolvedCargoChecks } = await import("../dist/local-context-budget.js");
  const commands = [
    [
      "a",
      "cargo check --offline -p first",
      "error[E0308]: mismatch\nerror: could not compile first",
      true,
    ],
    [
      "b",
      "cargo check --offline -p other",
      "error[E0308]: mismatch\nerror: could not compile other",
      true,
    ],
    [
      "c",
      "cargo check --offline -p first",
      "Checking first v0.1.0\nFinished dev profile [unoptimized] target(s) in 0.12s",
      false,
    ],
  ];
  const input = commands.flatMap(([id, command, text, isError]) => [
    {
      role: "assistant" as const,
      content: [{ type: "toolCall", id, name: "bash", arguments: { command } }],
    },
    {
      role: "toolResult" as const,
      toolName: "bash",
      toolCallId: id,
      isError,
      content: [{ type: "text", text }],
    },
  ]);
  const output = projectMessages(compactResolvedCargoChecks, input);
  assert.match(fixtureText(output[1]), /later successful Cargo check/i);
  assert.equal(output[3], input[3]);
  assert.equal(output[5], input[5]);
  assert.match(fixtureText(input[1]), /E0308/);
  const piped = input.map((message) =>
    message.role === "assistant"
      ? {
          ...message,
          content: message.content.map((call) => ({
            ...call,
            arguments: { command: call.arguments.command + " | tail" },
          })),
        }
      : message,
  );
  assert.deepEqual(projectMessages(compactResolvedCargoChecks, piped), piped);
});

await test("Cargo warnings are summarized before the generic size limit", () => {
  const text =
    "Checking sysmon v0.1.0\n" +
    "warning: unused variable: n\n --> src/main.rs:10:5\n" +
    "build detail\n".repeat(180) +
    "Finished dev profile [unoptimized] target(s) in 0.12s";
  assert.ok(text.length < 3600);
  const result = {
    role: "toolResult",
    toolName: "bash",
    toolCallId: "report",
    content: [{ type: "text", text }],
  };
  const input = (command: string) => [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "report", name: "bash", arguments: { command } }],
    },
    result,
  ];
  const projected = fixtureText(compactToolResults(input("cargo check"))[1]);
  assert.match(projected, /src\/main.rs:10:5/);
  assert.match(projected, /Finished dev/);
  assert.ok(projected.length < 500);
  for (const command of ["cat report.txt", "cargo test", "cargo check && cat report.txt"]) {
    assert.equal(compactToolResults(input(command))[1], result);
  }
});

await test("quiet Cargo runs compact repeated unused-variable snippets and preserve program output", () => {
  const warnings = Array.from({ length: 16 }, (_, index) => {
    const name = `n${index}`;
    return `warning: unused variable: \`${name}\`\r\n --> src\\main.rs:${index}:5\r\n  |\r\n${index} | let ${name} = value();\r\n  |     ^^ help: if this is intentional, prefix it with an underscore: \`_${name}\`\r\n\r\n`;
  }).join("");
  const stdout = "warning: my program warning\r\n  | program output\r\n81\r\n";
  const text = warnings + stdout;
  const result = {
    role: "toolResult",
    toolName: "bash",
    toolCallId: "run",
    isError: false,
    content: [{ type: "text", text }],
  };
  const input = (command: string) => [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "run", name: "bash", arguments: { command } }],
    },
    result,
  ];
  const projected = fixtureText(compactToolResults(input("cargo run --offline -q"))[1]);
  assert.ok(projected.length < text.length / 2);
  assert.match(projected, /n15.*src\\main\.rs:15:5/);
  assert.ok(projected.endsWith(stdout));
  assert.equal(result.content[0].text, text);
  assert.equal(compactToolResults(input("cargo run -q | tail"))[1], result);
  const withExit = input('cargo run --offline -q 2>&1; echo "exit=$?"');
  withExit[1] = { ...result, content: [{ type: "text", text: text + "exit=0\n" }] };
  const projectedWithExit = fixtureText(compactToolResults(withExit)[1]);
  assert.ok(projectedWithExit.length < text.length / 2);
  assert.ok(projectedWithExit.endsWith(stdout + "exit=0\n"));
  withExit[1] = { ...result, content: [{ type: "text", text: text + "exit=1\n" }] };
  assert.equal(compactToolResults(withExit)[1], withExit[1]);
});
await test("local payload removes duplicated edit constraints while preserving the schema and custom tools", async () => {
  const { compactLocalToolSchemas } = await import("../dist/local-context-budget.js");
  const oldText = {
    type: "string",
    description:
      "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
  };
  const edits = {
    type: "array",
    description:
      "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
    items: { type: "object", required: ["oldText"], properties: { oldText } },
  };
  const edit = {
    type: "function",
    function: {
      name: "edit",
      description:
        "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
      parameters: { properties: { edits } },
    },
  };
  const custom = { ...edit, function: { ...edit.function, description: "Custom edit" } };
  const payload = { tools: [edit, custom], max_tokens: 400 };
  const result = projectPayload(compactLocalToolSchemas, payload);
  const projected = result.tools[0].function.parameters.properties.edits;
  assert.equal(
    projected.description,
    "One or more replacements, matched against the original file, not incrementally.",
  );
  assert.deepEqual(projected.items.required, ["oldText"]);
  assert.equal(projected.items.properties.oldText.description, "Exact original text to replace.");
  assert.equal(result.tools[1], custom);
  assert.equal(payload.tools[0].function.parameters.properties.edits, edits);
});
await test("local grep schema preserves search controls and shortens repeated wording", async () => {
  const { compactLocalToolSchemas } = await import("../dist/local-context-budget.js");
  const { createGrepToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const { name, description, parameters } = createGrepToolDefinition(".");
  const tool = { type: "function", function: { name, description, parameters } };
  const compact = projectPayload(compactLocalToolSchemas, { tools: [tool] }).tools[0]!.function;
  assert.ok(JSON.stringify(compact).length < JSON.stringify(tool.function).length - 150);
  assert.deepEqual(compact.parameters.required, parameters.required);
  const originalProperties = parameters.properties as Record<string, { type: string }>;
  const projectedProperties = compact.parameters.properties as Record<
    string,
    { type: string; description: string }
  >;
  for (const key of Object.keys(originalProperties)) {
    assert.equal(projectedProperties[key]?.type, originalProperties[key]?.type);
  }
  assert.match(projectedProperties.context?.description ?? "", /before and after/);
  assert.match(projectedProperties.literal?.description ?? "", /default false/);
  assert.equal(tool.function.parameters, parameters);
});
await test("local tool discovery omits descriptions only when the same schema is in the request", async () => {
  const { compactToolDiscoveryPayload } = await import("../dist/local-context-budget.js");
  const text =
    "Loaded 2 tools. They are available from your next call:\n- grep: Search sources\n- other: Inspect records";
  const result = { role: "tool", tool_call_id: "search", content: text };
  const request = {
    tools: [
      { type: "function", function: { name: "grep", description: "Search sources\nMore details" } },
    ],
    messages: [
      { role: "assistant", tool_calls: [{ id: "search", function: { name: "tool_search" } }] },
      result,
    ],
  };
  const compact = projectPayload(compactToolDiscoveryPayload, request);
  assert.equal(compact.messages[1].content, text.replace("- grep: Search sources", "- grep"));
  assert.equal(request.messages[1], result);
  assert.equal(
    projectPayload(compactToolDiscoveryPayload, { ...request, tools: [] }).messages[1],
    result,
  );
});
await test("clipped file reads locate omitted lines relative to the requested offset", () => {
  const text = Array.from(
    { length: 90 },
    (_, index) => `line ${index + 70} ${"x".repeat(80)}`,
  ).join("\n");
  const input = [
    {
      role: "assistant",
      content: [
        { type: "toolCall", id: "r", name: "read", arguments: { path: "src/main.rs", offset: 70 } },
      ],
    },
    { role: "toolResult", toolCallId: "r", toolName: "read", content: [{ type: "text", text }] },
  ];
  const projected = fixtureText(compactToolResults(input)[1]);
  const lines = projected.split("\n");
  const notice = lines.findIndex((line) => line.includes("File lines"));
  assert.ok(notice > 0);
  const before = Number(lines[notice - 1].match(/^line (\d+) /)[1]);
  const after = Number(lines[notice + 1].match(/^line (\d+) /)[1]);
  assert.match(lines[notice], new RegExp(`File lines ${before + 1}–${after - 1} omitted`));
  assert.match(lines[notice], /read with offset and limit/);
  assert.ok(projected.length <= 3600);
  assert.equal(fixtureText(input[1]), text);
});
await test("clipped file reads keep an essence of headings and signatures from the omitted region", () => {
  const filler = (label: string) =>
    Array.from({ length: 12 }, (_, index) => `${label} paragraph ${index} ${"prose ".repeat(22)}`);
  const text = [
    "# Susuki API",
    ...filler("intro"),
    "## Game loop",
    "export interface GameState { score: number }",
    ...filler("loop"),
    "### Search",
    ...filler("search"),
    "## Examples",
    ...filler("examples"),
  ].join("\n");
  assert.ok(text.length > 6000);
  const input = [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "ess", name: "read", arguments: { path: "docs/API.md" } }],
    },
    { role: "toolResult", toolCallId: "ess", toolName: "read", content: [{ type: "text", text }] },
  ];
  const projected = fixtureText(compactToolResults(input)[1]);
  const notice = projected.split("\n").find((line) => line.includes("File lines"));
  assert.ok(notice);
  assert.match(notice, /## Game loop/);
  assert.match(notice, /### Search/);
  assert.match(notice, /export interface GameState/);
  assert.match(notice, /Essence of omitted region/);
  assert.ok(projected.length <= 3600);
  assert.equal(fixtureText(input[1]), text);
});
await test("clipped shell output keeps key lines from the omitted middle instead of only a marker", () => {
  const lines = [
    "build started",
    ...Array.from({ length: 120 }, (_, index) => `progress step ${index} ${"noise ".repeat(18)}`),
    "summary: 3 checks failed",
    ...Array.from({ length: 120 }, (_, index) => `more noise ${index} ${"pad ".repeat(18)}`),
    "done in 41s",
  ];
  const text = lines.join("\n");
  assert.ok(text.length > 8000);
  const input = [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "sh", name: "bash", arguments: { command: "npm test" } }],
    },
    { role: "toolResult", toolCallId: "sh", toolName: "bash", content: [{ type: "text", text }] },
  ];
  const projected = fixtureText(compactToolResults(input)[1]);
  const marker = projected.split("\n").find((line) => line.includes("Middle omitted"));
  assert.ok(marker);
  assert.match(marker, /Essence of omitted region/);
  assert.match(marker, /summary: 3 checks failed/);
  assert.ok(projected.length <= 3600);
});
await test("local read schema recommends direct ranges when line numbers are known", async () => {
  const { compactLocalToolSchemas } = await import("../dist/local-context-budget.js");
  const { createReadToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const { name, description, parameters } = createReadToolDefinition(".");
  const tool = { type: "function", function: { name, description, parameters } };
  const compact = projectPayload(compactLocalToolSchemas, { tools: [tool] }).tools[0]!.function;
  assert.match(compact.description, /known lines directly with offset and limit/);
  assert.match(compact.description, /50KB/);
  assert.ok(compact.description.length < description.length);
  assert.equal(compact.parameters, parameters);
});
await test("a fresh read keeps a moderate result intact when recent usage leaves ample headroom", () => {
  const text = "long source line\n".repeat(700);
  const call = {
    role: "assistant",
    usage: { totalTokens: 1800 },
    content: [{ type: "toolCall", id: "file", name: "read", arguments: { path: "source.ts" } }],
  };
  const result = {
    role: "toolResult",
    toolName: "read",
    toolCallId: "file",
    isError: false,
    content: [{ type: "text", text }],
  };
  assert.equal(compactToolResults([call, result], 24576)[1], result);
  assert.notEqual(compactToolResults([call, result], 4096)[1], result);
  assert.notEqual(
    compactToolResults([{ ...call, usage: { totalTokens: 18000 } }, result], 24576)[1],
    result,
  );
  assert.notEqual(
    compactToolResults([call, result, { role: "user", content: "next task" }], 24576)[1],
    result,
  );
});
await test("recovers an omitted portion of a saved tool result by call ID", async () => {
  const { savedToolOutput } = await import("../dist/transcript-output.js");
  const text = "header" + "x".repeat(5000) + "only-once-value";
  const branch = [
    {
      type: "message",
      message: { role: "toolResult", toolCallId: "once", content: [{ type: "text", text }] },
    },
  ];
  assert.match(
    savedToolOutput(branch as unknown as Parameters<typeof savedToolOutput>[0], "once", 5006, 40),
    /only-once-value/,
  );
  assert.match(savedToolOutput([], "once", 0, 40), /current branch/);
  const saved = branch as unknown as Parameters<typeof savedToolOutput>[0];
  assert.match(savedToolOutput(saved, "once", 0), /^Saved output \(0–255 of /);
  assert.match(savedToolOutput(saved, "once", 0, 1000), /^Saved output \(0–999 of /);
});
await test("small windows keep space for answering after recovering saved shell output", () => {
  const source = "x".repeat(12000);
  const messages = [
    { role: "system", toolsAdded: [{ name: "tool_search" }] },
    {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "once",
      content: [{ type: "text", text: source }],
    },
    {
      role: "toolResult",
      toolName: "transcript_output",
      toolCallId: "recover",
      content: [{ type: "text", text: "y".repeat(800) }],
    },
  ];
  const compact = compactToolResults(messages, 8192);
  assert.ok(fixtureText(compact[1]).length <= 1800);
  assert.match(fixtureText(compact[1]), /transcript_output.*once/);
  assert.match(fixtureText(compact[1]), /tool_search.*transcript_output.*limit.*1/);
  assert.equal(compact[2], messages[2]);
  assert.ok(fixtureText(compactToolResults(messages, 24576)[1]).length > 1800);
});
await test("local Bash schema guides project-scoped searches without changing command options", async () => {
  const { compactLocalToolSchemas } = await import("../dist/local-context-budget.js");
  const { createBashToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const { name, description, parameters } = createBashToolDefinition(".");
  const tool = { type: "function", function: { name, description, parameters } };
  const compact = projectPayload(compactLocalToolSchemas, { tools: [tool] }).tools[0]!.function;
  assert.match(compact.description, /Keep file searches inside the project/);
  assert.match(compact.description, /full output.*temp file/);
  assert.equal(compact.parameters, parameters);
});
await test("addressed transcript search keeps explicit limits and searches for other named tools", async () => {
  const { prioritizeTranscriptOutputSearch } = await import("../dist/pi-addon-extensions.js");
  const query = { query: "transcript_output read saved bash output by character offset" };
  assert.deepEqual(prioritizeTranscriptOutputSearch(query, ["transcript_output", "grep"]), {
    query: "transcript_output",
    limit: 1,
  });
  const multiple = { query: "transcript_output and grep" };
  assert.equal(prioritizeTranscriptOutputSearch(multiple, ["transcript_output", "grep"]), multiple);
  const explicit = { ...query, limit: 4 };
  assert.equal(prioritizeTranscriptOutputSearch(explicit, ["transcript_output", "grep"]), explicit);
  assert.equal(prioritizeTranscriptOutputSearch(query, ["grep"]), query);
});
await test("reasoning projection keeps current reasoning and structured signatures without mutating history", async () => {
  const { compactReasoningHistory } = await import("../dist/local-context-budget.js");
  const thought = {
    type: "thinking",
    thinking: "previous thought",
    thinkingSignature: "reasoning_content",
  };
  const structured = { ...thought, thinkingSignature: "structured-details" };
  const reply = { type: "text", text: "keep this" };
  const input = [
    { role: "assistant", content: [thought, structured, reply] },
    { role: "user", content: "next task" },
    { role: "assistant", content: [thought, reply] },
    { role: "assistant", content: [thought, reply] },
  ];
  const projected = projectMessages(compactReasoningHistory, input);
  assert.deepEqual(projected[0]?.content, [structured, reply]);
  assert.deepEqual(projected[2]?.content, [reply]);
  assert.equal(projected[3], input[3]);
  assert.deepEqual(input[0]?.content, [thought, structured, reply]);
  assert.deepEqual(
    projectMessages(compactReasoningHistory, [...input, { role: "user", content: "new" }])[3]
      ?.content,
    [reply],
  );
});

await test("local system rules shorten built-in guidance and retain project policy verbatim", async () => {
  const { compactBuiltinRules } = await import("../dist/local-context-budget.js");
  const project = "<project_context>\nNever modify fixtures without approval.\n</project_context>";
  const customRule = "- For this repo run cargo check --locked.";
  const rules = [
    "<rules>",
    "- Use read to examine files instead of cat or sed.",
    "- When changing multiple separate locations in one file, use one edit call with multiple entries in edits[] instead of multiple edit calls",
    customRule,
    "</rules>",
  ].join("\n");
  const input = [{ role: "system", sections: { rules, project_context: project } }];
  const [result] = projectMessages(compactBuiltinRules, input);
  assert.ok(result.sections.rules.length < rules.length - 55);
  assert.match(result.sections.rules, /Batch disjoint edits to one file in edits\[\]/);
  assert.ok(result.sections.rules.includes(customRule));
  assert.equal(result.sections.project_context, project);
  assert.equal(input[0].sections.rules, rules);
});

await test("local write description is compact and preserves its schema", async () => {
  const { compactLocalToolSchemas } = await import("../dist/local-context-budget.js");
  const { createWriteToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const { name, description, parameters } = createWriteToolDefinition(".");
  const input = { tools: [{ type: "function", function: { name, description, parameters } }] };
  const [write] = projectPayload(compactLocalToolSchemas, input).tools;
  assert.ok(write.function.description.length < description.length - 30);
  assert.match(write.function.description, /overwrite.*parent/i);
  assert.equal(write.function.parameters, parameters);
});

await test("transcript budget follows the API shape, not host or window", async () => {
  const { usesTranscriptBudget } = await import("../dist/local-context-budget.js");
  assert.equal(usesTranscriptBudget({ api: "openai-completions", contextWindow: 32_768 }), true);
  assert.equal(usesTranscriptBudget({ api: "openai-completions", contextWindow: 200_000 }), true);
  assert.equal(usesTranscriptBudget({ api: "openai-completions", contextWindow: 1_000_000 }), true);
  assert.equal(usesTranscriptBudget({ api: "anthropic-messages", contextWindow: 32_768 }), false);
});

await test("large loopback and cloud windows use the bounded projection and drop old plain reasoning history", async () => {
  const { withLocalContextBudget } = await import("../dist/local-context-budget.js");
  const baseModel = {
    api: "openai-completions",
    contextWindow: 1_000_000,
    maxTokens: 4096,
  };
  const thought = {
    type: "thinking",
    thinking: "older private thought",
    thinkingSignature: "reasoning_content",
  };
  const structured = {
    type: "thinking",
    thinking: "structured thought",
    thinkingSignature: "structured-details",
  };
  const newestThought = {
    type: "thinking",
    thinking: "newest thought",
    thinkingSignature: "reasoning_content",
  };
  const messages = [
    {
      role: "system",
      content: "",
      toolsAdded: [{ name: "tool_search", description: "Load tools", parameters: {} }],
    },
    { role: "user", content: [{ type: "text", text: "first task" }] },
    {
      role: "assistant",
      content: [thought, structured, { type: "text", text: "older answer" }],
    },
    {
      role: "toolResult",
      toolCallId: "old",
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: "X".repeat(20_000) }],
    },
    { role: "user", content: [{ type: "text", text: "second task" }] },
    { role: "assistant", content: [newestThought, { type: "text", text: "newest answer" }] },
  ];
  const original = structuredClone(messages);
  for (const baseUrl of ["http://127.0.0.1:1235/v1", "https://api.cloud-fixture.invalid/v1"]) {
    let received: unknown[] = [];
    const stream = ((_model: unknown, context: { messages: unknown[] }) => {
      received = context.messages;
      return {};
    }) as never;
    await withLocalContextBudget(stream)(
      { ...baseModel, baseUrl } as never,
      { messages } as never,
      {},
    );
    const assistant = (
      received as { role: string; content: { type: string; thinking?: string }[] }[]
    ).filter((message) => message.role === "assistant");
    assert.deepEqual(assistant[0]?.content, [structured, { type: "text", text: "older answer" }]);
    assert.ok(assistant[1]?.content.some((part) => part.thinking === "newest thought"));
    const tool = (received as { role: string; content: { type: string; text?: string }[] }[]).find(
      (message) => message.role === "toolResult",
    );
    assert.ok(tool);
    assert.ok((tool.content[0]?.text?.length ?? 0) < 4_000);
    assert.deepEqual(messages, original);
  }
});
