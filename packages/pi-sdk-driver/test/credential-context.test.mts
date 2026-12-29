import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { redactGitHubTokens, withCredentialContext } from "../dist/credential-context.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";
import { localOverflowCompactionExtension } from "../dist/local-context-budget.js";

const token = "ghp_" + "a".repeat(36); // Synthetic fixture, never a real credential.

await test("PAT projection covers nested tool arguments and keeps image bytes and clean context identities", async () => {
  type Stream = Parameters<typeof withCredentialContext>[0];
  type Context = Parameters<Stream>[1];
  let observed: Context | undefined;
  const project = withCredentialContext((_model, context) => {
    observed = context;
    return createAssistantMessageEventStream();
  });
  const image = { type: "image", mimeType: "image/png", data: "YQ==" };
  const original = {
    messages: [{ role: "user", content: [{ type: "text", text: token }, image] }],
    systemPrompt: `Credential ${token}`,
    nested: { arguments: { command: `Authorization: ${token}` } },
  };
  const model = {
    provider: "remote",
    baseUrl: "https://example.invalid/v1",
  } as Parameters<Stream>[0];
  await project(model, original as unknown as Context);
  assert.equal(JSON.stringify(observed).includes(token), false);
  assert.equal(JSON.stringify(original).includes(token), true);
  const safe = observed as unknown as typeof original;
  assert.equal(safe.messages[0]?.content[1], image);
  const clean = { messages: [{ role: "user", content: "Ordinary code" }] } as unknown as Context;
  await project(model, clean);
  assert.equal(observed, clean);
});

await test("fine-grained and OAuth GitHub tokens are masked without hiding short code examples", () => {
  const values = ["github_pat_" + "x".repeat(80), "gho_" + "x".repeat(36), token];
  const safe = redactGitHubTokens(values.join(" ") + " ghp_example");
  assert.ok(values.every((value) => !safe.includes(value)));
  assert.match(safe, /ghp_example/);
});

await test("ordinary and native compaction requests hide PAT while native history stays intact", async () => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      request.setEncoding("utf8");
      let raw = "";
      for await (const chunk of request) raw += String(chunk);
      requests.push(raw);
      const echoed = raw.includes(token) ? token : "[REDACTED_GITHUB_TOKEN]";
      const text = `## Goal\nKeep the original task.\n## Progress\nDone. Credential: ${echoed}`;
      response.setHeader("content-type", "text/event-stream");
      response.end(
        [
          { choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
          {
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 4000, completion_tokens: 20, total_tokens: 4020 },
          },
        ]
          .map(
            (chunk) => `data: ${JSON.stringify({ id: "fixture", model: "local", ...chunk })}\n\n`,
          )
          .join("") + "data: [DONE]\n\n",
      );
    })().catch(() => response.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-secret-context-"));
    const cwd = await mkdtemp(join(tmpdir(), "pi-secret-workspace-"));
    await writeFile(join(agentDir, "auth.json"), "{}");
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          strata: {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            api: "openai-completions",
            apiKey: "LOCAL_TEST_CANARY",
            models: [{ id: "local", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
          },
        },
      }),
    );
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "strata",
        defaultModel: "local",
        packages: [],
        cacheWarming: "off",
        compaction: { enabled: false, reserveTokens: 256, keepRecentTokens: 32 },
      }),
    );
    const { session } = await createAgentSessionRuntimeWithNpmFallback({
      cwd,
      agentDir,
      tools: [],
      sessionManager: SessionManager.inMemory(cwd),
    });
    try {
      await session.prompt(
        `Credential ${token}. Keep this task. ` + "Project detail. ".repeat(300),
      );
      await session.prompt("Continue the task. " + "Current detail. ".repeat(100));
      await session.compact();
      assert.ok(requests.length >= 3, "ordinary request and real native summary request both ran");
      assert.ok(
        requests.every((body) => !body.includes(token)),
        "PAT must not reach the model",
      );
      assert.ok(requests.some((body) => body.includes("[REDACTED_GITHUB_TOKEN]")));
      const branch = session.sessionManager.getEntries();
      assert.ok(
        branch.some(
          (entry) => entry.type === "message" && JSON.stringify(entry.message).includes(token),
        ),
        "original user history is retained, not rewritten",
      );
      const summaries = branch.filter((entry) => entry.type === "compaction");
      assert.ok(summaries.length > 0);
      assert.ok(summaries.every((entry) => !entry.summary.includes(token)));
    } finally {
      session.dispose();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await test("deterministic overflow recovery does not copy a PAT into its new summary", async () => {
  let handler!: (event: unknown, ctx: unknown) => { compaction: { summary: string } };
  await localOverflowCompactionExtension({
    on(name, callback) {
      if (name === "session_before_compact") handler = callback as unknown as typeof handler;
    },
  });
  const result = handler(
    {
      reason: "overflow",
      signal: new AbortController().signal,
      preparation: {
        firstKeptEntryId: "retained",
        tokensBefore: 24000,
        messagesToSummarize: [{ role: "user", content: `Publish using ${token}` }],
        turnPrefixMessages: [],
        previousSummary: `Earlier credential ${token}`,
        fileOps: { read: new Set(), edited: new Set(), written: new Set() },
      },
    },
    { model: { api: "openai-completions", baseUrl: "http://127.0.0.1:1235/v1" } },
  );
  assert.equal(result.compaction.summary.includes(token), false);
  assert.match(result.compaction.summary, /REDACTED_GITHUB_TOKEN/);
});
