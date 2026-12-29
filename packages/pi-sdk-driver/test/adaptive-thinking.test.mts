import assert from "node:assert/strict";
import test from "node:test";
import {
  adaptiveThinkingExtension,
  adaptiveThinkingLevels,
  nextHigherThinkingLevel,
  routineThinkingLevel,
} from "../dist/adaptive-thinking.js";
import { localSessionFlags } from "../dist/session-flags.js";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
type Handler = (event: unknown, ctx?: unknown) => unknown;

const reasoningModel = { reasoning: true, provider: "test", id: "m", api: "openai-completions" };
const nonReasoningModel = {
  reasoning: false,
  provider: "test",
  id: "m",
  api: "openai-completions",
};

async function install(initial: Level = "high", enabled = true) {
  let level = initial;
  let flag = enabled;
  const handlers = new Map<string, Handler[]>();
  const calls: Array<{ method: string; value?: unknown }> = [];
  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerFlag() {},
    getFlag(name: string) {
      return name === "adaptive-thinking" ? flag : undefined;
    },
    getThinkingLevel() {
      return level;
    },
    setThinkingLevel(next: Level) {
      calls.push({ method: "setThinkingLevel", value: next });
      level = next;
    },
    getAllTools: () => [],
  };
  await adaptiveThinkingExtension(pi as never);
  const emit = (event: string, payload: unknown, ctx: unknown = { model: reasoningModel }) => {
    for (const handler of handlers.get(event) ?? []) handler(payload, ctx);
  };
  return {
    emit,
    calls,
    get level() {
      return level;
    },
    setFlag(value: boolean) {
      flag = value;
    },
    userStart() {
      emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "go" });
    },
    customStart() {
      emit("before_agent_start", {
        type: "before_agent_start",
        messageType: "custom",
        message: {},
      });
    },
    toolError() {
      emit("tool_result", {
        type: "tool_result",
        toolName: "bash",
        toolCallId: "c",
        input: {},
        content: [],
        isError: true,
      });
    },
    toolOk() {
      emit("tool_result", {
        type: "tool_result",
        toolName: "bash",
        toolCallId: "c",
        input: {},
        content: [],
        isError: false,
      });
    },
    manualSelect(next: Level) {
      const previous = level;
      level = next;
      emit("thinking_level_select", {
        type: "thinking_level_select",
        level: next,
        previousLevel: previous,
      });
    },
    resetSession() {
      emit("session_start", { type: "session_start" });
    },
  };
}

await test("adaptive thinking is registered as an opt-in flag disabled by default", () => {
  const flag = localSessionFlags.find((candidate) => candidate.name === "adaptive-thinking");
  assert.ok(flag);
  assert.equal(flag?.type, "boolean");
  assert.equal(flag?.default, false);
});

await test("adaptive levels follow model capabilities and never invent unsupported levels", () => {
  assert.deepEqual(adaptiveThinkingLevels(nonReasoningModel), ["off"]);
  assert.deepEqual(adaptiveThinkingLevels(reasoningModel), [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
  ]);
  assert.equal(
    routineThinkingLevel("high" as Level, ["off", "low", "medium", "high"] as Level[]),
    "medium",
  );
  assert.equal(routineThinkingLevel("medium" as Level, ["off", "low", "medium"] as Level[]), "low");
  assert.equal(routineThinkingLevel("low" as Level, ["off", "low"] as Level[]), "low");
  assert.equal(
    nextHigherThinkingLevel(
      "medium" as Level,
      "high" as Level,
      ["off", "low", "medium", "high"] as Level[],
    ),
    "high",
  );
  assert.equal(
    nextHigherThinkingLevel(
      "high" as Level,
      "high" as Level,
      ["off", "low", "medium", "high"] as Level[],
    ),
    "high",
  );
});

await test("disabled adaptive thinking is a strict no-op", async () => {
  const f = await install("high", false);
  f.userStart();
  f.toolError();
  assert.deepEqual(f.calls, []);
  assert.equal(f.level, "high");
});

await test("enabled adaptive thinking lowers routine work, escalates on errors, and resets per user turn", async () => {
  const f = await install("high", true);
  f.userStart();
  assert.equal(f.level, "medium");
  f.toolError();
  assert.equal(f.level, "high");
  f.toolOk();
  assert.equal(f.level, "high");
  f.toolError();
  assert.equal(f.level, "high", "ceiling caps repeated escalation");
  f.customStart();
  assert.equal(f.level, "high", "custom continuation keeps the escalated level");
  f.userStart();
  assert.equal(f.level, "medium", "a new user turn resets to routine");
  assert.deepEqual(
    f.calls.map((call) => call.value),
    ["medium", "high", "medium"],
  );
});

await test("manual level changes become the new ceiling and disabling restores it", async () => {
  const f = await install("high", true);
  f.resetSession();
  f.manualSelect("medium");
  f.userStart();
  assert.equal(f.level, "low");
  f.toolError();
  assert.equal(f.level, "medium");
  f.setFlag(false);
  f.userStart();
  assert.equal(f.level, "medium", "turning the opt-in off restores the user ceiling");
});

await test("non-reasoning models and flag-off defaults do not change thinking level", async () => {
  const f = await install("off", true);
  f.emit(
    "before_agent_start",
    { type: "before_agent_start", messageType: "user", prompt: "go" },
    { model: nonReasoningModel },
  );
  f.toolError();
  assert.deepEqual(f.calls, []);
  assert.equal(f.level, "off");
});

await test("adaptive thinking escalates on nested codemode failures even when the script result is success", async () => {
  const f = await install("high", true);
  f.userStart();
  assert.equal(f.level, "medium");
  f.emit("tool_result", {
    type: "tool_result",
    toolName: "codemode",
    toolCallId: "codemode-ok",
    input: {},
    content: [{ type: "text", text: "Script completed" }],
    details: { calls: [{ id: "c/1", name: "read", status: "ok", args: "{}" }] },
    isError: false,
  });
  assert.equal(f.level, "medium", "a clean codemode script is not a failure");
  f.emit("tool_result", {
    type: "tool_result",
    toolName: "codemode",
    toolCallId: "codemode-nested-error",
    input: {},
    content: [{ type: "text", text: "Script completed" }],
    details: {
      calls: [
        { id: "c/1", name: "task_checklist", status: "ok", args: "{}" },
        { id: "c/2", name: "edit", status: "error", args: "{}", error: "validation failed" },
      ],
    },
    isError: false,
  });
  assert.equal(f.level, "high", "nested failure raises one supported thinking step");
});
