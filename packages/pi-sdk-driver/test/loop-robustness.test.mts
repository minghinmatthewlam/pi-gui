import assert from "node:assert/strict";
import test from "node:test";
import { isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import { repairJsonStringFields } from "../dist/argument-repair.js";
import { isLoopbackModel } from "../dist/local-only.js";
import { classifyOutcome, directiveFor, RecoveryTracker } from "../dist/recovery-state.js";
import { classifyRetryReason, retryStatusFromEvent } from "../dist/retry-status.js";

const profiles = [
  { name: "loopback", baseUrl: "http://127.0.0.1:1234/v1", provider: "strata" },
  { name: "non-loopback", baseUrl: "https://api.example.com/v1", provider: "openai" },
] as const;

const samples: { profile: string; fault: string; recovered: boolean }[] = [];

function record(profile: string, fault: string, recovered: boolean, detail?: string): void {
  samples.push({ profile, fault, recovered });
  assert.equal(recovered, true, `${profile}: ${fault}${detail ? ` (${detail})` : ""}`);
}

function errorMessage(provider: string, errorMessageText: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider,
    model: "fault-injection",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: errorMessageText,
    timestamp: Date.now(),
  };
}

function trackerHarness() {
  const entries: { customType: string; data: unknown }[] = [];
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const pi = {
    appendEntry(customType: string, data: unknown) {
      entries.push({ customType, data });
    },
    on(name: string, handler: (...args: unknown[]) => unknown) {
      handlers.set(name, handler);
    },
  };
  const tracker = new RecoveryTracker();
  tracker.attach(pi as never);
  const branch: unknown[] = [{ id: "request-1", message: { role: "user" } }];
  const ctx = {
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
  };
  const state = () =>
    [...entries].reverse().find((entry) => entry.customType === "pi-gui.recovery.v1")?.data as
      | {
          phase?: string;
          failure?: { summary?: string; count?: number; class?: string };
          tried?: string[];
        }
      | undefined;
  return { tracker, branch, ctx, state };
}

function assertProfileCoverage(): void {
  assert.equal(isLoopbackModel({ baseUrl: profiles[0].baseUrl }), true);
  assert.equal(isLoopbackModel({ baseUrl: profiles[1].baseUrl }), false);
}

await test("malformed JSON arguments are rejected without guessing on both provider profiles", () => {
  assertProfileCoverage();
  for (const profile of profiles) {
    const broken = '[{"oldText":"a","newText":"b"';
    const args = { edits: broken };
    const repaired = repairJsonStringFields(args, ["edits"]) as { edits: unknown };
    record(profile.name, "malformed-json-unchanged", repaired.edits === broken);
    const valid = repairJsonStringFields({ edits: '[{"oldText":"a","newText":"b"}]' }, [
      "edits",
    ]) as { edits: unknown };
    record(
      profile.name,
      "valid-json-repaired",
      Array.isArray(valid.edits) && valid.edits.length === 1,
    );
    const oversized = `[${" ".repeat(70_000)}]`;
    const capped = repairJsonStringFields({ edits: oversized }, ["edits"]) as { edits: unknown };
    record(profile.name, "oversized-json-untouched", capped.edits === oversized);
    const empty = repairJsonStringFields({ edits: "" }, ["edits"]) as { edits: unknown };
    record(profile.name, "empty-json-untouched", empty.edits === "");
  }
});

await test("provider disconnects map to bounded retry status while terminal errors stay terminal", () => {
  const retryable: [string, string][] = [
    ["connect ECONNREFUSED 127.0.0.1:1234", "network"],
    ["read ECONNRESET", "network"],
    ["request timed out", "timeout"],
    ["Premature close", "stream"],
    ["429 Too Many Requests", "rate_limit"],
    ["The model is overloaded", "overloaded"],
    ["503 Service Unavailable", "server"],
  ];
  const terminal = [
    "401 Unauthorized",
    "Invalid API key",
    "insufficient_quota",
    "maximum context length exceeded",
    "The selected model is not loaded",
  ];
  for (const profile of profiles) {
    for (const [text, category] of retryable) {
      const retryableError = isRetryableAssistantError(errorMessage(profile.provider, text));
      record(
        profile.name,
        `retryable:${text}`,
        retryableError && classifyRetryReason(text) === category,
        `retryable=${retryableError} category=${classifyRetryReason(text)}`,
      );
      const status = retryStatusFromEvent(
        { attempt: 0, maxAttempts: -1, delayMs: -5, errorMessage: text },
        "2026-12-16T00:00:00.000Z",
      );
      record(
        profile.name,
        `bounded-status:${text}`,
        status.attempt === 1 &&
          status.maxAttempts === 1 &&
          status.delayMs === 0 &&
          status.reason === category,
      );
    }
    for (const text of terminal) {
      const retried = isRetryableAssistantError(errorMessage(profile.provider, text));
      record(profile.name, `terminal-not-retried:${text}`, retried === false, text);
    }
  }
});

await test("empty and partial tool results classify safely without throwing", () => {
  for (const profile of profiles) {
    for (const content of [
      [],
      [{ type: "image", data: "AA==", mimeType: "image/png" }],
      [{ type: "text", text: "" }],
      undefined,
    ]) {
      const classified = classifyOutcome({
        toolName: "bash",
        toolCallId: "partial-1",
        isError: true,
        content,
      } as never);
      record(
        profile.name,
        "partial-tool-result",
        classified.outcome === "unknown" &&
          classified.summary === "tool failed" &&
          classified.directive.length > 0 &&
          classified.directive.length < 600,
        classified.outcome,
      );
    }
    const h = trackerHarness();
    h.tracker.result(
      h.ctx,
      {
        toolName: "edit",
        toolCallId: "partial-2",
        isError: true,
        content: [{ type: "image", data: "AA==" }],
      } as never,
      { progress: false },
    );
    const message = h.tracker.beforeAgentStart(h.ctx);
    record(
      profile.name,
      "partial-result-records-recovery",
      h.state()?.phase === "diagnosing" &&
        h.state()?.failure?.summary === "tool failed" &&
        /Recovery diagnosing/.test(message?.message.content ?? ""),
    );
  }
});

await test("repeated failures stop the turn and a new user message recovers cleanly", () => {
  for (const profile of profiles) {
    const h = trackerHarness();
    const duplicateFirst = h.tracker.block(h.ctx, "Repeated verification", "call-1");
    const duplicateSecond = h.tracker.block(h.ctx, "Repeated verification", "call-1");
    record(
      profile.name,
      "duplicate-tool-call-not-double-counted",
      duplicateFirst.counted === true && duplicateSecond.counted === false,
    );
    h.tracker.block(h.ctx, "Repeated verification", "call-2");
    const third = h.tracker.block(h.ctx, "Repeated verification", "call-3");
    h.tracker.block(h.ctx, "Repeated verification", "call-4");
    const fifth = h.tracker.block(h.ctx, "Repeated verification", "call-5");
    record(
      profile.name,
      "stop-after-budget",
      third.needsUser === true && third.terminate === false && fifth.terminate === true,
    );
    h.branch.push({ id: "request-2", message: { role: "user" } });
    assert.equal(h.tracker.beforeAgentStart(h.ctx), undefined);
    const next = h.tracker.block(h.ctx, "New budget after stop", "call-6");
    record(
      profile.name,
      "repeat-after-stop-resets",
      h.state()?.phase === "retrying" &&
        h.state()?.failure?.count === 1 &&
        next.counted === true &&
        next.terminate === false,
    );
    assert.match(directiveFor("cycle", undefined, 3), /no-op|ask_user/);
  }
});

await test("injected fault recovery rate is complete for both provider profiles", () => {
  for (const profile of profiles) {
    const own = samples.filter((sample) => sample.profile === profile.name);
    assert.ok(own.length >= 10, `${profile.name}: expected injected faults, got ${own.length}`);
    const recovered = own.filter((sample) => sample.recovered).length;
    assert.equal(recovered / own.length, 1, `${profile.name} recovery rate`);
    const faults = new Set(own.map((sample) => sample.fault.split(":")[0]));
    for (const required of [
      "malformed-json-unchanged",
      "valid-json-repaired",
      "retryable",
      "terminal-not-retried",
      "partial-tool-result",
      "stop-after-budget",
      "repeat-after-stop-resets",
    ])
      assert.ok(faults.has(required), `${profile.name}: missing fault class ${required}`);
  }
});
