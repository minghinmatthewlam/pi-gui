import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { taskReadinessExtension, updateTaskReadiness } from "../dist/task-readiness.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

async function hooksFor() {
  const hooks = new Map<string, Handler>();
  const entries: unknown[] = [];
  const pi = {
    on(name: string, handler: Handler) {
      hooks.set(name, handler);
    },
    registerTool() {},
    registerFlag() {},
    getFlag: () => undefined,
    registerMessageRenderer() {},
    appendEntry(_type: string, data: unknown) {
      entries.push(data);
    },
  };
  await taskReadinessExtension(pi as never);
  return { hooks, entries };
}

const user = { id: "user-1", type: "message", message: { role: "user", content: "Fix it" } };
const write = {
  type: "message",
  message: { role: "toolResult", toolName: "write", isError: false, toolCallId: "write-1" },
};
const ctx = (
  baseUrl = "http://127.0.0.1:1234/v1",
  branch: unknown[] = [user, write],
  cwd?: string,
) => ({
  model: { baseUrl },
  cwd,
  sessionManager: { getBranch: () => branch },
});

await test("claiming a fixed link without any successful mutation requests a correction", async () => {
  const { hooks } = await hooksFor();
  const branch = [
    user,
    {
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "Исправил ссылку в файле." }] },
    },
  ];
  const settle = hooks.get("agent_before_settle")!;
  const result = settle(
    { outcome: "completed", context: { canContinue: false } },
    ctx(undefined, branch),
  ) as { continue?: boolean; entries?: { content?: string }[] } | undefined;
  assert.equal(result?.continue, true);
  assert.match(result?.entries?.[0]?.content ?? "", /no successful source change/i);
  assert.equal(
    settle({ outcome: "completed", context: { canContinue: false } }, ctx(undefined, branch)),
    undefined,
  );
});

await test("an honest analysis or unchanged report does not ask for a mutation", async () => {
  for (const text of [
    "Ссылка уже исправлена, изменения не нужны.",
    "Я не исправил ссылку: нет доступа.",
    "Found the cause; no files changed.",
  ]) {
    const { hooks } = await hooksFor();
    const branch = [
      user,
      { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } },
    ];
    assert.equal(
      hooks.get("agent_before_settle")!(
        { outcome: "completed", context: { canContinue: false } },
        ctx(undefined, branch),
      ),
      undefined,
    );
  }
});

await test("an ordinary completed edit does not force an extra checklist request", async () => {
  const { hooks } = await hooksFor();
  const result = hooks.get("agent_before_settle")!(
    { outcome: "completed", context: { canContinue: false } },
    ctx(),
  ) as { continue?: boolean } | undefined;
  assert.equal(result, undefined);
});

await test("a completed assistant reply after edits gets a lightweight fresh-check nudge", async () => {
  const { hooks } = await hooksFor();
  const branch = [
    user,
    write,
    {
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "Готово." }] },
    },
  ];
  const result = hooks.get("agent_before_settle")!(
    { outcome: "completed", context: { canContinue: false } },
    ctx(undefined, branch),
  ) as { continue?: boolean; entries?: { content?: string }[] } | undefined;
  assert.equal(result?.continue, true);
  assert.match(result?.entries?.[0]?.content ?? "", /successful check after the last edit/i);
  assert.doesNotMatch(result?.entries?.[0]?.content ?? "", /task_checklist/);
});

await test("completion gates do not continue past a pending user decision", async () => {
  const { hooks } = await hooksFor();
  const context = ctx();
  hooks.get("tool_result")!(
    { toolName: "ask_user", input: {}, isError: false, content: [] },
    context,
  );
  assert.equal(
    hooks.get("agent_before_settle")!(
      { outcome: "completed", context: { canContinue: true } },
      context,
    ),
    undefined,
  );
});

await test("a source change without a successful check gets one bounded completion nudge", async () => {
  const { hooks, entries } = await hooksFor();
  const settle = hooks.get("agent_before_settle")!;
  const loopback = ctx();

  const first = settle({ outcome: "completed", context: { canContinue: true } }, loopback) as {
    continue?: boolean;
    entries?: { content?: string }[];
  };

  assert.equal(first.continue, true);
  assert.match(first.entries?.[0]?.content ?? "", /successful check after the last edit/i);
  assert.doesNotMatch(first.entries?.[0]?.content ?? "", /task_checklist/);
  assert.equal(entries.length, 0, "a nudge must not render a checklist card");
  assert.equal(
    settle({ outcome: "completed", context: { canContinue: true } }, loopback),
    undefined,
    "the nudge is bounded to one per user request",
  );
});

await test("a fresh successful check satisfies the light gate and a later edit re-arms it", async () => {
  const { hooks } = await hooksFor();
  const settle = hooks.get("agent_before_settle")!;
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check-1", name: "bash", arguments: { command: "node --test" } },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "check-1",
      isError: false,
      content: [{ type: "text", text: "tests passed" }],
    },
  };
  const done = {
    type: "message",
    message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
  };
  const branch: unknown[] = [user, write, checkCall, checkResult, done];
  const completed = { outcome: "completed", context: { canContinue: false } };
  assert.equal(settle(completed, ctx(undefined, branch)), undefined);

  branch.push(
    {
      type: "message",
      message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit-2" },
    },
    done,
  );
  const rearmed = settle(completed, ctx(undefined, branch)) as { continue?: boolean } | undefined;
  assert.equal(rearmed?.continue, true, "a later edit requires another fresh check");
  assert.equal(settle(completed, ctx(undefined, branch)), undefined);
});

await test("game contract projects require a real fresh game:final gate, not shell tricks or partial checks", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-game-final-gate-"));
  mkdirSync(join(root, "GameDesign"), { recursive: true });
  mkdirSync(join(root, "Tools/GamePipeline"), { recursive: true });
  writeFileSync(
    join(root, "GameDesign/contracts.json"),
    JSON.stringify({ intake: { userConfirmed: true } }),
  );
  writeFileSync(join(root, "Tools/GamePipeline/gameflow.mjs"), "// fixture\n");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      scripts: {
        "game:final": "node Tools/GamePipeline/gameflow.mjs final",
        "check:final": "node Tools/GamePipeline/gameflow.mjs final",
      },
    }),
  );
  const done = {
    type: "message",
    message: { role: "assistant", content: [{ type: "text", text: "Готово." }] },
  };
  const makeBranch = (command: string) => [
    user,
    write,
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "check-1", name: "bash", arguments: { command } }],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "check-1",
        isError: false,
        content: [{ type: "text", text: "ok" }],
        details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
      },
    },
    done,
  ];
  try {
    const completed = { outcome: "completed", context: { canContinue: false } };
    for (const rejected of [
      "npm run check",
      "npm run typecheck",
      "npx vitest run",
      'echo "npm run game:final"',
      'echo "node Tools/GamePipeline/gameflow.mjs final"',
      "npm run game:final || true",
      "npm run game:final -- --help",
      "git status; npm run game:final",
      "npm run game:final | tee log.txt",
    ]) {
      const { hooks } = await hooksFor();
      const result = hooks.get("agent_before_settle")!(
        completed,
        ctx(undefined, makeBranch(rejected), root),
      ) as { continue?: boolean; entries?: { content?: string }[] } | undefined;
      assert.equal(result?.continue, true, `${rejected} must not satisfy game final gate`);
      assert.match(result?.entries?.[0]?.content ?? "", /game:final/);
    }
    for (const finalCommand of [
      "npm run game:final",
      "npm run check:final",
      "node Tools/GamePipeline/gameflow.mjs final",
      "node Tools/GamePipeline/gameflow.mjs --project . final",
    ]) {
      const { hooks } = await hooksFor();
      assert.equal(
        hooks.get("agent_before_settle")!(
          completed,
          ctx(undefined, makeBranch(finalCommand), root),
        ),
        undefined,
        `${finalCommand} should satisfy the game final gate`,
      );
    }

    // Ancestor cwd: a project subfolder still requires the final gate, and needs cd ..
    const subdirRejected = (await hooksFor()).hooks.get("agent_before_settle")!(
      completed,
      ctx(undefined, makeBranch("npm run game:final"), join(root, "GameDesign")),
    ) as { continue?: boolean } | undefined;
    assert.equal(subdirRejected?.continue, true);
    const subdirAccepted = (await hooksFor()).hooks.get("agent_before_settle")!(
      completed,
      ctx(undefined, makeBranch("cd ..; npm run game:final"), join(root, "GameDesign")),
    );
    assert.equal(subdirAccepted, undefined);

    // Parent workspace with one child project: require final and resolve cd/--project.
    const workspace = mkdtempSync(join(tmpdir(), "pigui-game-workspace-"));
    try {
      const child = join(workspace, "game");
      mkdirSync(join(child, "GameDesign"), { recursive: true });
      mkdirSync(join(child, "Tools/GamePipeline"), { recursive: true });
      writeFileSync(
        join(child, "GameDesign/contracts.json"),
        JSON.stringify({ intake: { userConfirmed: true } }),
      );
      writeFileSync(join(child, "Tools/GamePipeline/gameflow.mjs"), "// fixture\n");
      writeFileSync(
        join(child, "package.json"),
        JSON.stringify({ scripts: { "game:final": "node Tools/GamePipeline/gameflow.mjs final" } }),
      );
      const parentRejected = (await hooksFor()).hooks.get("agent_before_settle")!(
        completed,
        ctx(undefined, makeBranch("npm run game:final"), workspace),
      ) as { continue?: boolean } | undefined;
      assert.equal(parentRejected?.continue, true);
      for (const command of [
        "cd game; npm run game:final",
        "cd game && npm run game:final",
        "node game/Tools/GamePipeline/gameflow.mjs --project game final",
      ]) {
        const accepted = (await hooksFor()).hooks.get("agent_before_settle")!(
          completed,
          ctx(undefined, makeBranch(command), workspace),
        );
        assert.equal(accepted, undefined, `${command} should resolve the child project`);
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }

    // A package script that does not call gameflow final is rejected.
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ scripts: { "game:final": "echo ok" } }),
    );
    const fakeScript = (await hooksFor()).hooks.get("agent_before_settle")!(
      completed,
      ctx(undefined, makeBranch("npm run game:final"), root),
    ) as { continue?: boolean } | undefined;
    assert.equal(fakeScript?.continue, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test("game:final changing generated evidence still satisfies task evidence and completion gate", async () => {
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "final-1",
          name: "bash",
          arguments: { command: "npm run game:final" },
        },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "final-1",
      isError: false,
      content: [{ type: "text", text: "OK game:final" }],
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
    },
  };
  const saved = {
    customType: "pi-gui.readiness.v1",
    data: {
      taskId: "user-1",
      requestId: "user-1",
      criteria: [{ id: "final", check: "Final gate passes", status: "pending" }],
    },
  };
  const state = updateTaskReadiness([user, write, checkCall, checkResult, saved], {
    criteria: [{ id: "final", status: "verified", evidence: "latest" }],
  });
  assert.equal(state.criteria[0]?.evidence, "final-1");
});

await test("unconfirmed bootstrap game skeletons do not demand game:final before intake", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-game-bootstrap-skeleton-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    mkdirSync(join(root, "Tools/GamePipeline"), { recursive: true });
    writeFileSync(join(root, "GameDesign/contracts.json"), "{}\n");
    writeFileSync(join(root, "Tools/GamePipeline/gameflow.mjs"), "// fixture\n");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        scripts: { "game:final": "node Tools/GamePipeline/gameflow.mjs final" },
      }),
    );
    const branch = [
      user,
      write,
      {
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: "Bootstrap done." }] },
      },
    ];
    const result = (await hooksFor()).hooks.get("agent_before_settle")!(
      { outcome: "completed", context: { canContinue: false } },
      ctx(undefined, branch, root),
    ) as { continue?: boolean; entries?: { content?: string }[] } | undefined;
    assert.equal(result?.continue, true);
    assert.doesNotMatch(result?.entries?.[0]?.content ?? "", /npm run game:final/);
    assert.match(result?.entries?.[0]?.content ?? "", /successful check after the last edit/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test("completion is bounded and waits for user decisions on both provider profiles", async () => {
  for (const url of ["http://127.0.0.1:1234/v1", "https://api.example.invalid/v1"]) {
    const { hooks } = await hooksFor();
    const settle = hooks.get("agent_before_settle")!;
    const context = ctx(url);
    const completed = { outcome: "completed", context: { canContinue: true } };
    assert.equal(settle({ ...completed, outcome: "aborted" }, context), undefined);
    const first = settle(completed, context) as { continue?: boolean } | undefined;
    assert.equal(first?.continue, true, url);
    assert.equal(settle(completed, context), undefined, url);
    for (const [toolName, input] of [
      ["ask_user", {}],
      ["goal_status", { action: "blocked" }],
    ] as const) {
      const waiting = (await hooksFor()).hooks;
      waiting.get("tool_result")!({ toolName, input, isError: false, content: [] }, context);
      assert.equal(
        waiting.get("agent_before_settle")!(completed, context),
        undefined,
        `${url} ${toolName}`,
      );
    }
  }
});

await test("an active checklist is shown and does not trigger the completion nudge", async () => {
  const { hooks, entries } = await hooksFor();
  const settle = hooks.get("agent_before_settle")!;
  const checklist = {
    type: "custom",
    customType: "pi-gui.readiness.v1",
    data: {
      taskId: "user-1",
      requestId: "user-1",
      criteria: [{ id: "build", check: "The build passes", status: "pending" }],
    },
  };

  assert.equal(
    settle(
      { outcome: "completed", context: { canContinue: true } },
      ctx("http://127.0.0.1:1234/v1", [user, write, checklist]),
    ),
    undefined,
  );
  assert.equal(entries.length, 1, "the existing checklist card is refreshed");
});

await test("a pending checklist with eligible evidence gets one bounded closing nudge", async () => {
  const { hooks } = await hooksFor();
  const settle = hooks.get("agent_before_settle")!;
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check-1", name: "bash", arguments: { command: "node --test" } },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "check-1",
      isError: false,
      content: [{ type: "text", text: "tests passed" }],
    },
  };
  const checklist = {
    type: "custom",
    customType: "pi-gui.readiness.v1",
    data: {
      taskId: "user-1",
      requestId: "user-1",
      criteria: [{ id: "test", check: "The tests pass", status: "pending" }],
    },
  };
  const loopback = ctx("http://127.0.0.1:1234/v1", [
    user,
    write,
    checkCall,
    checkResult,
    checklist,
  ]);
  const first = settle({ outcome: "completed", context: { canContinue: true } }, loopback) as {
    continue?: boolean;
    entries?: { content?: string }[];
  };
  assert.equal(first.continue, true);
  assert.match(first.entries?.[0]?.content ?? "", /check-1/);
  assert.match(first.entries?.[0]?.content ?? "", /latest/);
  assert.equal(
    settle({ outcome: "completed", context: { canContinue: true } }, loopback),
    undefined,
    "the checklist nudge is bounded to one per user request",
  );
  const cloud = (await hooksFor()).hooks.get("agent_before_settle")!;
  const cloudResult = cloud(
    { outcome: "completed", context: { canContinue: false } },
    ctx("https://api.example.invalid/v1", [user, write, checkCall, checkResult, checklist]),
  );
  assert.deepEqual(cloudResult, first);
});

await test("a new user request re-arms the completion nudge", async () => {
  const { hooks } = await hooksFor();
  const settle = hooks.get("agent_before_settle")!;
  const branch: unknown[] = [user, write];

  assert.equal(
    (
      settle({ outcome: "completed", context: { canContinue: true } }, ctx(undefined, branch)) as {
        continue?: boolean;
      }
    ).continue,
    true,
  );

  branch.push(
    { id: "user-2", type: "message", message: { role: "user", content: "Fix another one" } },
    {
      type: "message",
      message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit-2" },
    },
  );
  assert.equal(
    (
      settle({ outcome: "completed", context: { canContinue: true } }, ctx(undefined, branch)) as {
        continue?: boolean;
      }
    ).continue,
    true,
  );
});
