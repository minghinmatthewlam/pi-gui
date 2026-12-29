import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  localWorkflowCheckpointExtension,
  resultContentDigest,
  toolFailureLesson,
} from "../dist/local-workflow-checkpoint.js";

type Handler = (event: unknown, ctx: unknown) => unknown;
type HookResult = {
  block: boolean;
  reason: string;
  terminate?: boolean;
  content: { type: string; text?: string }[];
  isError?: boolean;
};
async function setup(
  baseUrl = "http://127.0.0.1:47831/v1",
  active = ["read", "task_checklist"],
  registered = ["read", "task_checklist"],
  branch: unknown[] = [],
  workspace = process.cwd(),
) {
  const hooks = new Map<string, Handler>();
  const messages: unknown[] = [];
  const entries: { type: string; data: unknown }[] = [];
  await localWorkflowCheckpointExtension({
    on(name: string, handler: Handler) {
      hooks.set(name, handler);
    },
    getActiveTools: () => active,
    getAllTools: () => registered.map((name) => ({ name })),
    sendMessage(message: unknown) {
      messages.push(message);
    },
    appendEntry(type: string, data: unknown) {
      entries.push({ type, data });
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  let aborts = 0;
  const ctx = {
    cwd: workspace,
    model: { baseUrl },
    abort() {
      aborts++;
    },
    sessionManager: { getBranch: () => branch },
  };
  return {
    ctx,
    messages,
    entries,
    aborts: () => aborts,
    call: (event: unknown) => hooks.get("tool_call")!(event, ctx) as HookResult,
    result: (event: unknown) => hooks.get("tool_result")!(event, ctx) as HookResult,
    reset: () => hooks.get("before_agent_start")!({}, ctx),
    nextTurn: () => hooks.get("turn_start")!({}, ctx),
    turnEnd: () => hooks.get("turn_end")!({}, ctx),
  };
}
const readResult = (i: number) => ({
  toolName: "read",
  isError: false,
  input: { path: `file${i}.ts` },
  content: [{ type: "text", text: `unique content ${i}` }],
});
async function explore(h: Awaited<ReturnType<typeof setup>>) {
  for (let i = 0; i < 48; i++) h.result(readResult(i));
}
await test("varied reads require a task checkpoint without forcing edits", async () => {
  const h = await setup();
  await explore(h);
  const result = h.call({ toolName: "read", input: { path: "another.ts" } });
  assert.equal(result?.block, true);
  assert.match(result.reason, /task_checklist/);
  assert.match(result.reason, /does not authorize edits/i);
  assert.equal(h.call({ toolName: "task_checklist", input: {} }), undefined);
  h.result({
    toolName: "task_checklist",
    isError: false,
    content: [],
    details: { stage: "Findings recorded", next: "Inspect missing IPC handler", criteria: [] },
  });
  assert.equal(h.call({ toolName: "read", input: { path: "ipc.ts" } }), undefined);
  // A checklist checkpoint halves the spent budget (48 → 24), so 24 more results refill it.
  for (let i = 0; i < 24; i++) h.result(readResult(100 + i));
  const halfBlocked = h.call({ toolName: "read", input: { path: "half.ts" } });
  assert.equal(halfBlocked?.block, true);
  assert.match(halfBlocked.reason, /INTERMEDIATE checkpoint/);
  // The same checklist state is not a new checkpoint and does not refill anything.
  h.result({
    toolName: "task_checklist",
    isError: false,
    content: [],
    details: { stage: "Findings recorded", next: "Inspect missing IPC handler", criteria: [] },
  });
  assert.equal(h.call({ toolName: "read", input: {} }).block, true);
});
await test("successful changes and new requests reset checkpoint pressure; failures do not", async () => {
  const h = await setup();
  await explore(h);
  h.result({ toolName: "edit", isError: true, content: [] });
  assert.equal(h.call({ toolName: "read", input: {} }).block, true);
  h.result({ toolName: "edit", isError: false, content: [] });
  assert.equal(h.call({ toolName: "read", input: {} }), undefined);
  await explore(h);
  h.reset();
  assert.equal(h.call({ toolName: "read", input: {} }), undefined);
});
await test("cloud routes and independent sessions are unaffected", async () => {
  const cloud = await setup("https://api.example.invalid/v1");
  await explore(cloud);
  assert.equal(cloud.call({ toolName: "read", input: {} }), undefined);
  const first = await setup();
  await explore(first);
  const second = await setup();
  assert.equal(second.call({ toolName: "read", input: {} }), undefined);
});
await test(
  "simple Windows shell reads use the active tracked read tool; processing remains available",
  { skip: process.platform !== "win32" },
  async () => {
    const h = await setup();
    assert.match(
      h.call({ toolName: "bash", input: { command: "Get-Content 'src/settings.ts'" } }).reason,
      /read.*src\/settings.ts/,
    );
    assert.equal(
      h.call({ toolName: "bash", input: { command: "Get-Content stats.json | ConvertFrom-Json" } }),
      undefined,
    );
    assert.equal(
      h.call({ toolName: "bash", input: { command: "Get-Content source.ts; npm test" } }),
      undefined,
    );
    const shellOnly = await setup(undefined, []);
    assert.equal(
      shellOnly.call({ toolName: "bash", input: { command: "Get-Content file.ts" } }),
      undefined,
    );
  },
);
await test("failed shell results keep their output and receive an actionable lesson", async () => {
  const h = await setup();
  const failure = {
    toolName: "bash",
    isError: true,
    content: [
      {
        type: "text" as const,
        text: "Get-Content: A parameter cannot be found that matches parameter name 'Offset'.",
      },
    ],
    details: { exitCode: 1 },
  };
  const result = h.result(failure);
  assert.deepEqual(result.content[0], failure.content[0]);
  assert.match(JSON.stringify(result.content), /read.*offset/i);
  assert.equal(result.isError, undefined);
  assert.equal(h.result({ ...failure, isError: false }), undefined);
});

await test("non-zero build script result overrides printed success lines", async () => {
  const h = await setup();
  const result = h.result({
    toolName: "powershell",
    isError: true,
    input: {
      command:
        "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Build-Demo.ps1 2>&1 | Select-Object -Last 8",
    },
    content: [{ type: "text", text: "Folder : demo\nBuilt: 36 MB\nCommand exited with code 1" }],
    details: { piGuiShell: { exitCode: 1 } },
  });
  assert.match(JSON.stringify(result.content), /exited with code 1/);
  assert.match(JSON.stringify(result.content), /Printed success lines/);
});

await test("NativeCommandError with exit 0 is explained as stderr progress", async () => {
  const h = await setup();
  const result = h.result({
    toolName: "powershell",
    isError: false,
    input: {
      command:
        "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Build-Demo.ps1 2>&1 | Select-Object -Last 8",
    },
    content: [{ type: "text", text: "Finished\npowershell : progress\nNativeCommandError" }],
    details: { piGuiShell: { exitCode: 0 } },
  });
  assert.match(JSON.stringify(result.content), /structured exit code is 0/);
  assert.doesNotMatch(JSON.stringify(result.content), /report it as a blocker/);
});

await test("ignored reminders end the turn with a reason instead of aborting the session", async () => {
  const h = await setup();
  await explore(h);
  assert.equal(h.call({ toolName: "read", input: {} }).block, true);
  h.nextTurn();
  assert.equal(h.call({ toolName: "grep", input: {} }).terminate, undefined);
  h.nextTurn();
  assert.equal(h.call({ toolName: "ls", input: {} }).terminate, undefined);
  h.nextTurn();
  assert.equal(h.call({ toolName: "read", input: {} }).terminate, undefined);
  h.nextTurn();
  assert.equal(h.call({ toolName: "grep", input: {} }).terminate, true);
  const stopped = h.messages.at(-1) as { customType: string; display: boolean; content: string };
  assert.equal(stopped.customType, "pi-gui.run-stopped");
  assert.equal(stopped.display, true);
  assert.match(stopped.content, /without a changed task checkpoint/);
  assert.equal(h.aborts(), 0);
});

await test("any accepted checklist update clears ignored-reminder strikes", async () => {
  const h = await setup();
  const state = {
    stage: "Filtering fixture models",
    criteria: [{ id: "filter", status: "pending" }],
  };
  const save = (next: string, patch: object = {}) =>
    h.result({
      toolName: "task_checklist",
      isError: false,
      details: { ...state, next, ...patch },
      content: [],
    });
  // Session 01a245df: reminders answered only by reworded next steps kept the strikes.
  await explore(h);
  assert.equal(h.call({ toolName: "read", input: {} }).block, true);
  save("Find how models are aggregated");
  assert.equal(h.call({ toolName: "read", input: {} }), undefined);
  await explore(h);
  assert.equal(h.call({ toolName: "read", input: {} }).block, true);
  save("Inspect usage-store/view model aggregation to add exclusion filter");
  assert.equal(h.call({ toolName: "read", input: {} }), undefined);
  await explore(h);
  assert.equal(h.call({ toolName: "read", input: {} }).block, true);
  save("Decide filter approach in usage-sessions or the aggregate layer");
  assert.equal(h.call({ toolName: "read", input: {} }), undefined);

  const progressing = await setup();
  const progress = (details: object) =>
    progressing.result({ toolName: "task_checklist", isError: false, details, content: [] });
  for (const change of [
    { ...state, next: "Find aggregation" },
    { ...state, next: "Narrowed", stage: "Implementing the filter" },
    { ...state, next: "Narrowed again", criteria: [{ id: "filter", status: "verified" }] },
  ]) {
    await explore(progressing);
    assert.equal(progressing.call({ toolName: "read", input: {} }).block, true);
    progress(change);
    assert.equal(progressing.call({ toolName: "read", input: {} }), undefined);
  }
});

await test("unknown workspace effects cannot hide 48 shell reads like the reported session", async () => {
  for (const workspace of [
    { changed: true },
    { changed: true, fingerprint: "after" },
    { changed: true, changeState: "unknown" },
    { changed: true, changeState: "unknown", fingerprint: "after" },
  ]) {
    const h = await setup();
    for (let i = 0; i < 48; i++)
      h.result({ ...readResult(i), toolName: "bash", details: { piGuiWorkspace: workspace } });
    assert.equal(h.call({ toolName: "read", input: {} })?.block, true, JSON.stringify(workspace));
  }
});

await test("a confirmed shell source change allows more exploration", async () => {
  const h = await setup();
  await explore(h);
  h.result({
    toolName: "bash",
    isError: false,
    details: { piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "after" } },
    content: [],
  });
  assert.equal(h.call({ toolName: "read", input: {} }), undefined);
});

await test("a confirmed source change buys a half-fresh exploration budget, not a full reset", async () => {
  const h = await setup();
  await explore(h);
  h.result({
    toolName: "bash",
    isError: false,
    details: { piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "after" } },
    content: [],
  });
  for (let i = 0; i < 24; i++) h.result(readResult(100 + i));
  const blocked = h.call({ toolName: "read", input: { path: "another.ts" } });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /INTERMEDIATE checkpoint/);
});

await test("a task checklist checkpoint buys half the exploration budget, not a full refill", async () => {
  const h = await setup();
  await explore(h);
  assert.equal(h.call({ toolName: "read", input: { path: "blocked.ts" } }).block, true);
  h.result({
    toolName: "task_checklist",
    isError: false,
    content: [],
    details: { stage: "Half", next: "Continue after half budget", criteria: [] },
  });
  for (let i = 0; i < 24; i++) h.result(readResult(200 + i));
  const blocked = h.call({ toolName: "read", input: { path: "overflow.ts" } });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /INTERMEDIATE checkpoint/);
});

await test("observed PowerShell failures get specific lessons without inventing success", () => {
  assert.match(
    toolFailureLesson("Select-Object: Missing argument for parameter First")!,
    /requires a number/,
  );
  assert.match(
    toolFailureLesson("Measure-Object: AmbiguousParameterSet")!,
    /bytes, not line count/,
  );
  assert.match(toolFailureLesson("ParserError TerminatorExpectedAtEndOfString")!, /quoting once/);
  assert.match(toolFailureLesson("PathNotFound: src/missing.ts")!, /actual returned path/);
  assert.match(
    toolFailureLesson(
      'Select-String : Не удается найти параметр, соответствующий имени параметра "Recurse". строка:2 знак:118',
    )!,
    /has no -Recurse parameter/,
  );
  assert.match(
    toolFailureLesson(
      'project_pointers : Имя "project_pointers" не распознано как имя командлета, функции, файла сценария или выполняемой программы.',
    )!,
    /tool name, not a shell command/,
  );
  assert.equal(toolFailureLesson("Tests passed"), undefined);
});

await test(
  "read routing is a one-time nudge, preserving explicitly retried shell semantics",
  { skip: process.platform !== "win32" },
  async () => {
    const h = await setup();
    const command = { toolName: "powershell", input: { command: "Get-Content 'file.txt'" } };
    assert.equal(h.call(command).block, true);
    assert.equal(h.call(command), undefined);
    h.reset();
    assert.equal(h.call(command).block, true);
  },
);

await test("known source-replacement shell scripts route to edit while ordinary checks stay available", async () => {
  const h = await setup(undefined, ["read", "edit", "write"]);
  const command = {
    toolName: "powershell",
    input: {
      command:
        "node -e \"const fs=require('fs');let s=fs.readFileSync('stats.cjs','utf8');s=s.replace('old','new');fs.writeFileSync('stats.cjs',s)\"",
    },
  };
  assert.match(h.call(command).reason, /edit.*write/);
  assert.match(
    h.call({
      toolName: "powershell",
      input: { command: "@'\nmodule.exports=1;\n'@ | Set-Content -Path stats.cjs -Encoding UTF8" },
    }).reason,
    /edit.*write/,
  );
  assert.equal(
    h.call({ toolName: "powershell", input: { command: "node --test stats.test.cjs" } }),
    undefined,
  );
});

await test("parallel tool batches reserve exploration slots before results arrive", async () => {
  const h = await setup();
  for (let i = 0; i < 48; i++)
    assert.equal(
      h.call({ toolCallId: `read-${i}`, toolName: "read", input: { path: `f${i}.ts` } }),
      undefined,
    );
  assert.equal(
    h.call({ toolCallId: "overflow", toolName: "read", input: { path: "f48.ts" } }).block,
    true,
  );
  h.result({ ...readResult(0), toolCallId: "read-0" });
  assert.equal(h.call({ toolCallId: "still-full", toolName: "read", input: {} }).block, true);
  h.result({
    toolName: "task_checklist",
    isError: false,
    details: { stage: "Recorded evidence", next: "Inspect final file", criteria: [] },
    content: [],
  });
  assert.equal(h.call({ toolCallId: "next-stage", toolName: "read", input: {} }), undefined);
});

await test("calls blocked by this extension do not consume exploration slots", async () => {
  const replacement = {
    toolName: "powershell",
    input: {
      command:
        "node -e \"const fs=require('fs');let s=fs.readFileSync('stats.cjs','utf8');s=s.replace('old','new');fs.writeFileSync('stats.cjs',s)\"",
    },
  };
  const redirected = await setup(undefined, ["read", "edit", "task_checklist"]);
  assert.equal(redirected.call({ ...replacement, toolCallId: "redirected" }).block, true);
  redirected.result({
    ...replacement,
    toolCallId: "redirected",
    isError: true,
    content: [
      { type: "text", text: "Use the active edit or write tool for this source replacement" },
    ],
  });
  for (let i = 0; i < 47; i++) redirected.result({ ...readResult(i), toolCallId: `read-${i}` });
  assert.equal(redirected.call({ toolName: "read", input: { path: "last.ts" } }), undefined);
  redirected.result({ ...readResult(47), toolCallId: "read-47" });
  assert.equal(redirected.call({ toolName: "read", input: { path: "overflow.ts" } }).block, true);
});

await test("an identical failing call is blocked after two failures and ends the turn instead of looping", async () => {
  const h = await setup();
  const input = { path: "missing.ts" };
  const failure = {
    toolName: "read",
    isError: true,
    input,
    content: [{ type: "text" as const, text: "ENOENT: missing.ts" }],
  };
  assert.equal(h.call({ toolCallId: "first", toolName: "read", input }), undefined);
  h.result({ ...failure, toolCallId: "first" });
  assert.equal(h.call({ toolCallId: "second", toolName: "read", input }), undefined);
  h.result({ ...failure, toolCallId: "second" });
  const blocked = h.call({ toolCallId: "third", toolName: "read", input });
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /already failed 2 times/);
  assert.match(blocked.reason, /ENOENT/);
  const fourth = h.call({ toolCallId: "fourth", toolName: "read", input });
  const fifth = h.call({ toolCallId: "fifth", toolName: "read", input });
  const sixth = h.call({ toolCallId: "sixth", toolName: "read", input });
  const stopped = h.call({ toolCallId: "seventh", toolName: "read", input });
  assert.equal(fourth.terminate, undefined);
  assert.equal(fifth.terminate, undefined);
  assert.equal(sixth.terminate, undefined);
  assert.equal(stopped.terminate, true);
  assert.match(stopped.reason, /already failed 2 times/);
  const message = h.messages.at(-1) as { customType: string; display: boolean; content: string };
  assert.equal(message.customType, "pi-gui.run-stopped");
  assert.equal(message.display, true);
  assert.match(message.content, /This exact call already failed/);
});

await test("identical successful listing calls are blocked after two repeats and reset after a source edit", async () => {
  const h = await setup();
  const input = {
    command:
      'Set-Location "D:\\Projects\\Games\\Clicker"; $items = @(Get-ChildItem -Force .\\art -ErrorAction SilentlyContinue); Write-Output "ART_COUNT=$($items.Count)"',
  };
  const same = {
    toolName: "bash",
    isError: false,
    input,
    content: [{ type: "text" as const, text: "0 ART_COUNT=0" }],
  };
  for (const id of ["list-1", "list-2"]) {
    assert.equal(h.call({ toolCallId: id, toolName: "bash", input }), undefined);
    h.result({ ...same, toolCallId: id });
  }
  const blocked = h.call({ toolCallId: "list-3", toolName: "bash", input });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /same result 2 times/i);
  assert.match(blocked.reason, /ART_COUNT=0/);
  assert.match(blocked.reason, /do not resend/i);
  // A different command with the same empty result keeps its own counter (family guard handles variants).
  assert.equal(
    h.call({
      toolCallId: "other-cmd",
      toolName: "bash",
      input: { command: 'Write-Output "ART_COUNT=0"' },
    }),
    undefined,
  );
  // A confirmed source change clears the identical-result history.
  h.result({
    toolName: "edit",
    isError: false,
    input: { path: "src/main.rs" },
    content: [{ type: "text", text: "Successfully replaced 1 block(s)" }],
  });
  assert.equal(h.call({ toolCallId: "list-4", toolName: "bash", input }), undefined);
});

await test("bash results that differ only by an inserted essence marker hash differently", async () => {
  const prefix = "x".repeat(300);
  const base = `${prefix}\nCOMMON TAIL`;
  const marked = `${prefix}\n[Middle omitted. Essence of omitted region: summary: 3 checks failed. Use transcript_output.]\nCOMMON TAIL`;
  const other = `${prefix}\n[Middle omitted. Essence of omitted region: summary: 1 check failed. Use transcript_output.]\nCOMMON TAIL`;
  assert.equal(resultContentDigest(base), resultContentDigest(base));
  assert.notEqual(resultContentDigest(base), resultContentDigest(marked));
  assert.notEqual(resultContentDigest(marked), resultContentDigest(other));

  const h = await setup();
  const input = { command: 'Set-Location "D:\\Games"; Get-ChildItem .\\art' };
  const result = (text: string) => ({
    toolName: "bash",
    isError: false,
    input,
    content: [{ type: "text" as const, text }],
  });
  // Alternating unmarked/marked outputs share the first 200 characters but are different results.
  for (const [id, text] of [
    ["m1", base],
    ["m2", marked],
  ] as const) {
    assert.equal(h.call({ toolCallId: id, toolName: "bash", input }), undefined);
    h.result({ ...result(text), toolCallId: id });
  }
  assert.equal(
    h.call({ toolCallId: "m3", toolName: "bash", input }),
    undefined,
    "a different essence marker is not the same result",
  );
  h.result({ ...result(base), toolCallId: "m3" });
  h.result({ ...result(base), toolCallId: "m3" });
  const blocked = h.call({ toolCallId: "m4", toolName: "bash", input });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /same result 2 times/i);
});

await test("a changed call or a successful edit clears the repeated-failure guard", async () => {
  const h = await setup();
  const input = { path: "missing.ts" };
  const failure = {
    toolName: "read",
    isError: true,
    input,
    content: [{ type: "text" as const, text: "ENOENT: missing.ts" }],
  };
  h.call({ toolCallId: "a", toolName: "read", input });
  h.result({ ...failure, toolCallId: "a" });
  h.call({ toolCallId: "b", toolName: "read", input });
  h.result({ ...failure, toolCallId: "b" });
  // A different path is a different call and stays available.
  assert.equal(
    h.call({ toolCallId: "other", toolName: "read", input: { path: "present.ts" } }),
    undefined,
  );
  h.result({ ...readResult(0), toolCallId: "other" });
  // An unrelated success does not clear the failing call's history.
  assert.equal(h.call({ toolCallId: "c", toolName: "read", input }).block, true);
  h.result({ toolName: "edit", isError: false, input: {}, content: [] });
  assert.equal(h.call({ toolCallId: "d", toolName: "read", input }), undefined);
});

await test("a repeatedly rejected checklist call is stopped with a criterion hint", async () => {
  const h = await setup();
  const input = { criteria: [{ id: "build", status: "verified" }], resume: true };
  const failure = {
    toolName: "task_checklist",
    isError: true,
    input,
    content: [
      {
        type: "text" as const,
        text: 'Criterion "build": verified needs evidence set to a tool-call ID.',
      },
    ],
  };
  for (const toolCallId of ["a", "b"]) {
    assert.equal(h.call({ toolCallId, toolName: "task_checklist", input }), undefined);
    h.result({ ...failure, toolCallId });
  }
  const blocked = h.call({ toolCallId: "c", toolName: "task_checklist", input });
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /criterion or evidence/);
  assert.match(blocked.reason, /already failed 2 times/);
});

await test("a verification command bypasses the exploration gate without consuming a slot", async () => {
  const h = await setup();
  await explore(h);
  const check = {
    toolCallId: "check",
    toolName: "bash",
    input: {
      command: "Set-Location apps/desktop; pnpm run typecheck 2>&1 | Select-Object -Last 5",
    },
  };
  assert.equal(h.call(check), undefined);
  h.result({
    toolName: "bash",
    toolCallId: "check",
    input: check.input,
    isError: false,
    content: [],
  });
  // The check is allowed, but the checkpoint is still due: a read needs the checklist update.
  assert.equal(h.call({ toolName: "read", input: { path: "after-check.ts" } }).block, true);
});

await test("an unregistered checklist disables the guard; a deferred one names the tool without a dead-end search hint", async () => {
  const unregistered = await setup(undefined, ["read"], ["read"]);
  await explore(unregistered);
  assert.equal(unregistered.call({ toolName: "read", input: {} }), undefined);
  const deferred = await setup(undefined, ["read"]);
  await explore(deferred);
  const reminder = deferred.call({ toolName: "read", input: {} });
  assert.equal(reminder.block, true);
  // Session 01a26f09: tool_search("task_checklist") returned other tools and
  // tool_search("checklist") returned nothing, so the hint sent the model into a dead end.
  assert.match(reminder.reason, /task_checklist/);
  assert.doesNotMatch(reminder.reason, /tool_search/);
});

await test("parallel blocked calls receive one reminder per turn, not multiple ignored-reminder strikes", async () => {
  const h = await setup();
  await explore(h);
  h.nextTurn();
  for (let i = 0; i < 5; i++)
    assert.equal(
      h.call({ toolName: "read", toolCallId: `blocked-${i}`, input: {} }).terminate,
      undefined,
    );
});

// Copied from a session where the model wrote this notice into a new file with an invented ID.
const omissionNotice =
  '[Historical data omitted from this request. Recover with transcript_output({"id":"call_2e36bddcfbe047a1a6c97d2d","source":"arguments","field":"/content","offset":0}); load it with tool_search first.]';
const sourceCall = (id: string, name: string, path: string, args: object) => ({
  id: `entry-${id}`,
  type: "message",
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id, name, arguments: { path, ...args } }],
  },
});
// Saved sessions mark failures with isError and leave successful results unmarked.
const sourceOutcome = (toolCallId: string, failed = false) => ({
  type: "message",
  message: {
    role: "toolResult",
    toolCallId,
    toolName: "write",
    ...(failed ? { isError: true } : {}),
    content: [],
  },
});
const sourceHistory = [
  sourceCall("failed-write", "write", "view.tsx", { content: "broken" }),
  sourceOutcome("failed-write", true),
  sourceCall("real-write", "write", "view.tsx", { content: "real content" }),
  sourceOutcome("real-write"),
  sourceCall("css-write", "write", "styles.css", { content: "real css" }),
  sourceOutcome("css-write"),
];
const sourceTools = ["read", "edit", "write"];

await test("a write or edit that copies the omission notice is blocked before the file changes and names the real earlier write", async () => {
  const h = await setup(undefined, sourceTools, sourceTools, sourceHistory);
  const write = h.call({
    toolName: "write",
    toolCallId: "copy-1",
    input: { path: "view.tsx", content: omissionNotice },
  });
  assert.equal(write?.block, true);
  assert.match(write.reason, /nothing was written/i);
  assert.match(write.reason, /"id":"real-write"/);
  assert.doesNotMatch(write.reason, /failed-write|css-write|call_2e36bdd/);
  for (const input of [
    { path: "view.tsx", edits: [{ oldText: "old", newText: omissionNotice }] },
    { path: "view.tsx", oldText: "old", newText: `${omissionNotice}\n` },
  ]) {
    const edit = h.call({ toolName: "edit", toolCallId: "copy-2", input });
    assert.equal(edit?.block, true);
    assert.match(edit.reason, /nothing was changed/i);
    assert.match(edit.reason, /"id":"real-write"/);
  }
});

await test("repairing a notice on disk, quoting it in code and ordinary writes stay allowed", async () => {
  const h = await setup(undefined, sourceTools, sourceTools, sourceHistory);
  assert.equal(
    h.call({
      toolName: "edit",
      input: { path: "view.tsx", edits: [{ oldText: omissionNotice, newText: "real content" }] },
    }),
    undefined,
  );
  assert.equal(
    h.call({
      toolName: "write",
      input: { path: "spec.ts", content: `const notice = ${JSON.stringify(omissionNotice)};` },
    }),
    undefined,
  );
  assert.equal(
    h.call({ toolName: "write", input: { path: "view.tsx", content: "real content" } }),
    undefined,
  );
});

await test("a copied notice for a never-written path asks for composed content, and cloud routes stay untouched", async () => {
  const h = await setup(undefined, sourceTools, sourceTools, sourceHistory);
  const result = h.call({ toolName: "write", input: { path: "new.ts", content: omissionNotice } });
  assert.equal(result?.block, true);
  assert.match(result.reason, /No earlier write to this path/);
  assert.doesNotMatch(result.reason, /real-write/);
  const cloud = await setup(
    "https://api.example.invalid/v1",
    sourceTools,
    sourceTools,
    sourceHistory,
  );
  assert.equal(
    cloud.call({ toolName: "write", input: { path: "view.tsx", content: omissionNotice } }),
    undefined,
  );
});

await test("a repeated search for one literal is blocked instead of reworded", async () => {
  const h = await setup();
  const guid = "7108fe287d6073ca4a1bd68a4ff06c1b";
  const commands = [
    `Select-String -Path *.meta -Pattern "${guid}"`,
    `Get-ChildItem -Recurse -Filter *.meta | Select-String "${guid}"`,
    `Get-ChildItem -Recurse -Filter *.dll.meta | Select-String -Pattern ${guid}`,
    `Test-Path ${guid}`,
    `Invoke-WebRequest -Uri "https://example.invalid/${guid}"`,
  ];
  commands.forEach((command, index) => {
    assert.equal(
      h.call({ toolName: "bash", toolCallId: `c${index}`, input: { command, host_access: true } }),
      undefined,
    );
    h.result({
      toolName: "bash",
      toolCallId: `c${index}`,
      isError: false,
      input: { command, host_access: true },
      content: [{ type: "text", text: "no matches" }],
    });
  });
  const blocked = h.call({
    toolName: "bash",
    toolCallId: "c5",
    input: { command: `Select-String -Path * -Pattern ${guid}`, host_access: true },
  });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /7108fe28/);
  assert.match(blocked.reason, /different ways/);
  // A different literal is not blocked by this dead end.
  assert.equal(
    h.call({ toolName: "grep", input: { pattern: "24a0acb6545d17d1196875d5489e91b0" } }),
    undefined,
  );
});

await test("checklist rewrites stop refilling the exploration budget after three times", async () => {
  const h = await setup();
  const update = (next: string) =>
    h.result({
      toolName: "task_checklist",
      isError: false,
      content: [],
      details: { stage: "stage", next, criteria: [{ id: "check", status: "pending" }] },
    });
  for (let index = 0; index < 3; index += 1) update(`next ${index}`);
  await explore(h);
  assert.equal(h.call({ toolName: "read", input: { path: "x.ts" } })?.block, true);
  // A fourth rewrite is still a checkpoint, but it no longer refills the budget.
  update("next 3");
  const blocked = h.call({ toolName: "read", input: { path: "y.ts" } });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /no longer refill/);
  // A real source change resets the refill allowance and halves the spent budget (48 → 24),
  // then the next accepted rewrite halves it again (24 → 12): 36 further results fit, not 48.
  h.result({ toolName: "edit", isError: false, content: [] });
  update("next 4");
  for (let i = 0; i < 35; i++) h.result(readResult(300 + i));
  assert.equal(h.call({ toolName: "read", input: { path: "z.ts" } }), undefined);
  h.result(readResult(399));
  assert.equal(h.call({ toolName: "read", input: { path: "overflow.ts" } })?.block, true);
});

await test(
  "single-file shell reads, paged reads and searches route to tracked tools; hacks are stopped once",
  { skip: process.platform !== "win32" },
  async () => {
    const h = await setup(undefined, ["read", "grep", "edit", "write"]);
    assert.match(
      h.call({
        toolName: "bash",
        input: { command: "Get-Content 'src/settings.ts' | Select-Object -First 20" },
      }).reason,
      /read.*limit 20/,
    );
    assert.match(
      h.call({
        toolName: "bash",
        input: { command: "Select-String -Path 'src/app.ts' -Pattern 'TODO'" },
      }).reason,
      /grep.*TODO/,
    );
    assert.match(
      h.call({
        toolName: "bash",
        input: { command: "Get-ChildItem Assets | ForEach-Object { $_.LastWriteTime = Get-Date }" },
      }).reason,
      /timestamps/,
    );
    assert.match(
      h.call({
        toolName: "bash",
        input: {
          command: "Copy-Item 'D:/game/Unity.HDRP.dll' 'G:/proj/Assets/Plugins/Unity.HDRP.dll'",
        },
      }).reason,
      /DLLs/,
    );
    // A one-time nudge preserves explicitly retried shell semantics.
    assert.equal(
      h.call({
        toolName: "bash",
        input: { command: "Get-Content 'src/settings.ts' | Select-Object -First 20" },
      }),
      undefined,
    );
  },
);

await test("repeated cached verification without source changes is blocked for loopback and cloud models", async () => {
  const command = "cargo test --release --manifest-path Games/bullet-and-blight/Cargo.toml";
  const prefixed = `cd D:/Projects/SusukiGame; ${command}`;
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.invalid/v1"]) {
    const h = await setup(baseUrl);
    for (const [id, runCommand, cached] of [
      ["v1", command, false],
      ["v2", prefixed, true],
    ] as const) {
      assert.equal(
        h.call({
          toolCallId: id,
          toolName: "bash",
          input: { command: runCommand, timeout: 600 },
        }),
        undefined,
      );
      h.result({
        toolCallId: id,
        toolName: "bash",
        isError: false,
        input: { command: runCommand, timeout: 600 },
        content: [
          {
            type: "text",
            text: cached ? "[Cached verification result: 21 passed]" : "21 passed",
          },
        ],
        details: cached ? { piGuiVerificationCache: { hit: true } } : {},
      });
    }
    const blocked = h.call({
      toolCallId: "v3",
      toolName: "bash",
      input: { command, timeout: 600 },
    });
    assert.equal(blocked?.block, true, baseUrl);
    assert.match(blocked.reason, /already succeeded 2 times/i);
    assert.match(blocked.reason, /without (?:any )?source change|unchanged workspace/i);
    assert.match(blocked.reason, /existing call ID|reuse/i);
    h.result({ toolName: "edit", isError: false, input: { path: "main.rs" }, content: [] });
    assert.equal(
      h.call({
        toolCallId: "v4",
        toolName: "bash",
        input: { command, timeout: 600 },
      }),
      undefined,
      `source edit must clear repeat guard (${baseUrl})`,
    );
  }
});

await test("repeated project_verify calls without source changes are blocked for loopback and cloud models", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.invalid/v1"]) {
    const h = await setup(baseUrl);
    for (const [id, timeout, cached] of [
      ["pv1", 300, false],
      ["pv2", 600, true],
    ] as const) {
      const input = { check: "test", timeout };
      assert.equal(h.call({ toolCallId: id, toolName: "project_verify", input }), undefined);
      h.result({
        toolCallId: id,
        toolName: "project_verify",
        isError: false,
        input,
        content: [
          {
            type: "text",
            text: cached
              ? "Passed npm test\nCheck ID: pv2\n[Cached verification result: npm test]"
              : "Passed npm test\nCheck ID: pv1",
          },
        ],
        details: {
          verification: { success: true, check: "test" },
          ...(cached ? { piGuiVerificationCache: { hit: true } } : {}),
        },
      });
    }
    const blocked = h.call({
      toolCallId: "pv3",
      toolName: "project_verify",
      input: { check: "test", timeout: 900 },
    });
    assert.equal(blocked?.block, true, baseUrl);
    assert.match(blocked.reason, /already succeeded 2 times/i);
    assert.match(blocked.reason, /project_verify/);
    h.result({ toolName: "edit", isError: false, input: { path: "main.rs" }, content: [] });
    assert.equal(
      h.call({ toolCallId: "pv4", toolName: "project_verify", input: { check: "test" } }),
      undefined,
      `source edit must clear project_verify repeat guard (${baseUrl})`,
    );
  }
});

await test("distinct successful verification calls without source changes are capped", async () => {
  const h = await setup();
  for (let index = 0; index < 24; index += 1) {
    const command = `cargo test --release --package p${index}`;
    assert.equal(
      h.call({ toolCallId: `distinct-${index}`, toolName: "bash", input: { command } }),
      undefined,
    );
    h.result({
      toolCallId: `distinct-${index}`,
      toolName: "bash",
      isError: false,
      input: { command },
      content: [{ type: "text", text: "ok" }],
    });
  }
  const blocked = h.call({
    toolCallId: "distinct-overflow",
    toolName: "bash",
    input: { command: "cargo test --release --package overflow" },
  });
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /24 successful verification calls/);
  h.result({ toolName: "edit", isError: false, input: { path: "main.rs" }, content: [] });
  assert.equal(
    h.call({
      toolCallId: "distinct-after",
      toolName: "bash",
      input: { command: "cargo test --release --package overflow" },
    }),
    undefined,
  );
});

await test("varying rejected checklist calls are capped with evidence and not_applicable guidance", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.invalid/v1"]) {
    const h = await setup(baseUrl);
    for (let index = 0; index < 3; index += 1) {
      const input = {
        criteria: [{ id: "bench", status: "verified", evidence: `call_guessed_${index}` }],
      };
      assert.equal(
        h.call({ toolCallId: `check-${index}`, toolName: "task_checklist", input }),
        undefined,
      );
      h.result({
        toolCallId: `check-${index}`,
        toolName: "task_checklist",
        isError: true,
        input,
        content: [
          {
            type: "text",
            text: `Criterion "bench": evidence "call_guessed_${index}" is not a tool call in this thread. Eligible checks after the last edit: call_real_0123456789abcdef ("cargo test").`,
          },
        ],
      });
    }
    const blocked = h.call({
      toolCallId: "check-blocked",
      toolName: "task_checklist",
      input: {
        criteria: [{ id: "bench", status: "verified", evidence: "call_guessed_9" }],
      },
    });
    assert.equal(blocked?.block, true, baseUrl);
    assert.match(blocked.reason, /task_checklist failed 3 times/i);
    assert.match(blocked.reason, /eligible call IDs/i);
    assert.match(blocked.reason, /not_applicable/i);
    assert.match(blocked.reason, /(?:invent|guess)/i);
    h.result({
      toolName: "task_checklist",
      isError: false,
      content: [],
      details: {
        stage: "Checklist corrected",
        next: "Report the blocker",
        criteria: [{ id: "bench", status: "not_applicable", reason: "manual visual check" }],
      },
    });
    assert.equal(
      h.call({ toolCallId: "check-after", toolName: "task_checklist", input: {} }),
      undefined,
      `accepted checklist update must clear failure guard (${baseUrl})`,
    );
  }
});

await test("a stale latest checklist failure blocks repeats until fresh standalone verification", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.invalid/v1"]) {
    const h = await setup(baseUrl);
    const input = { criteria: [{ id: "bench", status: "verified", evidence: "latest" }] };
    assert.equal(h.call({ toolCallId: "latest-1", toolName: "task_checklist", input }), undefined);
    h.result({
      toolCallId: "latest-1",
      toolName: "task_checklist",
      isError: true,
      input,
      content: [
        {
          type: "text",
          text: 'Criterion "bench": evidence "latest" needs a successful verification check after the last edit matching this criterion. No eligible check has run after the last edit.',
        },
      ],
    });
    const retry = h.call({ toolCallId: "latest-2", toolName: "task_checklist", input });
    assert.equal(retry?.block, true, baseUrl);
    assert.match(retry.reason, /fresh standalone verification/i);
    assert.match(retry.reason, /EXIT=\$LASTEXITCODE/);
    assert.equal(
      h.call({
        toolCallId: "not-applicable",
        toolName: "task_checklist",
        input: {
          criteria: [{ id: "bench", status: "not_applicable", reason: "manual check" }],
        },
      }),
      undefined,
      `non-verified updates stay allowed (${baseUrl})`,
    );
    h.result({
      toolCallId: "fresh-check",
      toolName: "bash",
      isError: false,
      input: {
        command: 'node --test --test-isolation=none test/bench.test.js; "EXIT=$LASTEXITCODE"',
      },
      content: [{ type: "text", text: "tests passed" }],
    });
    assert.equal(
      h.call({ toolCallId: "latest-3", toolName: "task_checklist", input }),
      undefined,
      `fresh standalone check (including its exit report) clears the lock (${baseUrl})`,
    );
  }
});

await test("checklist recovery stays open for non-verified updates and new check evidence", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.invalid/v1"]) {
    const failThree = async () => {
      const h = await setup(baseUrl);
      for (let index = 0; index < 3; index += 1) {
        const input = {
          criteria: [{ id: "bench", status: "verified", evidence: `call_guessed_${index}` }],
        };
        h.call({ toolCallId: `fail-${index}`, toolName: "task_checklist", input });
        h.result({
          toolCallId: `fail-${index}`,
          toolName: "task_checklist",
          isError: true,
          input,
          content: [{ type: "text", text: "bad evidence" }],
        });
      }
      return h;
    };

    const cleanup = await failThree();
    assert.equal(
      cleanup.call({
        toolCallId: "cleanup",
        toolName: "task_checklist",
        input: {
          criteria: [{ id: "bench", status: "not_applicable", reason: "manual check" }],
        },
      }),
      undefined,
      `non-verified cleanup must stay callable (${baseUrl})`,
    );

    const recovered = await failThree();
    assert.equal(
      recovered.call({
        toolCallId: "blocked-verified",
        toolName: "task_checklist",
        input: { criteria: [{ id: "bench", status: "verified", evidence: "call_new" }] },
      })?.block,
      true,
    );
    recovered.result({
      toolCallId: "fresh-check",
      toolName: "bash",
      isError: false,
      input: { command: "node --test" },
      content: [{ type: "text", text: "tests passed" }],
    });
    assert.equal(
      recovered.call({
        toolCallId: "after-check",
        toolName: "task_checklist",
        input: { criteria: [{ id: "bench", status: "verified", evidence: "latest" }] },
      }),
      undefined,
      `new successful evidence must unlock checklist updates (${baseUrl})`,
    );
  }
});

await test("a long silent run emits its status card during a tool loop", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const h = await setup();
    h.reset();
    h.call({ toolCallId: "read-1", toolName: "read", input: { path: "a.ts" } });
    mock.timers.tick(21 * 60_000);
    h.result({ ...readResult(0), toolCallId: "read-1" });
    const cards = () => h.entries.filter((entry) => entry.type === "pi-gui.card");
    assert.equal(cards().length, 1);
    assert.match(JSON.stringify(cards()[0]), /Long run/);
    h.turnEnd();
    assert.equal(cards().length, 1, "turn_end must not duplicate the in-loop card");
    mock.timers.tick(21 * 60_000);
    h.call({ toolCallId: "read-2", toolName: "read", input: { path: "b.ts" } });
    h.result({ ...readResult(1), toolCallId: "read-2" });
    assert.equal(cards().length, 2);
  } finally {
    mock.timers.reset();
  }
});

await test("a long silent run shows a status card at most every twenty minutes", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const h = await setup();
    h.reset();
    h.call({ toolName: "read", input: { path: "a.ts" } });
    mock.timers.tick(21 * 60_000);
    h.turnEnd();
    h.turnEnd();
    const cards = h.entries.filter((entry) => entry.type === "pi-gui.card");
    assert.equal(cards.length, 1);
    assert.match(JSON.stringify(cards[0]), /Long run/);
    mock.timers.tick(21 * 60_000);
    h.turnEnd();
    assert.equal(h.entries.filter((entry) => entry.type === "pi-gui.card").length, 2);
  } finally {
    mock.timers.reset();
  }
});

await test(
  "cloud routes also redirect simple shell reads and searches once",
  { skip: process.platform !== "win32" },
  async () => {
    const h = await setup("https://api.example.invalid/v1", ["read", "grep"]);
    const readCommand = "Get-Content 'src/settings.ts' | Select-Object -First 20";
    const read = h.call({ toolName: "bash", input: { command: readCommand } });
    assert.equal(read?.block, true);
    assert.match(read.reason, /read.*src\/settings\.ts.*limit 20/);
    assert.equal(h.call({ toolName: "bash", input: { command: readCommand } }), undefined);

    const searchCommand = "Select-String -Path 'src/app.ts' -Pattern 'TODO'";
    const search = h.call({ toolName: "bash", input: { command: searchCommand } });
    assert.equal(search?.block, true);
    assert.match(search.reason, /grep.*src\/app\.ts.*TODO/);
    assert.equal(h.call({ toolName: "bash", input: { command: searchCommand } }), undefined);

    assert.equal(
      h.call({ toolName: "bash", input: { command: "Get-Content stats.json | ConvertFrom-Json" } }),
      undefined,
    );
    const shellOnly = await setup("https://api.example.invalid/v1", ["bash"]);
    assert.equal(
      shellOnly.call({ toolName: "bash", input: { command: "Get-Content src/settings.ts" } }),
      undefined,
    );
  },
);

await test("fresh custom Node check clears stale latest retry lock", async () => {
  const h = await setup();
  const input = { criteria: [{ id: "runtime", status: "verified", evidence: "latest" }] };
  assert.equal(h.call({ toolCallId: "latest-1", toolName: "task_checklist", input }), undefined);
  h.result({
    toolCallId: "latest-1",
    toolName: "task_checklist",
    isError: true,
    input,
    content: [
      {
        type: "text",
        text: 'Criterion "runtime": evidence "latest" needs a successful verification check after the last edit matching this criterion.',
      },
    ],
  });
  assert.equal(h.call({ toolCallId: "latest-2", toolName: "task_checklist", input })?.block, true);
  h.result({
    toolCallId: "custom-node",
    toolName: "bash",
    isError: false,
    input: { command: "node .tmp_verify.cjs" },
    details: { piGuiWorkspace: { changed: false, changeState: "unchanged" } },
    content: [{ type: "text", text: "diag: timers 0" }],
  });
  assert.equal(h.call({ toolCallId: "latest-3", toolName: "task_checklist", input }), undefined);
});

await test("UI/style edits require reading an existing DESIGN.md on loopback and cloud routes", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "pi-gui-design-doc-"));
  try {
    writeFileSync(join(workspace, "DESIGN.md"), "Destructive buttons stay gray, never red.\n");
    const styleEdit = {
      toolName: "edit",
      input: {
        path: "src/button.ts",
        edits: [{ oldText: 'background: "gray"', newText: 'background: "red"' }],
      },
    };
    const readDesign = [
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "read-design", name: "read", arguments: { path: "DESIGN.md" } },
          ],
        },
      },
      {
        type: "message",
        message: { role: "toolResult", toolCallId: "read-design", isError: false, content: [] },
      },
    ];
    for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.com/v1"]) {
      const blocked = await setup(baseUrl, ["read", "edit"], ["read", "edit"], [], workspace);
      const verdict = blocked.call(styleEdit);
      assert.equal(verdict?.block, true, baseUrl);
      assert.match(verdict.reason, /DESIGN\.md/);
      assert.match(verdict.reason, /ask_user/);
      assert.equal(
        blocked.call({
          toolName: "edit",
          input: {
            path: "src/ledger.ts",
            edits: [{ oldText: "amount", newText: "value" }],
          },
        }),
        undefined,
        "non-style source edits remain available",
      );
      const allowed = await setup(
        baseUrl,
        ["read", "edit"],
        ["read", "edit"],
        readDesign,
        workspace,
      );
      assert.equal(allowed.call(styleEdit), undefined, "after reading DESIGN.md");
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

await test("confirmed read-only custom shell assertions clear the stale latest lock", async () => {
  for (const [name, command, changed] of [
    ["node-inline", 'node --input-type=module -e "console.log(1)"', false],
    ["read-only-search", "Select-String -Path src/ledger.ts -Pattern 'amount'", false],
    ["mutating", "Set-Content -Path src/ledger.ts -Value changed", true],
  ] as const) {
    const h = await setup();
    const input = { criteria: [{ id: "rename", status: "verified", evidence: "latest" }] };
    assert.equal(h.call({ toolCallId: `${name}-1`, toolName: "task_checklist", input }), undefined);
    h.result({
      toolCallId: `${name}-1`,
      toolName: "task_checklist",
      isError: true,
      input,
      content: [
        {
          type: "text",
          text: 'Criterion "rename": evidence "latest" needs a successful verification check after the last edit matching this criterion.',
        },
      ],
    });
    assert.equal(
      h.call({ toolCallId: `${name}-2`, toolName: "task_checklist", input })?.block,
      true,
    );
    h.result({
      toolCallId: `${name}-check`,
      toolName: "bash",
      isError: false,
      input: { command },
      details: { piGuiWorkspace: { changed, changeState: changed ? "changed" : "unchanged" } },
      content: [{ type: "text", text: changed ? "changed" : "OK" }],
    });
    const next = h.call({ toolCallId: `${name}-3`, toolName: "task_checklist", input });
    assert.equal(next?.block === true, changed, name);
  }
});

await test("latest retry lock is per criterion and a cached repeat does not clear it", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.com/v1"]) {
    const h = await setup(baseUrl);
    const command = "node --test --test-isolation=none test/bench.test.js";
    assert.equal(
      h.call({ toolCallId: "check-1", toolName: "bash", input: { command } }),
      undefined,
    );
    h.result({
      toolCallId: "check-1",
      toolName: "bash",
      isError: false,
      input: { command },
      content: [{ type: "text", text: "tests passed" }],
    });
    const inputA = { criteria: [{ id: "bench", status: "verified", evidence: "latest" }] };
    assert.equal(
      h.call({ toolCallId: "a-1", toolName: "task_checklist", input: inputA }),
      undefined,
    );
    h.result({
      toolCallId: "a-1",
      toolName: "task_checklist",
      isError: true,
      input: inputA,
      content: [
        {
          type: "text",
          text: 'Criterion "bench": evidence "latest" needs a successful verification check after the last edit matching this criterion.',
        },
      ],
    });
    const inputB = { criteria: [{ id: "other", status: "verified", evidence: "latest" }] };
    assert.equal(
      h.call({ toolCallId: "b-1", toolName: "task_checklist", input: inputB }),
      undefined,
      `another criterion must not inherit the lock (${baseUrl})`,
    );
    const mixed = h.call({
      toolCallId: "ab-1",
      toolName: "task_checklist",
      input: {
        criteria: [
          { id: "bench", status: "verified", evidence: "latest" },
          { id: "other", status: "verified", evidence: "latest" },
        ],
      },
    });
    assert.equal(mixed?.block, true);
    assert.match(mixed.reason, /Criterion "bench"/);
    assert.match(mixed.reason, /Other criteria can be updated separately/);
    // The same successful command without a source change is cached evidence, not fresh.
    assert.equal(
      h.call({ toolCallId: "check-2", toolName: "bash", input: { command } }),
      undefined,
    );
    h.result({
      toolCallId: "check-2",
      toolName: "bash",
      isError: false,
      input: { command },
      content: [{ type: "text", text: "tests passed" }],
    });
    assert.equal(
      h.call({ toolCallId: "a-2", toolName: "task_checklist", input: inputA })?.block,
      true,
      `cached repeat must not clear the lock (${baseUrl})`,
    );
    const fresh = "node --check src/bench.js";
    assert.equal(
      h.call({ toolCallId: "check-3", toolName: "bash", input: { command: fresh } }),
      undefined,
    );
    h.result({
      toolCallId: "check-3",
      toolName: "bash",
      isError: false,
      input: { command: fresh },
      content: [{ type: "text", text: "syntax OK" }],
    });
    assert.equal(
      h.call({ toolCallId: "a-3", toolName: "task_checklist", input: inputA }),
      undefined,
      `new standalone evidence clears the lock (${baseUrl})`,
    );
  }
});

await test("the same failing test target is blocked after two runs and resets after a source edit", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.com/v1"]) {
    const h = await setup(baseUrl);
    for (let index = 0; index < 2; index += 1) {
      const command =
        index === 0
          ? "node --test test/server.test.js"
          : "node --test test/server.test.js --test-reporter=spec";
      assert.equal(
        h.call({ toolCallId: `fail-${index}`, toolName: "bash", input: { command } }),
        undefined,
      );
      h.result({
        toolCallId: `fail-${index}`,
        toolName: "bash",
        isError: true,
        input: { command },
        content: [{ type: "text", text: "not ok 1 server rejects bad input" }],
      });
    }
    const blocked = h.call({
      toolCallId: "fail-2",
      toolName: "bash",
      input: { command: "node --test test/server.test.js 2>&1" },
    });
    assert.equal(blocked?.block, true, baseUrl);
    assert.match(blocked.reason, /same verification target/i);
    assert.match(blocked.reason, /failed 2 times/i);
    assert.match(blocked.reason, /source edit/i);
    const other = "node --test test/other.test.js";
    assert.equal(
      h.call({ toolCallId: "other", toolName: "bash", input: { command: other } }),
      undefined,
      `a different test target remains available (${baseUrl})`,
    );
    h.result({
      toolCallId: "other",
      toolName: "bash",
      isError: false,
      input: { command: other },
      content: [{ type: "text", text: "tests passed" }],
    });
    const editInput = { path: "src/server.ts", edits: [] };
    h.call({ toolCallId: "edit-1", toolName: "edit", input: editInput });
    h.result({
      toolCallId: "edit-1",
      toolName: "edit",
      isError: false,
      input: editInput,
      content: [{ type: "text", text: "updated" }],
    });
    assert.equal(
      h.call({
        toolCallId: "fail-3",
        toolName: "bash",
        input: { command: "node --test test/server.test.js 2>&1" },
      }),
      undefined,
      `a source edit resets the repeat-failure limit (${baseUrl})`,
    );
  }
});

await test("a green check that fails after edits returns the first new failure and changed paths", async () => {
  for (const baseUrl of ["http://127.0.0.1:47831/v1", "https://api.example.com/v1"]) {
    const h = await setup(baseUrl);
    const command = "node --test test/server.test.js";
    const green = h.result({
      toolCallId: "green-1",
      toolName: "bash",
      isError: false,
      input: { command },
      details: { piGuiShell: { exitCode: 0, cwd: process.cwd() } },
      content: [{ type: "text", text: "✔ passes" }],
    });
    assert.equal(green, undefined);
    h.result({
      toolCallId: "edit-1",
      toolName: "edit",
      isError: false,
      input: {
        path: "src/server.js",
        edits: [{ oldText: "const id = old;", newText: "const id = fixed;" }],
      },
      content: [{ type: "text", text: "Successfully replaced 1 block(s) in src/server.js." }],
    });
    const failureEvent = {
      toolCallId: "fail-after-green",
      toolName: "bash",
      isError: true,
      input: { command },
      details: {
        piGuiShell: { exitCode: 1, cwd: process.cwd() },
        piGuiWorkspace: { fingerprint: "fp-failed-1" },
      },
      content: [
        {
          type: "text",
          text: "✔ passes\n✖ nested path regressed\nAssertionError: 404 !== 200\nCommand exited with code 1",
        },
      ],
    };
    const failed = h.result(failureEvent);
    const text = JSON.stringify(failed?.content);
    assert.match(text, /New failure after green green-1/, baseUrl);
    assert.match(text, /First error: .*nested path regressed/, baseUrl);
    assert.match(text, /AssertionError: 404 !== 200/, baseUrl);
    assert.match(text, /Changed files: src\/server\.js/, baseUrl);
    assert.match(text, /Log: call fail-after-green/, baseUrl);
    assert.match(text, /fix this first failure and rerun once/, baseUrl);
    assert.ok(text.length < 700, `new-failure hint stays concise (${text.length})`);
    assert.equal(
      h.result({ ...failureEvent, toolCallId: "fail-same-state" }),
      undefined,
      `same target and tree state does not repeat the summary (${baseUrl})`,
    );
    h.result({
      toolCallId: "edit-2",
      toolName: "edit",
      isError: false,
      input: { path: "test/server.test.js", edits: [{ oldText: "a", newText: "b" }] },
      content: [{ type: "text", text: "Successfully replaced 1 block(s)." }],
    });
    const secondState = h.result({
      ...failureEvent,
      toolCallId: "fail-new-state",
      details: {
        ...failureEvent.details,
        piGuiWorkspace: { fingerprint: "fp-failed-2" },
      },
    });
    assert.match(
      JSON.stringify(secondState?.content),
      /Changed files: src\/server\.js, test\/server\.test\.js/,
    );
  }
});

await test("an initial red test stays a normal expected failure without a new-failure summary", async () => {
  const h = await setup();
  const command = "node --test test/server.test.js";
  const red = h.result({
    toolCallId: "red-1",
    toolName: "bash",
    isError: true,
    input: { command },
    details: { piGuiShell: { exitCode: 1, cwd: process.cwd() } },
    content: [{ type: "text", text: "✖ initial defect reproduced\nAssertionError: 500 !== 404" }],
  });
  assert.equal(red, undefined);
});

await test("a reused cached failure does not consume another failed target attempt", async () => {
  const h = await setup();
  const command = "node --test test/server.test.js";
  const failureInput = { command };
  assert.equal(h.call({ toolCallId: "f1", toolName: "bash", input: failureInput }), undefined);
  h.result({
    toolCallId: "f1",
    toolName: "bash",
    isError: true,
    input: failureInput,
    details: { piGuiShell: { exitCode: 1 }, piGuiWorkspace: { changed: false } },
    content: [{ type: "text", text: "✖ first failure" }],
  });
  for (let index = 0; index < 2; index += 1) {
    const toolCallId = `f1-reuse-${index}`;
    assert.equal(
      h.call({ toolCallId, toolName: "bash", input: failureInput }),
      undefined,
      "cached failure reuse stays available without tripping the two-run guard",
    );
    h.result({
      toolCallId,
      toolName: "bash",
      isError: true,
      input: failureInput,
      details: {
        piGuiShell: { exitCode: 1, reusedFailure: true },
        piGuiVerificationFailureReuse: { hit: true, sourceCallId: "f1", exitCode: 1 },
        piGuiWorkspace: { changed: false },
      },
      content: [{ type: "text", text: `[Cached failing verification result: call f1]` }],
    });
  }
  assert.equal(
    h.call({ toolCallId: "f1-diagnostic", toolName: "bash", input: failureInput }),
    undefined,
  );
});

await test("edit context is omitted on success and returned on a conflict", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-gui-edit-context-"));
  try {
    writeFileSync(
      join(root, "server.js"),
      "line1\nfunction handle() {\n  const id = fixed;\n  return id;\n}\nline6\n",
    );
    const h = await setup("http://127.0.0.1:47831/v1", ["read"], ["read"], [], root);
    const updated = h.result({
      toolCallId: "edit-context",
      toolName: "edit",
      isError: false,
      input: {
        path: "server.js",
        edits: [{ oldText: "const id = old;", newText: "const id = fixed;" }],
      },
      content: [{ type: "text", text: "Successfully replaced 1 block(s) in server.js." }],
    });
    assert.equal(updated, undefined, "successful edit keeps only the normal confirmation");
    const conflict = h.result({
      toolCallId: "edit-conflict",
      toolName: "edit",
      isError: true,
      input: {
        path: "server.js",
        edits: [{ oldText: "const id = fixed;\n  return broken;", newText: "const id = fixed;" }],
      },
      content: [{ type: "text", text: "Could not find the exact text to replace." }],
    });
    const text = JSON.stringify(conflict?.content);
    assert.match(text, /Current edit context server\.js:1-5/);
    assert.match(text, /3:   const id = fixed;/);
    assert.match(text, /4:   return id;/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test("batch edit context follows the failed edits[n]", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-gui-edit-context-batch-"));
  try {
    writeFileSync(
      join(root, "server.js"),
      "line1\nfunction alpha() {\n  const first = old;\n  return first;\n}\nline6\nfunction beta() {\n  const second = old;\n  return second;\n}\nline11\n",
    );
    const h = await setup("http://127.0.0.1:47831/v1", ["read"], ["read"], [], root);
    const conflict = h.result({
      toolCallId: "edit-batch-conflict",
      toolName: "edit",
      isError: true,
      input: {
        path: "server.js",
        edits: [
          { oldText: "const first = old;\n  return first;", newText: "const first = new;" },
          { oldText: "const second = old;\n  return broken;", newText: "const second = new;" },
        ],
      },
      content: [
        {
          type: "text",
          text: "Could not find edits[1] in server.js. The oldText must match exactly including all whitespace and newlines.",
        },
      ],
    });
    const text = JSON.stringify(conflict?.content);
    assert.match(text, /Current edit context server\.js:6-10/);
    assert.match(text, /8:   const second = old;/);
    assert.match(text, /9:   return second;/);
    assert.doesNotMatch(text, /3:   const first = old;/);

    const typo = h.result({
      toolCallId: "edit-batch-typo",
      toolName: "edit",
      isError: true,
      input: {
        path: "server.js",
        edits: [
          { oldText: "const first = old;\n  return first;", newText: "const first = new;" },
          { oldText: "const second = wrong;\n  return broken;", newText: "const second = old;" },
        ],
      },
      content: [
        {
          type: "text",
          text: "Could not find edits[1] in server.js. The oldText must match exactly including all whitespace and newlines.",
        },
      ],
    });
    const typoText = JSON.stringify(typo?.content);
    assert.match(typoText, /Current edit context server\.js:6-10/);
    assert.match(typoText, /8:   const second = old;/);
    assert.doesNotMatch(typoText, /3:   const first = old;/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
