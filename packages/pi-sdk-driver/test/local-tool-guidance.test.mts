import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { buildLocalToolGuidance } from "../dist/local-tool-guidance.js";

await test("reports separate measurements from inference and progress from promises", () => {
  const text = buildLocalToolGuidance(["read", "write", "bash", "task_checklist"]);
  assert.match(text, /bytes.*lines/);
  assert.match(text, /installed.*implementation/);
  assert.match(text, /not an upper bound/);
  assert.match(text, /tests exist.*tests passed/);
  assert.match(text, /new finding.*next concrete action/);
  assert.match(text, /answered.*do not ask.*again/);
  assert.match(text, /supplied file paths.*skip enumeration/);
  assert.match(text, /explicit restrictions.*shell commands/);
});

await test("small windows bound new workflow guidance while preserving evidence and scope", () => {
  const tools = ["read", "write", "edit", "powershell", "task_checklist", "tool_search"];
  const normal = buildLocalToolGuidance(tools);
  const compact = buildLocalToolGuidance(tools, { compact: true });
  assert.ok(normal.length - compact.length >= 1500);
  assert.match(compact, /bytes.*lines/);
  assert.match(compact, /tests.*passed/);
  assert.match(compact, /known paths.*read/i);
  assert.match(compact, /scope/);
});

await test("guidance follows an explicitly fixed test over conflicting docs and asks only on ambiguous instructions", () => {
  const tools = ["read", "write", "edit", "bash", "task_checklist"];
  const normal = buildLocalToolGuidance(tools);
  const compact = buildLocalToolGuidance(tools, { compact: true });
  assert.match(normal, /explicitly fixed a test or contract/i);
  assert.match(normal, /follow it, fix the code, and report conflicting docs/i);
  assert.match(normal, /ask only when the instruction itself is ambiguous/i);
  assert.match(compact, /user-fixed test\/contract wins/i);
  assert.match(compact, /conflicting docs/i);
  assert.match(compact, /ask only if instruction ambiguous/i);
  assert.match(compact, /never rewrite designated test/i);
});

await test("guidance prefers parallel calls and time-boxed shell commands", () => {
  const text = buildLocalToolGuidance(["read", "write", "edit", "bash", "task_checklist"]);
  assert.match(text, /parallel tool calls/i);
  assert.match(text, /Time-box shell commands/);
  assert.match(text, /tests at most 120s/);
  assert.match(text, /disables the 90 s no-output idle guard/);
  assert.match(text, /reading files belongs to read/);
  assert.match(text, /keep the model, active tool set and system prompt fixed/i);
  assert.doesNotMatch(text, /Do not call task_checklist or goal_status inside a codemode script/);
});

await test("guidance keeps reads and verification targeted", () => {
  const text = buildLocalToolGuidance(["read", "write", "edit", "bash", "task_checklist"]);
  assert.match(text, /read only the ranges/i);
  assert.match(text, /after an edit re-read the exact affected range/i);
  assert.match(text, /smaller unique fragment/i);
  assert.match(text, /full test and lint suites after a group of edits/i);
  const compact = buildLocalToolGuidance(["read", "write", "edit", "bash"], { compact: true });
  assert.match(compact, /read only changed ranges/i);
  assert.match(compact, /full test\/lint suites after a group of edits/i);
});

await test("guidance bounds hang reproduction and avoids unrelated baseline failures", () => {
  const text = buildLocalToolGuidance(["read", "write", "edit", "bash", "task_checklist"]);
  assert.match(text, /reproducing a possible hang/i);
  assert.match(text, /AbortSignal\.timeout|short explicit shell timeout/i);
  assert.match(text, /specific failing test.*first|named failing test/i);
  assert.match(text, /unrelated pre-existing/i);
});

await test("MCP via codemode guidance explains CallToolResult shape and schema/ID discipline", () => {
  const tools = ["read", "bash", "codemode", "mcp__sprite__preflight", "mcp__sprite__look"];
  const normal = buildLocalToolGuidance(tools);
  assert.match(normal, /content, structuredContent and isError/);
  assert.match(normal, /Check isError after every call/);
  assert.match(normal, /instead of assuming a structuredContent\.text field/);
  assert.match(normal, /image\(result\.content\[0\]\)/);
  assert.match(normal, /describeTool or describeNamespace/);
  assert.match(normal, /track IDs returned by create operations/);
  assert.match(normal, /blocked, empty or partial script result means the batch did not apply/);
  assert.match(normal, /Never pass an argument whose description says it is ignored/);
  assert.match(normal, /verify one result \(dimensions, alpha, palette\)/);
  const compact = buildLocalToolGuidance(tools, { compact: true });
  assert.match(compact, /content\/structuredContent\/isError/);
  assert.match(compact, /never assume structuredContent\.text/);
  assert.match(compact, /describeTool\/describeNamespace/);
  assert.match(compact, /IDs returned by create calls/);
  assert.match(compact, /blocked\/empty\/partial result means the batch did not apply/);
  assert.match(compact, /Never pass an argument whose description says it is ignored/);
  assert.match(compact, /verify one item of a large batch/);
  assert.doesNotMatch(normal, /ask the user to add or enable the server/);
  assert.match(
    buildLocalToolGuidance(["bash"]),
    /ask the user to add or enable the server in Settings -> MCP/,
  );
});

await test("codemode guidance keeps acceptance tools at top level", () => {
  const text = buildLocalToolGuidance([
    "read",
    "write",
    "edit",
    "bash",
    "task_checklist",
    "goal_status",
    "codemode",
  ]);
  assert.match(text, /Do not call task_checklist or goal_status inside a codemode script/);
  assert.match(text, /3\+ dependent steps/);
  assert.match(text, /inspect what was already applied/);
  assert.match(text, /injected bindings \(tools, store, load, ALL_TOOLS/);
  assert.match(
    text,
    /describeNamespace, searchTools, describeTool and ALL_TOOLS are globals, not members of tools/,
  );
  assert.match(text, /never redeclare those names with const\/let\/var/);
});

await test("guidance cache switches profiles when the declared model window changes", async () => {
  const { localToolGuidanceExtension } = await import("../dist/local-tool-guidance.js");
  let before:
    | ((event: { systemPromptOptions: { appendSystemPrompt: string } }, ctx: unknown) => unknown)
    | undefined;
  await localToolGuidanceExtension({
    on(name: string, handler: unknown) {
      if (name === "before_agent_start") before = handler as typeof before;
    },
    getAllTools: () => ["read", "write", "powershell"].map((name) => ({ name })),
    registerFlag() {},
    getFlag: () => false,
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(before);
  const ctx = { model: { baseUrl: "http://127.0.0.1:1235/v1", contextWindow: 8192 } };
  const small = { systemPromptOptions: { appendSystemPrompt: "" } };
  before(small, ctx);
  ctx.model.contextWindow = 200_000;
  const normal = { systemPromptOptions: { appendSystemPrompt: "" } };
  before(normal, ctx);
  assert.ok(
    normal.systemPromptOptions.appendSystemPrompt.length -
      small.systemPromptOptions.appendSystemPrompt.length >=
      1500,
  );
});

await test("registered window capability can be selected proactively without exposing desktop capture", () => {
  assert.match(
    buildLocalToolGuidance(["tool_search", "computer_use"]),
    /application window.*useful/i,
  );
  assert.doesNotMatch(buildLocalToolGuidance(["tool_search"]), /application window.*useful/i);
});

await test("Windows tool guidance prefers PowerShell and preserves inspection-only requests", () => {
  const text = buildLocalToolGuidance(["read", "bash", "powershell", "ls"]);
  if (process.platform === "win32") {
    assert.match(text, /Commands\/listing: powershell/);
    assert.doesNotMatch(text, /Commands\/listing: bash/);
  }
  assert.match(text, /inspection-only/);
  assert.match(text, /scratch files/);
  assert.match(text, /enumerate the tree once/);
  assert.match(text, /bin, obj, target, dist, build/);
  assert.match(text, /assumptions as assumptions/);
  assert.match(text, /before claiming a file does not exist/);
  if (process.platform === "win32") assert.match(text, /-Encoding UTF8/);
  assert.match(text, /report garbled file content as garbled/);
  assert.match(text, /switching shell tools does not fix the sandbox/);
  assert.match(text, /network or DNS failure inside the sandbox/);
  assert.match(text, /test runners that spawn child processes/);
  // R6: `node --test test/` failed with "Cannot find module" in 6 of 12 runs.
  assert.match(text, /--test-isolation=none/);
  assert.match(text, /not a bare directory/);
  assert.match(text, /report the refusal and stop instead of asking again/);
});

await test(
  "Windows guidance prevents pipelines masking native exit codes",
  { skip: process.platform !== "win32" },
  () => {
    for (const shell of ["bash", "powershell"]) {
      const text = buildLocalToolGuidance(["read", shell]);
      assert.match(text, /Select-Object/);
      assert.match(text, /NativeCommandError/);
      assert.match(text, /structured exit code/);
      assert.match(text, /non-zero exit code overrides/i);
    }
  },
);

await test("desktop and computer_use guidance requires visual verification before completion", () => {
  const text = buildLocalToolGuidance(["computer_use", "read", "write", "bash"]);
  assert.match(text, /Release a selected window before starting another/i);
  assert.match(text, /observe after each UI change/i);
  assert.match(text, /fresh frame/i);
  assert.match(text, /PID.*not visual proof/i);
  assert.match(text, /exact.*launcher|exact.*entrypoint/i);
  assert.match(text, /access stopped.*new user turn/i);
});

await test(
  "Windows guidance prevents BOM-prefixed JSON from PowerShell 5.1",
  { skip: process.platform !== "win32" },
  () => {
    for (const shell of ["powershell", "bash"]) {
      const text = buildLocalToolGuidance(["read", "write", shell]);
      assert.match(text, /PowerShell 5\.1.*-Encoding UTF8.*BOM/);
      assert.match(text, /JSON.*UTF-8 without BOM/);
      assert.match(text, /UTF8Encoding\]::new\(\$false\)/);
      assert.match(text, /read\/write tools/);
    }
  },
);

await test(
  "Windows guidance avoids virtual-drive deletion failures without host escalation",
  { skip: process.platform !== "win32" },
  () => {
    const text = buildLocalToolGuidance(["powershell"]);
    assert.match(text, /PiWorkspace:/);
    assert.match(text, /Remove-Item -LiteralPath/);
    assert.match(text, /full filesystem path/);
    assert.match(text, /ProviderPath/);
    assert.match(text, /does not require host_access/);
  },
);

await test("tool routing uses registered capabilities and preserves structured prompt options", async () => {
  const { localToolGuidanceExtension } = await import("../dist/local-tool-guidance.js");
  let before: ((event: unknown, ctx: unknown) => unknown) | undefined;
  await localToolGuidanceExtension({
    on(name: string, fn: unknown) {
      if (name === "before_agent_start") before = fn as typeof before;
    },
    getAllTools: () => [{ name: "read" }, { name: "project_pointers" }],
    registerFlag() {},
    getFlag: () => undefined,
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(before);
  const event = {
    systemPromptOptions: {
      appendSystemPrompt: "Existing project policy",
      forceSystemPrompt: undefined,
    },
  };
  before(event, { model: { baseUrl: "http://127.0.0.1:1234/v1" } });
  assert.match(event.systemPromptOptions.appendSystemPrompt, /Existing project policy/);
  assert.match(event.systemPromptOptions.appendSystemPrompt, /project_pointers/);
  assert.doesNotMatch(
    event.systemPromptOptions.appendSystemPrompt,
    /project_notes|project_verify|transcript_output|tool_search/,
  );
  assert.equal(event.systemPromptOptions.forceSystemPrompt, undefined);
  const remote = { systemPromptOptions: { appendSystemPrompt: "Remote policy" } };
  before(remote, { model: { baseUrl: "https://provider.example/v1" } });
  // Guidance is model-agnostic; only explicit no-egress policy may suppress project data.
  assert.match(remote.systemPromptOptions.appendSystemPrompt, /Remote policy/);
  assert.match(remote.systemPromptOptions.appendSystemPrompt, /project_pointers/);
});

await test("finding code names the search tools instead of shell pipelines or scans outside the workspace", () => {
  // Session 01a245df: 156 shell searches, none through grep, many over the user profile.
  const deferred = buildLocalToolGuidance(["read", "bash", "tool_search", "project_pointers"]);
  assert.match(deferred, /load grep with tool_search/);
  assert.match(deferred, /never scan the user profile/);
  const active = buildLocalToolGuidance(["read", "bash", "grep"]);
  assert.match(active, /Exact text: grep\./);
  assert.doesNotMatch(active, /load grep with tool_search/);
  const deferredGrep = buildLocalToolGuidance(["read", "bash", "grep", "tool_search"], {
    grepDeferred: true,
  });
  assert.match(deferredGrep, /load grep with tool_search/);
  assert.doesNotMatch(deferredGrep, /Exact text: grep\./);
  const plain = buildLocalToolGuidance(["read"]);
  assert.doesNotMatch(plain, /grep|user profile/);
});

await test("editing guidance bans shell surgery and asks to document user-visible features", () => {
  const text = buildLocalToolGuidance(["read", "edit", "write"]);
  assert.match(text, /not shell string replacement/);
  assert.match(text, /re-derive text you already hold/);
  assert.match(text, /update usage\/help text and README/);
});

await test("guidance asks before ambiguous or conflicting edits", () => {
  const editing = buildLocalToolGuidance(["read", "edit", "write"]);
  assert.match(editing, /Ambiguity and conflicts/);
  assert.match(editing, /ask one short question/);
  assert.match(editing, /never rewrite the spec or test/);
  assert.match(editing, /UI\/visual: read DESIGN\.md\/styles first/);
  assert.match(editing, /palette\/layout\/wording limits are hard constraints/);
  assert.match(editing, /conflict→ask_user, don't edit/);
  assert.match(
    editing,
    /Minor unspecified default→choose a sensible value, state the assumption and proceed/,
  );
  assert.match(editing, /ask_user only when it changes a contract or blocks progress/);
  assert.match(editing, /exact example values from existing tests\/callers/);
  assert.doesNotMatch(buildLocalToolGuidance(["read"]), /Ambiguity and conflicts/);
});

await test("editing guidance reuses existing call examples and avoids installing a self-test harness", () => {
  const editing = buildLocalToolGuidance(["read", "edit", "write", "bash"]);
  assert.match(editing, /exact example values from existing tests\/callers/);
  assert.match(editing, /Never install DOM\/browser\/test packages just to self-test/);
  assert.match(editing, /minimal dependency-free stub/);
  assert.match(editing, /don't build long debug harnesses/);
});

await test("guidance teaches static proof, criterion integrity and correct TypeScript invocation", () => {
  const checklist = buildLocalToolGuidance(["read", "edit", "task_checklist"]);
  assert.match(checklist, /name the defect as wrong or outdated/);
  assert.match(checklist, /Project-wide checks whose output omits criterion file names/);
  assert.match(checklist, /add reason naming the covered files\/behavior/);
  assert.match(checklist, /Never reword accepted criteria to fit weaker evidence/);
  assert.match(checklist, /name the defect as wrong or outdated/);
  const shell = buildLocalToolGuidance(["read", "edit", "bash"]);
  assert.match(shell, /npx --yes -p typescript tsc --noEmit -p tsconfig\.json/);
  assert.match(shell, /bare npx tsc may be wrong package/);
  const runtime = buildLocalToolGuidance(["read", "edit", "task_checklist"]);
  assert.match(runtime, /keep diagnostic counters accurate when releasing resources/);
});

await test("guidance is byte-stable per tool set for prompt-prefix caching", async () => {
  const { buildLocalToolGuidance: build } = await import("../dist/local-tool-guidance.js");
  // Deterministic for the same input, order-insensitive like the extension key.
  const tools = ["read", "bash", "project_verify", "task_checklist"];
  assert.equal(build(tools), build(tools));
  assert.equal(build(tools), build([...tools].reverse()));
  // The appended block only rebuilds when the active tool set changes.
  const { localToolGuidanceExtension } = await import("../dist/local-tool-guidance.js");
  let toolNames = ["read", "project_pointers"];
  let before: ((event: unknown, ctx: unknown) => unknown) | undefined;
  await localToolGuidanceExtension({
    on(name: string, fn: unknown) {
      if (name === "before_agent_start") before = fn as typeof before;
    },
    getAllTools: () => toolNames.map((name) => ({ name })),
    registerFlag() {},
    getFlag: () => undefined,
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(before);
  const ctx = { model: { baseUrl: "http://127.0.0.1:1234/v1" } };
  const appended = () => {
    const event = { systemPromptOptions: { appendSystemPrompt: "" } };
    before!(event, ctx);
    return event.systemPromptOptions.appendSystemPrompt as string;
  };
  const first = appended();
  const second = appended();
  assert.equal(second, first, "unchanged tool set reuses the exact bytes");
  toolNames = [...toolNames, "project_verify"];
  const third = appended();
  assert.notEqual(third, first);
  assert.match(third, /project_verify/);
  assert.match(first, /\nTool choice:\n/);
});

await test("recovery guidance bounds self-repair and defines the final grace message", () => {
  const withChecklist = buildLocalToolGuidance(["read", "edit", "task_checklist"]);
  assert.match(withChecklist, /Self-repair is bounded/);
  assert.match(withChecklist, /resend it once with corrected arguments/);
  assert.match(withChecklist, /after a second rejection/);
  assert.match(withChecklist, /the next message is final/);
  assert.match(withChecklist, /name the unfinished task_checklist criteria/);
  const withoutChecklist = buildLocalToolGuidance(["read", "edit"]);
  assert.match(withoutChecklist, /the next message is final/);
  assert.doesNotMatch(withoutChecklist, /task_checklist criteria/);
});

await test("guidance enforces stop rules, real state checks, tool contracts and checkpoints", () => {
  const full = buildLocalToolGuidance([
    "read",
    "edit",
    "write",
    "bash",
    "powershell",
    "codemode",
    "task_checklist",
    "goal_status",
    "project_verify",
  ]);
  assert.match(full, /Repeated failures: after 2–3 identical tool or command errors/);
  assert.match(full, /stop repeating; change strategy, check the contract\/environment/);
  assert.match(full, /re-read actual goal\/readiness state after the last change/);
  assert.match(full, /never claim verified from your own summary/);
  assert.match(full, /mark criteria verified while full verification is red/);
  assert.match(full, /never weaken criteria or mask flakes/);
  assert.match(full, /codemode nested calls are details\.calls with JSON args/);
  assert.match(full, /PowerShell 5\.1 lacks \.NET ArgumentList/);
  assert.match(full, /nested pnpm under cross-env fails/);
  assert.match(full, /rebuild before visual tests/);
  assert.match(full, /commit each logical stage separately per repo rules/);
  assert.match(full, /stage only that stage/);
  assert.match(full, /loopback and non-loopback providers/);
  assert.match(full, /include the agent's own tool\/time cost in optimization reports/);
});

await test("agent-logic guidance applies to loopback and non-loopback model endpoints", async () => {
  const { localToolGuidanceExtension } = await import("../dist/local-tool-guidance.js");
  const tools = ["read", "edit", "bash", "codemode", "task_checklist", "project_verify"];
  for (const baseUrl of ["http://127.0.0.1:1234/v1", "https://api.example.com/v1"]) {
    let before: ((event: unknown, ctx: unknown) => unknown) | undefined;
    await localToolGuidanceExtension({
      on(name: string, fn: unknown) {
        if (name === "before_agent_start") before = fn as typeof before;
      },
      getAllTools: () => tools.map((name) => ({ name })),
      registerFlag() {},
      getFlag: () => undefined,
    } as unknown as Parameters<ExtensionFactory>[0]);
    assert.ok(before);
    const event = { systemPromptOptions: { appendSystemPrompt: "" } };
    before(event, { model: { baseUrl } });
    const appended = event.systemPromptOptions.appendSystemPrompt;
    assert.match(appended, /Repeated failures: after 2–3 identical tool or command errors/);
    assert.match(appended, /State: re-read actual goal\/readiness state after the last change/);
    assert.match(appended, /Tool contracts: check real argument\/result shape and OS limits first/);
    assert.match(appended, /Checkpoints: commit each logical stage separately per repo rules/);
    assert.match(
      appended,
      /Coverage: test new agent behavior on loopback and non-loopback providers/,
    );
  }
});

await test("path containment guidance appears only when edit or write is available", () => {
  const editing = buildLocalToolGuidance(["read", "edit"]);
  assert.match(editing, /Path containment/);
  assert.match(editing, /realpath/);
  assert.match(editing, /targets that exist/);
  assert.match(editing, /missing paths/);
  assert.match(editing, /never leave an async handler rejected/);
  assert.match(editing, /path\.resolve.*do not follow links/);
  assert.match(editing, /relative-only check is not containment/);
  assert.match(editing, /requested target before reading/);
  assert.match(editing, /symlink\/junction escapes/);
  assert.match(editing, /symlink\/junction inside the root that points outside/);
  assert.match(editing, /sibling-prefix path and a missing path/);
  assert.match(editing, /verified no-op report/);
  assert.match(editing, /execute the exact example and write the returned value/);
  assert.match(editing, /never copy the expected\/test value or a percent claim/);
  assert.match(editing, /state the actual output and name the defect/);
  assert.match(editing, /named test is absent/);
  assert.match(editing, /never rewrite it to match a misread prompt/);
  const reading = buildLocalToolGuidance(["read"]);
  assert.doesNotMatch(reading, /Path containment/);
});

await test("task_checklist guidance teaches the live-run contract (cap, evidence shape)", () => {
  const withChecklist = buildLocalToolGuidance(["read", "edit", "task_checklist"]);
  assert.match(withChecklist, /at most 8 criteria/);
  assert.match(withChecklist, /concrete observable check, not prose/);
  assert.match(
    withChecklist,
    /evidence set to the tool-call ID of a successful standalone check command/,
  );
  assert.match(withChecklist, /evidence "latest"/);
  assert.match(withChecklist, /for a custom verification command add reason/);
  assert.match(withChecklist, /not runtime proof/);
  assert.match(withChecklist, /verified no-op report/);
  assert.match(withChecklist, /node --check/);
  assert.match(withChecklist, /executable DOM\/browser test|DOM test/);
});

await test("local guidance routes MCP integration and blocks risky project shortcuts", () => {
  const noMcp = buildLocalToolGuidance(["read", "bash", "edit"]);
  assert.match(noMcp, /mcp__<server>__<tool>/);
  assert.match(noMcp, /do not build an ad-hoc HTTP\/JSON-RPC bridge/);
  assert.match(noMcp, /Do not rewrite file timestamps/);
  assert.match(noMcp, /do not vendor compiled DLLs/);
  const withMcp = buildLocalToolGuidance(["read", "bash", "edit", "mcp__unity__manage_gameobject"]);
  assert.doesNotMatch(withMcp, /do not build an ad-hoc/);
});

await test("opt-in modes and new tools only appear when present or enabled", () => {
  const plain = buildLocalToolGuidance(["read", "edit"]);
  assert.doesNotMatch(plain, /Clarify mode is on/);
  assert.doesNotMatch(plain, /TDD mode is on/);
  assert.doesNotMatch(plain, /project_docs/);
  assert.doesNotMatch(plain, /delegate_research/);
  const flagged = buildLocalToolGuidance(["read", "edit"], { clarify: true, tdd: true });
  assert.match(flagged, /Clarify mode is on/);
  assert.match(flagged, /at most three/);
  assert.match(flagged, /TDD mode is on/);
  assert.match(flagged, /red and green evidence separately/);
  const withDocs = buildLocalToolGuidance(["read", "project_docs"]);
  assert.match(withDocs, /project_docs reads the installed package's README/);
  const withResearch = buildLocalToolGuidance(["read", "delegate_research"]);
  assert.match(withResearch, /read-only subagent/);
});

await test("guidance directs codemode to return only the needed answer from large outputs", () => {
  for (const compact of [false, true]) {
    const text = buildLocalToolGuidance(["read", "bash", "codemode"], { compact });
    assert.match(text, /filter large output in codemode/i);
    assert.match(text, /print only the needed answer or excerpt/i);
  }
});

await test("registered guidance flags stay in sync with the snapshot record", async () => {
  const { localToolGuidanceExtension } = await import("../dist/local-tool-guidance.js");
  const { localSessionFlags } = await import("../dist/session-flags.js");
  const registered: Array<{ name: string; type: string; default?: unknown; description?: string }> =
    [];
  const fakePi = {
    registerFlag(name: string, flag: { type: string; default?: boolean; description?: string }) {
      registered.push({
        name,
        type: flag.type,
        default: flag.default,
        description: flag.description,
      });
    },
    getFlag: () => undefined,
    getAllTools: () => [],
    on() {},
  };
  await localToolGuidanceExtension(fakePi as never);
  const guidanceFlags = localSessionFlags.filter((flag) => flag.name !== "research-delegate");
  assert.deepEqual(
    registered,
    guidanceFlags.map((flag) => ({ ...flag })),
  );
});
