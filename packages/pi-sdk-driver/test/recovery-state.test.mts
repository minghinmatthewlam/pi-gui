import assert from "node:assert/strict";
import test from "node:test";
import { classifyOutcome, directiveFor, RecoveryTracker } from "../dist/recovery-state.js";

function setup() {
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
  const recovery = () =>
    [...entries].reverse().find((entry) => entry.customType === "pi-gui.recovery.v1")?.data as
      | {
          phase: string;
          failure?: { summary: string; count: number };
          tried: string[];
        }
      | undefined;
  const cards = () =>
    entries.filter((entry) => entry.customType === "pi-gui.card").map((entry) => entry.data) as {
      key?: string;
      title?: string;
    }[];
  return { tracker, ctx, branch, entries, cards, recovery, handlers };
}

await test("a block persists state and injects one compact message into model context", () => {
  const h = setup();
  h.tracker.block(h.ctx, "Piped test hides exit code");
  assert.equal(h.recovery()?.phase, "retrying");
  assert.equal(h.recovery()?.failure?.count, 1);
  assert.equal(h.cards().at(-1)?.key, "recovery-request-1");

  const message = h.tracker.beforeAgentStart(h.ctx);
  assert.match(message?.message.content ?? "", /Recovery retrying/);
  assert.equal(message?.message.display, false);
  // The same state is not injected twice.
  assert.equal(h.tracker.beforeAgentStart(h.ctx), undefined);
});

await test("three blocks need a decision; five stop the turn", () => {
  const h = setup();
  h.tracker.block(h.ctx, "Piped test hides exit code");
  h.tracker.block(h.ctx, "Piped test hides exit code");
  const third = h.tracker.block(h.ctx, "Piped test hides exit code");
  assert.equal(third.needsUser, true);
  assert.equal(third.terminate, false);
  assert.equal(h.recovery()?.phase, "needs_user");

  h.tracker.turnEnd({ toolResults: [] }, h.ctx);
  assert.equal(h.cards().at(-1)?.title, "Recovery needs input");
  const count = h.cards().length;
  h.tracker.turnEnd({ toolResults: [{ toolName: "ask_user" }] }, h.ctx);
  assert.equal(h.cards().length, count);
  // A recorded ask_user call also suppresses the fallback even if the turn-end
  // toolResults snapshot does not contain it yet.
  h.handlers.get("tool_call")!({ toolName: "ask_user" }, h.ctx);
  h.tracker.turnEnd({ toolResults: [] }, h.ctx);
  assert.equal(h.cards().length, count);

  const fourth = h.tracker.block(h.ctx, "Piped test hides exit code");
  const fifth = h.tracker.block(h.ctx, "Piped test hides exit code");
  assert.equal(fourth.terminate, false);
  assert.equal(fifth.terminate, true);
});

await test("outcomes keep syntax and result axes separate", () => {
  const assertion = classifyOutcome({
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "✖ send and question actions parse" }],
  });
  assert.equal(assertion.outcome, "assertion");
  assert.match(assertion.directive, /failing assertion/);

  const build = classifyOutcome({
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "src/a.ts(3,1): error TS2322: Type mismatch" }],
  });
  assert.equal(build.outcome, "build");

  const permission = classifyOutcome({
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "Access is denied. Permission denied." }],
  });
  assert.equal(permission.outcome, "permission");
  assert.match(permission.directive, /Do not retry/);

  const infra = classifyOutcome(
    {
      toolName: "bash",
      isError: true,
      content: [{ type: "text", text: "sandbox is unavailable" }],
    },
    "infrastructure",
  );
  assert.equal(infra.outcome, "infra");

  const stale = classifyOutcome({
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "Cannot find module '@pi-gui/session-driver/dist/index.js'" }],
  });
  assert.equal(stale.outcome, "stale-dist");

  const syntax = classifyOutcome(
    {
      toolName: "bash",
      isError: true,
      content: [{ type: "text", text: "ParserError: missing closing brace" }],
    },
    "parse",
  );
  assert.equal(syntax.outcome, "unknown");
  assert.match(syntax.directive, /syntax is wrong/);
});

await test("a failed result records its outcome and next directive", () => {
  const h = setup();
  h.tracker.result(
    h.ctx,
    {
      toolName: "bash",
      isError: true,
      content: [{ type: "text", text: "✖ median handles even length" }],
    },
    { progress: false },
  );
  assert.equal(h.recovery()?.phase, "diagnosing");
  assert.equal(
    (h.recovery() as { failure?: { class?: string } } | undefined)?.failure?.class,
    "assertion",
  );
  const message = h.tracker.beforeAgentStart(h.ctx);
  assert.match(message?.message.content ?? "", /assertion/);
  assert.match(message?.message.content ?? "", /Read the failing assertion/);
});

await test("real progress clears the card, and a user message resets needs_user", () => {
  const h = setup();
  h.tracker.block(h.ctx, "Piped test hides exit code");
  h.tracker.block(h.ctx, "Piped test hides exit code");
  h.tracker.block(h.ctx, "Piped test hides exit code");
  h.tracker.result(h.ctx, { toolName: "edit", isError: false }, { progress: true });
  assert.equal(h.recovery()?.phase, "working");
  assert.equal(h.tracker.beforeAgentStart(h.ctx), undefined);

  h.tracker.block(h.ctx, "Repeated verification");
  h.tracker.block(h.ctx, "Repeated verification");
  h.tracker.block(h.ctx, "Repeated verification");
  assert.equal(h.recovery()?.phase, "needs_user");
  h.branch.push({ id: "request-2", message: { role: "user" } });
  assert.equal(h.tracker.beforeAgentStart(h.ctx), undefined);
  assert.equal(h.recovery()?.phase, "working");
  assert.equal(h.recovery()?.failure, undefined);
});

await test("a successful lookup does not clear the block streak, but progress does", () => {
  const h = setup();
  const lookup = () =>
    h.tracker.result(
      h.ctx,
      { toolName: "read", isError: false, content: [{ type: "text", text: "no matches" }] },
      { progress: false },
    );
  h.tracker.block(h.ctx, "Repeated search for one GUID");
  lookup();
  h.tracker.block(h.ctx, "Repeated search for one GUID");
  const escalated = h.recovery() as { next?: string } | undefined;
  assert.match(escalated?.next ?? "", /different evidence source/);
  lookup();
  const third = h.tracker.block(h.ctx, "Repeated search for one GUID");
  assert.equal(third.needsUser, true);
  h.tracker.result(h.ctx, { toolName: "edit", isError: false }, { progress: true });
  assert.equal(h.recovery()?.phase, "working");
});

await test("a verified no-op report settles without forcing ask_user", () => {
  const h = setup();
  h.tracker.block(h.ctx, "Repeated verification");
  h.tracker.block(h.ctx, "Repeated verification");
  h.tracker.block(h.ctx, "Repeated verification");
  assert.equal(h.recovery()?.phase, "needs_user");
  const before = h.cards().length;
  h.branch.push({
    id: "noop-report",
    message: {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "Изменения не требуются: заявленный баг отсутствует, тест проходит с одним переводом строки.",
        },
      ],
    },
  });
  h.tracker.turnEnd({ toolResults: [] }, h.ctx);
  assert.equal(h.cards().length, before);
  assert.match(directiveFor("cycle", undefined, 2), /verified no-op report/);
});

await test("a new task does not inherit the previous task's tried steps", () => {
  const h = setup();
  h.tracker.block(h.ctx, "Piped test hides exit code");
  assert.deepEqual(h.recovery()?.tried, ["Piped test hides exit code"]);

  h.branch.push({ id: "request-2", message: { role: "user" } });
  h.tracker.beforeAgentStart(h.ctx);
  // A new task starts clean: the old task's dead end is not evidence about this one.
  assert.equal((h.recovery() as { taskId?: string } | undefined)?.taskId, "request-2");
  assert.deepEqual(h.recovery()?.tried, []);

  h.tracker.block(h.ctx, "Different failure");
  assert.deepEqual(h.recovery()?.tried, ["Different failure"]);
});
