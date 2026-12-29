import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createAssistantMessageEventStream,
  isRetryableAssistantError,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import type { SessionDriverEvent } from "@pi-gui/session-driver";
import { JsonCatalogStore } from "@pi-gui/catalogs/node";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";

function errorMessage(errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "retry-test",
    model: "scripted",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  };
}

type StreamModel = Parameters<AgentSessionRuntime["session"]["agent"]["streamFunction"]>[0];

function response(model: StreamModel, text: string, error?: string) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: error ? "error" : "stop",
    ...(error ? { errorMessage: error } : {}),
    timestamp: Date.now(),
  };
  stream.push({ type: "start", partial: { ...message, content: [] } });
  if (text) stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
  if (error) stream.push({ type: "error", reason: "error", error: message });
  else stream.push({ type: "done", reason: "stop", message });
  return stream;
}

async function fixture(
  t: TestContext,
  failures: readonly string[],
  options: { readonly retry?: Record<string, unknown>; readonly baseUrl?: string } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-retry-status-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "workspace");
  await mkdir(agentDir);
  await mkdir(cwd);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Retry status tests must never use the network");
  });
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      compaction: { enabled: false },
      cacheWarming: "off",
      ...(options.retry === undefined ? {} : { retry: options.retry }),
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "retry-test": {
          baseUrl: options.baseUrl ?? "http://127.0.0.1:9/never-contact",
          apiKey: "LOCAL_TEST_CANARY",
          api: "openai-completions",
          models: [{ id: "scripted", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
        },
      },
    }),
  );
  let requests = 0;
  const failuresSeen: string[] = [];
  const driver = new PiSdkDriver({
    agentDir,
    catalogStorage: new JsonCatalogStore({ catalogFilePath: join(root, "catalogs.json") }),
    createAgentSessionRuntimeImpl: async (createOptions) => {
      const runtime = await createAgentSessionRuntimeWithNpmFallback({
        ...createOptions,
        tools: [],
      });
      runtime.session.agent.streamFunction = (model: StreamModel) => {
        const index = requests++;
        const error = index % 2 === 0 ? failures[index / 2] : undefined;
        if (error) failuresSeen.push(error);
        return response(model, error ? "" : `OK ${index}`, error);
      };
      return runtime;
    },
  });
  const { workspace } = await driver.syncWorkspace(cwd, "Retry");
  const snapshot = await driver.createSession(workspace, {
    initialModel: { provider: "retry-test", modelId: "scripted" },
  });
  const events: SessionDriverEvent[] = [];
  const changed = new Set<() => void>();
  const unsubscribe = driver.subscribe(snapshot.ref, (event) => {
    events.push(event);
    for (const notify of changed) notify();
  });
  t.after(async () => {
    unsubscribe();
    await driver.closeSession(snapshot.ref);
  });
  const until = (predicate: () => boolean) => {
    if (predicate()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        changed.delete(check);
        reject(new Error("Timed out waiting for driver event"));
      }, 5000);
      const check = () => {
        if (!predicate()) return;
        clearTimeout(timer);
        changed.delete(check);
        resolve();
      };
      changed.add(check);
    });
  };
  return {
    driver,
    ref: snapshot.ref,
    events,
    failuresSeen,
    async send(text: string): Promise<readonly SessionDriverEvent[]> {
      const start = events.length;
      await driver.sendUserMessage(snapshot.ref, { text });
      await until(() =>
        events
          .slice(start)
          .some((event) => event.type === "runCompleted" || event.type === "runFailed"),
      );
      return events.slice(start);
    },
  };
}

type SessionUpdatedEvent = Extract<SessionDriverEvent, { type: "sessionUpdated" }>;

function retryEvents(events: readonly SessionDriverEvent[]): SessionUpdatedEvent[] {
  return events.filter(
    (event): event is SessionUpdatedEvent =>
      event.type === "sessionUpdated" && event.snapshot.retry !== undefined,
  );
}

await test("retry classifier covers raw transport failures and keeps deterministic errors terminal", () => {
  for (const text of [
    "connect ECONNREFUSED 127.0.0.1:1234",
    "read ECONNRESET",
    "connect ETIMEDOUT 1.2.3.4:443",
    "connect ENETUNREACH 1.2.3.4:443",
    "connect EHOSTUNREACH 1.2.3.4:443",
    "write EPIPE",
    "Premature close",
    "ERR_STREAM_PREMATURE_CLOSE",
    "net::ERR_INTERNET_DISCONNECTED",
    "net::ERR_NAME_NOT_RESOLVED",
    "dial tcp: lookup api.example.com: no such host",
    "unexpected EOF",
    "context deadline exceeded",
  ]) {
    assert.equal(isRetryableAssistantError(errorMessage(text)), true, text);
  }
  for (const text of [
    "Invalid API key",
    "401 Unauthorized",
    "insufficient_quota",
    "maximum context length exceeded",
    "The selected model is not loaded",
  ]) {
    assert.equal(isRetryableAssistantError(errorMessage(text)), false, text);
  }
});

await test("reconnect reasons map provider failures to user-facing categories", async (t) => {
  const cases = [
    ["fetch failed", "network"],
    ["request timed out", "timeout"],
    ["429 Too Many Requests", "rate_limit"],
    ["The model is overloaded", "overloaded"],
    ["503 Service Unavailable", "server"],
    ["stream ended without message_stop", "stream"],
  ] as const;
  const h = await fixture(
    t,
    cases.map(([message]) => message),
    { retry: { enabled: true, maxRetries: 5, baseDelayMs: 1, maxAgentDelayMs: 5 } },
  );
  for (let index = 0; index < cases.length; index += 1) {
    const [message, expected] = cases[index]!;
    const events = await h.send(`Probe ${index}`);
    const retryEvent = retryEvents(events).at(-1);
    assert.ok(retryEvent, `retry snapshot for ${message}`);
    const retry = retryEvent.snapshot.retry;
    assert.ok(retry, `retry status for ${message}`);
    assert.equal(retry.reason, expected, message);
    assert.equal(retry.attempt, 1, message);
    assert.equal(retry.maxAttempts, 5, message);
    assert.equal(h.failuresSeen[index], message);
  }
});

await test("app retry defaults allow five attempts and respect configured settings", async (t) => {
  const defaults = await fixture(t, ["503 temporarily unavailable"]);
  const defaultEvents = await defaults.send("Default attempts");
  const defaultRetryEvent = retryEvents(defaultEvents).at(-1);
  assert.ok(defaultRetryEvent, "default retry snapshot");
  const defaultRetry = defaultRetryEvent.snapshot.retry;
  assert.ok(defaultRetry, "default retry status");
  assert.equal(defaultRetry.attempt, 1);
  assert.equal(defaultRetry.maxAttempts, 5);
  assert.equal(defaultRetry.delayMs, 1000);
  assert.equal(defaultRetry.reason, "server");

  const configured = await fixture(t, ["503 temporarily unavailable"], {
    retry: { enabled: true, maxRetries: 1, baseDelayMs: 1, maxAgentDelayMs: 2 },
  });
  const configuredEvents = await configured.send("Configured attempts");
  const configuredRetryEvent = retryEvents(configuredEvents).at(-1);
  assert.ok(configuredRetryEvent, "configured retry snapshot");
  const configuredRetry = configuredRetryEvent.snapshot.retry;
  assert.ok(configuredRetry, "configured retry status");
  assert.equal(configuredRetry.maxAttempts, 1);
  assert.equal(configuredRetry.delayMs, 1);
});
