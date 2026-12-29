import assert from "node:assert/strict";
import test from "node:test";
import { goalExtension } from "../dist/goal.js";
import { updateTaskReadiness } from "../dist/task-readiness.js";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

interface Entry {
  id?: string;
  type?: string;
  customType?: string;
  data?: unknown;
  message?: unknown;
}
interface Result {
  continue?: boolean;
  isError?: boolean;
  entries?: {
    type?: string;
    customType?: string;
    content?: string;
    display?: boolean;
  }[];
}
type Context = {
  sessionManager: { getBranch(): Entry[] };
  abort(): void;
  ui: { notify(): void };
  model?: unknown;
};
type Handler = (event: unknown, ctx: Context) => Result | void | Promise<Result | void>;
type Command = { handler(args: string, ctx: Context): Promise<void> };
type Tool = {
  execute(
    id: string,
    args: unknown,
    signal: undefined,
    update: undefined,
    ctx: Context,
  ): Promise<Result>;
};
const localModel = { baseUrl: "http://127.0.0.1:1234/v1" };
async function setup(branch: Entry[] = [], model: unknown = localModel) {
  const hooks = new Map<string, Handler>();
  const commands = new Map<string, Command>();
  const tools = new Map<string, Tool>();
  const prompts: string[] = [];
  const notices: string[] = [];
  let activeTools: string[] = ["read", "tool_search"];
  await goalExtension({
    on: (name: string, handler: Handler) => hooks.set(name, handler),
    getActiveTools: () => activeTools,
    setActiveTools: (names: string[]) => {
      activeTools = names;
    },
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    registerTool: (tool: Tool & { name: string }) => tools.set(tool.name, tool),
    appendEntry: (customType: string, data: unknown) =>
      branch.push({ type: "custom", customType, data }),
    sendUserMessage: (text: string) => prompts.push(text),
  } as unknown as Parameters<ExtensionFactory>[0]);
  const ctx = {
    sessionManager: { getBranch: () => branch },
    abort() {},
    ui: {
      notify(message: string) {
        notices.push(message);
      },
    },
    model,
  };
  return {
    hooks,
    commands,
    tools,
    prompts,
    notices,
    ctx,
    branch,
    activeTools: () => activeTools,
    state: () =>
      branch.filter((entry) => entry.customType === "pi-gui.goal.v1").at(-1)?.data as
        | {
            status?: string;
            reason?: string;
            pauseKind?: string;
            objective?: string;
            timeLimitMs?: number;
            timeRemainingMs?: number;
            timerFinalTurn?: boolean;
          }
        | undefined,
  };
}
/** One finished turn; returns whether the goal continued it. */
const settle = (h: Awaited<ReturnType<typeof setup>>) =>
  h.hooks.get("agent_before_settle")!({ outcome: "completed" }, h.ctx) as Promise<Result | void>;

async function withClock<T>(
  startMs: number,
  action: (advance: (ms: number) => void) => Promise<T>,
): Promise<T> {
  const original = Date.now;
  let now = startMs;
  Date.now = () => now;
  try {
    return await action((ms) => {
      now += ms;
    });
  } finally {
    Date.now = original;
  }
}

await test("goal parses optional HH.MM time limits and rejects invalid values", async () => {
  const valid: [string, string, number | undefined][] = [
    ["24 Ship it", "Ship it", 1440],
    ["0.5 Polish it", "Polish it", 50],
    ["0.1 Fix bugs", "Fix bugs", 10],
    ["0.05 Quick check", "Quick check", 5],
    ["1.05 Review", "Review", 65],
    ["1.5 Big task", "Big task", 110],
    ["24.00 Wrap up", "Wrap up", 1440],
    ["Polish the project", "Polish the project", undefined],
  ];
  for (const [input, objective, minutes] of valid) {
    const h = await setup();
    await h.commands.get("goal")!.handler(input, h.ctx);
    assert.equal(h.state()?.status, "active", input);
    assert.equal(h.state()?.objective, objective, input);
    assert.equal(h.prompts.length, 1, input);
    if (minutes === undefined) {
      assert.equal(h.state()?.timeLimitMs, undefined, input);
    } else {
      assert.equal(h.state()?.timeLimitMs, minutes * 60_000, input);
      assert.equal(h.state()?.timeRemainingMs, minutes * 60_000, input);
      const card = h.branch.filter((entry) => entry.customType === "pi-gui.card").at(-1)?.data as
        { rows?: { label: string; value: string }[] } | undefined;
      assert.equal(
        card?.rows?.find((row) => row.label === "Timer remaining")?.value,
        String(minutes * 60_000),
        input,
      );
    }
  }
  for (const input of [
    "0 task",
    "0.00 task",
    "0.6 task",
    "0.60 task",
    "24.01 task",
    "25 task",
    "1.234 task",
    "24",
  ]) {
    const h = await setup();
    await h.commands.get("goal")!.handler(input, h.ctx);
    assert.equal(h.state(), undefined, input);
    assert.equal(h.prompts.length, 0, input);
    assert.equal(h.notices.length, 1, input);
  }
});

await test("goal timer counts active time only and freezes on every pause", async () => {
  await withClock(10_000_000, async (advance) => {
    const h = await setup();
    await h.commands.get("goal")!.handler("0.05 Polish project", h.ctx);
    assert.equal(h.state()?.timeRemainingMs, 300_000);
    advance(60_000);
    await h.commands.get("goal")!.handler("pause", h.ctx);
    assert.equal(h.state()?.status, "paused");
    assert.equal(h.state()?.timeRemainingMs, 240_000);
    advance(600_000);
    await h.commands.get("goal")!.handler("status", h.ctx);
    assert.equal(h.state()?.timeRemainingMs, 240_000);
    await h.commands.get("goal")!.handler("resume", h.ctx);
    assert.equal(h.state()?.status, "active");
    assert.equal(h.state()?.timeRemainingMs, 240_000);
    advance(30_000);
    await h.commands.get("goal")!.handler("pause", h.ctx);
    assert.equal(h.state()?.timeRemainingMs, 210_000);

    const h2 = await setup();
    await h2.commands.get("goal")!.handler("0.05 Task two", h2.ctx);
    advance(30_000);
    await h2.hooks.get("agent_settled")!({ aborted: true }, h2.ctx);
    assert.equal(h2.state()?.status, "paused");
    assert.equal(h2.state()?.timeRemainingMs, 270_000);
    advance(60_000);
    const continued = {
      messageType: "user",
      prompt: "continue",
      systemPromptOptions: { appendSystemPrompt: "" },
    };
    await h2.hooks.get("before_agent_start")!(continued, h2.ctx);
    assert.equal(h2.state()?.status, "active");
    assert.equal(h2.state()?.timeRemainingMs, 270_000);
    advance(15_000);
    await h2.hooks.get("tool_result")!({ toolName: "ask_user", isError: false }, h2.ctx);
    assert.equal(h2.state()?.status, "blocked");
    assert.equal(h2.state()?.timeRemainingMs, 255_000);
    advance(60_000);
    await h2.hooks.get("before_agent_start")!(
      { messageType: "user", prompt: "Blue", systemPromptOptions: { appendSystemPrompt: "" } },
      h2.ctx,
    );
    assert.equal(h2.state()?.status, "active");
    assert.equal(h2.state()?.timeRemainingMs, 255_000);
    advance(10_000);
    await h2.hooks.get("session_shutdown")!({ reason: "quit" }, h2.ctx);
    assert.equal(h2.state()?.timeRemainingMs, 245_000);

    const h3 = await setup(h2.branch);
    await h3.hooks.get("session_start")!({}, h3.ctx);
    assert.equal(h3.state()?.status, "paused");
    assert.equal(h3.state()?.timeRemainingMs, 245_000);
  });
});

await test("goal timer removes the continuation limit but sends one final time-up turn", async () => {
  await withClock(20_000_000, async (advance) => {
    const h = await setup();
    await h.commands.get("goal")!.handler("0.01 Polish project", h.ctx);
    const edit = { toolName: "edit", isError: false, input: { path: "src/app.ts" } };
    for (let i = 0; i < 15; i += 1) {
      await h.hooks.get("tool_result")!(edit, h.ctx);
      assert.equal((await settle(h))?.continue, true, `continuation ${i + 1}`);
    }
    assert.equal(h.state()?.status, "active");
    advance(61_000);
    const final = await settle(h);
    assert.equal(final?.continue, true);
    assert.equal(final?.entries?.[0]?.customType, "pi-gui.goal-time-up");
    assert.match(final?.entries?.[0]?.content ?? "", /Time is up/);
    assert.match(final?.entries?.[0]?.content ?? "", /Stop working now/);
    assert.equal(h.state()?.status, "active");
    assert.equal(h.state()?.timerFinalTurn, true);
    assert.equal(h.state()?.timeRemainingMs, 0);
    assert.equal(await settle(h), undefined);
    assert.equal(h.state()?.status, "paused");
    assert.equal(h.state()?.pauseKind, "timeout");
    assert.match(h.state()?.reason ?? "", /Time limit/);
    assert.equal(await settle(h), undefined);
    await h.commands.get("goal")!.handler("resume", h.ctx);
    assert.equal(h.state()?.status, "paused");
    assert.match(h.notices.at(-1) ?? "", /time limit is exhausted/i);

    const h2 = await setup();
    await h2.commands.get("goal")!.handler("0.5 Polish project", h2.ctx);
    const read = { toolName: "read", isError: false, input: { path: "src/app.ts" } };
    for (let i = 0; i < 3; i += 1) {
      await h2.hooks.get("tool_result")!(read, h2.ctx);
      assert.equal((await settle(h2))?.continue, true);
    }
    // A timed goal keeps working for its full active time; the no-progress guard is for
    // untimed goals, not an early stop for a user-requested polishing window.
    assert.equal(h2.state()?.status, "active");
  });
});

await test("a timed goal rejects early completion and keeps continuing until the timer expires on loopback and cloud models", async () => {
  for (const model of [localModel, { baseUrl: "https://api.example.com/v1" }]) {
    await withClock(40_000_000, async (advance) => {
      const h = await setup([], model);
      await h.commands.get("goal")!.handler("0.05 Polish the project", h.ctx);
      h.branch.push(
        { id: "goal-request", type: "message", message: { role: "user", content: "Polish" } },
        {
          type: "custom",
          customType: "pi-gui.readiness.v1",
          data: {
            taskId: "goal-request",
            requestId: "goal-request",
            criteria: [
              {
                id: "polish",
                check: "Project is polished through the timer window",
                status: "not_applicable",
                reason: "Review-only polish task without an executable check.",
              },
            ],
          },
        },
      );
      const status = h.tools.get("goal_status")!;
      const early = await status.execute(
        "early-complete",
        { action: "complete" },
        undefined,
        undefined,
        h.ctx,
      );
      assert.equal(early.isError, true);
      assert.match(JSON.stringify(early), /timer.*still running/i);
      assert.equal(h.state()?.status, "active");
      const idle = { toolName: "read", isError: false, input: { path: "src/app.ts" } };
      for (let i = 0; i < 5; i += 1) {
        await h.hooks.get("tool_result")!(idle, h.ctx);
        const continued = await settle(h);
        assert.equal(continued?.continue, true, `continues on turn ${i + 1}`);
        assert.equal(continued?.entries?.[0]?.customType, "pi-gui.goal-continuation");
        assert.match(continued?.entries?.[0]?.content ?? "", /do not call goal_status complete/i);
      }
      assert.equal(h.state()?.status, "active");
      advance(300_001);
      const timeUp = await settle(h);
      assert.equal(timeUp?.continue, true);
      assert.equal(timeUp?.entries?.[0]?.customType, "pi-gui.goal-time-up");
      assert.equal(h.state()?.timerFinalTurn, true);
      assert.equal(await settle(h), undefined);
      assert.equal(h.state()?.status, "paused");
      assert.equal(h.state()?.pauseKind, "timeout");
    });
  }
});

await test("exhausted goal timer blocks tool calls during time-up", async () => {
  await withClock(30_000_000, async (advance) => {
    for (const model of [localModel, { baseUrl: "https://api.example.com/v1" }]) {
      const h = await setup([], model);
      assert.equal(typeof h.hooks.get("tool_call"), "function");
      await h.commands.get("goal")!.handler("0.01 Polish project", h.ctx);
      const call = () =>
        h.hooks.get("tool_call")!(
          {
            toolName: "bash",
            toolCallId: "goal-tool",
            input: { command: "npm test" },
          },
          h.ctx,
        ) as { block?: boolean; reason?: string } | void;
      assert.equal(call(), undefined);
      advance(61_000);
      const blocked = call();
      assert.equal(blocked && "block" in blocked ? blocked.block : undefined, true);
      assert.match(blocked && "reason" in blocked ? (blocked.reason ?? "") : "", /time limit/i);
      assert.match(blocked && "reason" in blocked ? (blocked.reason ?? "") : "", /summarize/i);
      const final = await settle(h);
      assert.equal(final?.continue, true);
      const blockedFinal = call();
      assert.equal(blockedFinal && "block" in blockedFinal ? blockedFinal.block : undefined, true);
      assert.match(
        blockedFinal && "reason" in blockedFinal ? (blockedFinal.reason ?? "") : "",
        /Time is up/i,
      );
      assert.match(
        blockedFinal && "reason" in blockedFinal ? (blockedFinal.reason ?? "") : "",
        /Do not start new steps or tools/i,
      );
      assert.equal(await settle(h), undefined);
      assert.equal(h.state()?.status, "paused");
      assert.equal(call(), undefined, "paused goal no longer blocks normal tools");
    }
  });
});

await test("goal completion names blocked and pending criteria with recovery options", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Finish visual checks and tests", h.ctx);
  h.branch.push(
    { type: "message", id: "goal-request", message: { role: "user", content: "Goal" } },
    {
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: {
        taskId: "goal-request",
        requestId: "goal-request",
        criteria: [
          {
            id: "bench",
            check: "Bench screenshot looks right",
            status: "blocked",
            reason: "Manual visual review cannot be automated",
          },
          { id: "tests", check: "cargo test passes", status: "pending" },
        ],
      },
    },
  );
  const result = (await h.tools
    .get("goal_status")!
    .execute("complete", { action: "complete" }, undefined, undefined, h.ctx)) as {
    isError?: boolean;
    content?: { type: string; text?: string }[];
  };
  assert.equal(result.isError, true);
  const message = result.content?.[0]?.text ?? "";
  assert.match(message, /not_applicable/i);
  assert.match(message, /bench/);
  assert.match(message, /tests/);
  assert.match(message, /goal_status blocked/i);
});

await test("goal is a native command and a model control tool", async () => {
  const h = await setup();
  assert.equal(h.commands.has("goal"), true);
  assert.equal(h.tools.has("goal_status"), true);
});

await test("goal starts, continues after an unsupported final, and pauses on Stop", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix the exporter", h.ctx);
  assert.equal(h.state()?.status, "active");
  assert.equal(h.prompts.length, 1);
  const next = await h.hooks.get("agent_before_settle")!(
    { outcome: "completed", context: { canContinue: false } },
    h.ctx,
  );
  assert.equal(next?.continue, true);
  await h.hooks.get("agent_settled")!({ aborted: true }, h.ctx);
  assert.equal(h.state()?.status, "paused");
  assert.equal(
    await h.hooks.get("agent_before_settle")!({ outcome: "completed" }, h.ctx),
    undefined,
  );
});

await test("a persisted active goal waits for manual resume after reopening", async () => {
  const h = await setup([
    {
      type: "custom",
      customType: "pi-gui.goal.v1",
      data: { version: 1, id: "saved-goal", objective: "Fix it", status: "active" },
    },
  ]);
  await h.hooks.get("session_start")!({}, h.ctx);
  assert.equal(h.state()?.status, "paused");
  assert.equal(h.prompts.length, 0);
  await h.commands.get("goal")!.handler("resume", h.ctx);
  assert.equal(h.state()?.status, "active");
  assert.equal(h.prompts.length, 1);
});

await test("a goal cannot complete without verified criteria; explicit blocker stops it", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  const result = await h.tools
    .get("goal_status")!
    .execute("complete", { action: "complete" }, undefined, undefined, h.ctx);
  assert.equal(result.isError, true);
  assert.equal(h.state()?.status, "active");
  await h.tools
    .get("goal_status")!
    .execute(
      "block",
      { action: "blocked", reason: "Need user credentials" },
      undefined,
      undefined,
      h.ctx,
    );
  assert.equal(h.state()?.status, "blocked");
  await h.hooks.get("before_agent_start")!(
    { messageType: "custom", systemPromptOptions: { appendSystemPrompt: "" } },
    h.ctx,
  );
  assert.equal(h.state()?.status, "blocked");
});

await test("three continuations without tool progress become a visible blocker", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  for (let i = 0; i < 3; i++) {
    await h.hooks.get("tool_result")!({ toolName: "tool_search", isError: false }, h.ctx);
    await h.hooks.get("agent_before_settle")!({ outcome: "completed" }, h.ctx);
  }
  assert.equal(h.state()?.status, "blocked");
});

await test("only a change or a check counts as progress, not a read or a listing", async () => {
  // A turn that re-reads a file and repeats its final report is the loop the budget exists for.
  const read = { toolName: "read", isError: false, input: { path: "src/app.ts" } };
  const list = { toolName: "bash", isError: false, input: { command: "Get-ChildItem src" } };
  for (const idle of [read, list]) {
    const h = await setup();
    await h.commands.get("goal")!.handler("Fix it", h.ctx);
    for (let i = 0; i < 3; i++) {
      await h.hooks.get("tool_result")!(idle, h.ctx);
      await settle(h);
    }
    assert.equal(h.state()?.status, "blocked", idle.toolName);
  }
  const edit = { toolName: "edit", isError: false, input: { path: "src/app.ts" } };
  const check = { toolName: "bash", isError: false, input: { command: "npm test" } };
  const shellChange = {
    toolName: "bash",
    isError: false,
    input: { command: "node scripts/format.mjs" },
    details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
  };
  for (const progress of [edit, check, shellChange]) {
    const h = await setup();
    await h.commands.get("goal")!.handler("Fix it", h.ctx);
    for (let i = 0; i < 5; i++) {
      await h.hooks.get("tool_result")!(read, h.ctx);
      await h.hooks.get("tool_result")!(progress, h.ctx);
      assert.equal((await settle(h))?.continue, true, JSON.stringify(progress));
    }
    assert.equal(h.state()?.status, "active", JSON.stringify(progress));
  }
  // A failed check proves nothing.
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  for (let i = 0; i < 3; i++) {
    await h.hooks.get("tool_result")!({ ...check, isError: true }, h.ctx);
    await settle(h);
  }
  assert.equal(h.state()?.status, "blocked");
});

await test("ten continuations are the ceiling of one goal until the user resumes it", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  const edit = { toolName: "edit", isError: false, input: { path: "src/app.ts" } };
  for (let i = 0; i < 10; i++) {
    await h.hooks.get("tool_result")!(edit, h.ctx);
    assert.equal((await settle(h))?.continue, true, `continuation ${i + 1}`);
  }
  await h.hooks.get("tool_result")!(edit, h.ctx);
  assert.equal(await settle(h), undefined, "the eleventh is refused");
  assert.equal(h.state()?.status, "blocked");
  assert.match(h.state()?.reason ?? "", /limit/i);
  // Resume is the user's fresh authorization.
  await h.commands.get("goal")!.handler("resume", h.ctx);
  assert.equal(h.state()?.status, "active");
  assert.equal((await settle(h))?.continue, true);
  // So is a new request in the same session.
  await h.hooks.get("before_agent_start")!(
    { messageType: "user", prompt: "continue", systemPromptOptions: { appendSystemPrompt: "" } },
    h.ctx,
  );
  for (let i = 10; i < 20; i++) {
    await h.hooks.get("tool_result")!(edit, h.ctx);
    await settle(h);
  }
  assert.equal(h.state()?.status, "active", "the user's message starts the count again");
  await h.hooks.get("tool_result")!(edit, h.ctx);
  assert.equal(await settle(h), undefined, "and the fresh count has the same ceiling");
});

await test("a cloud model gets an automatic continuation with the same budget", async () => {
  const h = await setup([], { baseUrl: "https://api.example.com/v1" });
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  assert.equal(h.state()?.status, "active", "the goal itself is kept");
  assert.equal(h.prompts.length, 1, "the first run is the user's own request");
  assert.deepEqual(h.notices, []);
  assert.equal((await settle(h))?.continue, true);
});

await test("read-only goal completion requires criteria from this goal, not an earlier task", async () => {
  const h = await setup([
    { id: "old", type: "message", message: { role: "user", content: "Old task" } },
    {
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: {
        taskId: "old",
        requestId: "old",
        criteria: [
          {
            id: "report",
            check: "Report contents",
            status: "not_applicable",
            reason: "Read-only task; no executable check applies.",
          },
        ],
      },
    },
  ]);
  await h.commands.get("goal")!.handler("Read the marker", h.ctx);
  const tool = h.tools.get("goal_status")!;
  assert.equal(
    (await tool.execute("old", { action: "complete" }, undefined, undefined, h.ctx)).isError,
    true,
  );
  h.branch.push(
    { id: "new", type: "message", message: { role: "user", content: "Read the marker" } },
    {
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: {
        taskId: "new",
        requestId: "new",
        criteria: [
          {
            id: "report",
            check: "Report contents",
            status: "not_applicable",
            reason: "Read-only task; no executable check applies.",
          },
        ],
      },
    },
  );
  assert.notEqual(
    (await tool.execute("new", { action: "complete" }, undefined, undefined, h.ctx)).isError,
    true,
  );
  assert.equal(h.state()?.status, "complete");
  assert.equal(
    await h.hooks.get("agent_before_settle")!({ outcome: "completed" }, h.ctx),
    undefined,
  );
});

await test("a coding goal rejects all-N/A and stale evidence, then accepts a fresh check", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix the build", h.ctx);
  h.branch.push(
    { type: "message", id: "goal-request", message: { role: "user", content: "Fix the build" } },
    {
      type: "message",
      message: { role: "toolResult", toolName: "write", isError: false, toolCallId: "write" },
    },
    {
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: {
        taskId: "goal-request",
        requestId: "goal-request",
        criteria: [
          {
            id: "build",
            check: "The project builds",
            status: "not_applicable",
            reason: "No verification is needed for this change.",
          },
        ],
      },
    },
  );
  const complete = () =>
    h.tools
      .get("goal_status")!
      .execute("complete", { action: "complete" }, undefined, undefined, h.ctx);
  assert.equal((await complete()).isError, true);
  const check = (id: string) => {
    h.branch.push(
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id, name: "bash", arguments: { command: "npm run build" } },
          ],
        },
      },
      {
        type: "message",
        message: { role: "toolResult", toolName: "bash", isError: false, toolCallId: id },
      },
    );
    h.branch.push({
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: updateTaskReadiness(h.branch, {
        resume: true,
        criteria: [
          {
            id: "build",
            check: "The project builds",
            status: "verified",
            evidence: id,
            reason: "npm run build passed.",
          },
        ],
      }),
    });
  };
  check("check-before-edit");
  h.branch.push({
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "late-edit" },
  });
  assert.equal((await complete()).isError, true);
  check("check-after-edit");
  assert.notEqual((await complete()).isError, true);
  assert.equal(h.state()?.status, "complete");
});

await test("a user question suspends continuation until the next user answer", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Choose a color", h.ctx);
  await h.hooks.get("tool_result")!({ toolName: "ask_user", isError: false }, h.ctx);
  assert.equal(h.state()?.status, "blocked");
  await h.hooks.get("before_agent_start")!(
    { messageType: "custom", systemPromptOptions: { appendSystemPrompt: "" } },
    h.ctx,
  );
  assert.equal(h.state()?.status, "blocked");
  assert.equal(
    await h.hooks.get("agent_before_settle")!({ outcome: "completed" }, h.ctx),
    undefined,
  );
  await h.hooks.get("before_agent_start")!(
    { systemPromptOptions: { appendSystemPrompt: "" }, prompt: "Blue" },
    h.ctx,
  );
  assert.equal(h.state()?.status, "active");
});

await test("reopening a question-blocked goal still requires manual resume", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Choose a color", h.ctx);
  await h.hooks.get("tool_result")!({ toolName: "ask_user", isError: false }, h.ctx);
  await h.hooks.get("session_start")!({}, h.ctx);
  assert.equal(h.state()?.status, "paused");
  await h.hooks.get("before_agent_start")!(
    { systemPromptOptions: { appendSystemPrompt: "" }, prompt: "Blue" },
    h.ctx,
  );
  assert.equal(h.state()?.status, "paused");
});

await test("goal status documents the 600 character reason limit", async () => {
  const h = await setup();
  const tool = h.tools.get("goal_status") as unknown as {
    parameters: { properties: { reason: { maxLength?: number; description?: string } } };
  };
  assert.equal(tool.parameters.properties.reason.maxLength, 600);
  assert.match(tool.parameters.properties.reason.description ?? "", /600/);
});

await test("a blocked goal stays blocked when the session reopens", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  await h.tools
    .get("goal_status")!
    .execute(
      "block",
      { action: "blocked", reason: "Need user credentials" },
      undefined,
      undefined,
      h.ctx,
    );
  await h.hooks.get("session_start")!({}, h.ctx);
  assert.equal(h.state()?.status, "blocked");
  assert.match(h.state()?.reason ?? "", /credentials/);
});

await test("overlong goals are rejected without silently losing requirements", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("x".repeat(8001), h.ctx);
  assert.equal(h.state(), undefined);
  assert.equal(h.prompts.length, 0);
});

await test("goal completes when criteria were recorded after the goal despite a stale task id", async () => {
  const criteria = [
    {
      id: "report",
      check: "Report contents",
      status: "not_applicable",
      reason: "Read-only task; no executable check applies.",
    },
  ];
  const h = await setup([
    { id: "old", type: "message", message: { role: "user", content: "Old task" } },
    {
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: { taskId: "old", requestId: "old", criteria },
    },
  ]);
  await h.commands.get("goal")!.handler("Read the marker", h.ctx);
  h.branch.push(
    { id: "goal-request", type: "message", message: { role: "user", content: "Read the marker" } },
    {
      type: "custom",
      customType: "pi-gui.readiness.v1",
      data: { taskId: "old", requestId: "goal-request", criteria },
    },
  );
  const result = await h.tools
    .get("goal_status")!
    .execute("complete", { action: "complete" }, undefined, undefined, h.ctx);
  assert.notEqual(result.isError, true);
  assert.equal(h.state()?.status, "complete");
});

await test("a user can complete a goal explicitly through /goal complete", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  await h.commands.get("goal")!.handler("complete", h.ctx);
  assert.equal(h.state()?.status, "complete");
  assert.match(h.state()?.reason ?? "", /Completed by user/);
  await h.commands.get("goal")!.handler("complete", h.ctx);
  assert.match(h.notices.at(-1) ?? "", /no unfinished goal/i);
});

await test("an interrupted goal resumes on the next user turn while an explicit pause stays paused", async () => {
  const h = await setup();
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  await h.hooks.get("agent_settled")!({ aborted: true }, h.ctx);
  assert.equal(h.state()?.status, "paused");
  assert.match(h.state()?.reason ?? "", /Run interrupted/);
  const continued = {
    messageType: "user",
    prompt: "continue the same goal",
    systemPromptOptions: { appendSystemPrompt: "" },
  };
  await h.hooks.get("before_agent_start")!(continued, h.ctx);
  assert.equal(h.state()?.status, "active");
  assert.equal(h.state()?.reason, undefined);
  assert.match(continued.systemPromptOptions.appendSystemPrompt, /Active user goal: Fix it/);

  await h.commands.get("goal")!.handler("pause", h.ctx);
  assert.equal(h.state()?.status, "paused");
  assert.match(h.state()?.reason ?? "", /Paused by user/);
  const explicit = {
    messageType: "user",
    prompt: "continue",
    systemPromptOptions: { appendSystemPrompt: "" },
  };
  await h.hooks.get("before_agent_start")!(explicit, h.ctx);
  assert.equal(h.state()?.status, "paused", "explicit /goal pause requires /goal resume");
  assert.doesNotMatch(explicit.systemPromptOptions.appendSystemPrompt, /Active user goal/);

  // A reopened active goal still requires an explicit /goal resume.
  const reopened = await setup([
    {
      type: "custom",
      customType: "pi-gui.goal.v1",
      data: { version: 1, id: "saved-goal", objective: "Fix it", status: "active" },
    },
  ]);
  await reopened.hooks.get("session_start")!({}, reopened.ctx);
  const afterReopen = {
    messageType: "user",
    prompt: "continue",
    systemPromptOptions: { appendSystemPrompt: "" },
  };
  await reopened.hooks.get("before_agent_start")!(afterReopen, reopened.ctx);
  assert.equal(reopened.state()?.status, "paused");
});

await test("goal tools stay declared until the run ends so a mid-run finish keeps the cached prefix", async () => {
  const h = await setup();
  await h.hooks.get("agent_start")!({}, h.ctx);
  await h.commands.get("goal")!.handler("Fix it", h.ctx);
  assert.deepEqual(h.activeTools(), ["read", "tool_search", "goal_status", "task_checklist"]);
  await h.commands.get("goal")!.handler("complete", h.ctx);
  assert.equal(h.state()?.status, "complete");
  assert.deepEqual(
    h.activeTools(),
    ["read", "tool_search", "goal_status", "task_checklist"],
    "removing schemas mid-run would rewrite the cached prompt prefix",
  );
  await h.hooks.get("agent_end")!({}, h.ctx);
  assert.deepEqual(h.activeTools(), ["read", "tool_search"]);
});
