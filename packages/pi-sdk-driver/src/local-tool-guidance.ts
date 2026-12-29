import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { buildCompactToolGuidance } from "./compact-tool-guidance.js";
import { isSmallContextWindow } from "./context-policy.js";
import { isLoopbackModel } from "./local-only.js";

/** Dense workflow hints. Parameter examples stay in tool descriptions loaded on demand. */
export function buildLocalToolGuidance(
  tools: readonly string[],
  options: {
    clarify?: boolean;
    tdd?: boolean;
    compact?: boolean;
    /** Grep exists but is deferred, so it cannot be called until tool_search loads it. */
    grepDeferred?: boolean;
  } = {},
): string {
  if (options.compact) return buildCompactToolGuidance(tools, options);
  const has = (name: string) => tools.includes(name);
  const lines: string[] = [];
  if (has("computer_use")) {
    lines.push(
      "computer_use: one approved application window when useful (tool_search); no desktop/full-monitor; window list≠verification—inspect fresh frame; never bypass denied permissions via GUI.",
      "UI verification: run exact launcher/entrypoint, inspect fresh frame or verify/finish; exit 0/PID/Responding=true is not visual proof; packaged needs runtime assets; Release a selected window before starting another; observe after each UI change; access stopped→wait for new user turn.",
    );
  }
  if (tools.length)
    lines.push(
      "Tools: 1–2 short progress sentences (user language) before first batch; update only on finding/next step; commentary with calls; claim success only after verification; simple answers direct.",
      "Reports: verify against installed implementation; cite source/scope; observation≠inference; bytes are not lines; tests exist does not mean tests passed; counts only measured/read markers; metadata supplied not measured; estimates are not an upper bound; state unknowns. Each update needs a new finding and next concrete action; when the user already answered questions, do not ask again; stay in scope.",
    );
  if (tools.length > 1) lines.push("Parallel tool calls: batch independent calls in one message.");
  if (tools.length)
    lines.push(
      "Session stability: keep the model, active tool set and system prompt fixed; load deferred tools once upfront.",
      "Repeated failures: after 2–3 identical tool or command errors, stop repeating; change strategy, check the contract/environment, or report blocker.",
      "State: re-read actual goal/readiness state after the last change; never claim verified from your own summary; never mark criteria verified while full verification is red; never weaken criteria or mask flakes.",
    );
  if (has("codemode") || has("bash") || has("powershell"))
    lines.push(
      "Tool contracts: check real argument/result shape and OS limits first; codemode nested calls are details.calls with JSON args; PowerShell 5.1 lacks .NET ArgumentList; nested pnpm under cross-env fails→declared script/node CLI; rebuild before visual tests. TS: local tsc or `npx --yes -p typescript tsc --noEmit -p tsconfig.json`; bare npx tsc may be wrong package.",
    );
  if (has("edit") || has("write"))
    lines.push(
      "Checkpoints: commit each logical stage separately per repo rules; stage only that stage's files; minimal documented config patches.",
    );
  if (tools.length)
    lines.push(
      "Coverage: test new agent behavior on loopback and non-loopback providers; include the agent's own tool/time cost in optimization reports.",
    );
  if (has("codemode")) {
    const evidenceTools = ["task_checklist", "goal_status"].filter((name) => has(name));
    lines.push(
      `Codemode: 3+ dependent steps/loops/Promise.allSettled; 1–2 independent calls→native parallel. ${
        evidenceTools.length
          ? `Do not call ${evidenceTools.join(" or ")} inside a codemode script—call top-level for evidence. `
          : ""
      }Use injected bindings (tools, store, load, ALL_TOOLS, searchTools, describeTool, describeNamespace, image); describeNamespace, searchTools, describeTool and ALL_TOOLS are globals, not members of tools; never redeclare those names with const/let/var. Failure→inspect what was already applied before retry.`,
    );
    lines.push(
      "Large output: filter large output in codemode (JSON, logs, grep over many files); print only the needed answer or excerpt, not raw data.",
    );
  }
  if (has("read"))
    lines.push(
      "Known file: read(path,offset,limit), not shell reads; whole files via few ranges, not 50-line pages; path error→list parent once, use returned path.",
      "Answer only asked questions; check exact keys before claiming absent; missing import alone≠compile failure—unknown until verified.",
      "Before large unknown file: project_pointers/search; don't reread returned ranges.",
    );
  const hasMcpTools = tools.some((name) => name.startsWith("mcp__"));
  if (has("bash") && !hasMcpTools)
    lines.push(
      "MCP tools are mcp__<server>__<tool>; if absent ask the user to add or enable the server in Settings -> MCP; do not build an ad-hoc HTTP/JSON-RPC bridge or undocumented endpoints.",
    );
  if (hasMcpTools && has("codemode"))
    lines.push(
      "MCP via codemode: content, structuredContent and isError. Check isError after every call; read content instead of assuming a structuredContent.text field; images via image(result.content[0]); inspect schemas with describeTool or describeNamespace; track IDs returned by create operations; blocked, empty or partial script result means the batch did not apply—inspect state; Never pass an argument whose description says it is ignored; verify one result (dimensions, alpha, palette) before rest.",
    );
  if (has("bash") && (has("edit") || has("write")))
    lines.push(
      "Project files: prefer edit/write; Do not rewrite file timestamps (editor refresh); do not vendor compiled DLLs/switch render pipeline without ask_user; install matching package.",
    );
  if (has("project_pointers") && has("read"))
    lines.push("Unknown location: project_pointers→read range; known location: read directly.");
  if (has("read") && (has("edit") || has("write")))
    lines.push(
      has("task_checklist")
        ? "Before code changes state public contract; save observable checks with task_checklist; verify from requirements/callers, not implementation; keep contract."
        : "Before code changes state public contract; plan one observable verification; verify from requirements/callers, not implementation; keep contract.",
      "Before edit read affected ranges; keep user changes/unrelated code; edit/write only, not shell string replacement/heredocs; don't re-derive text you already hold.",
      "Large files: read only the ranges you will change; after an edit re-read the exact affected range; oldText miss→smaller unique fragment.",
    );
  if (has("edit") || has("write"))
    lines.push(
      "Documentation: use exact example values from existing tests/callers; execute the exact example and write the returned value; never copy the expected/test value or a percent claim; code/tests conflict→state the actual output and name the defect as wrong or outdated.",
      "Reported bug: reproduce first; if the named test is absent with code path→add minimal regression test, fix cause; proven already-correct→verified no-op report without edit; prompt conflicts test/contract→preserve it, report conflict; never rewrite it to match a misread prompt. User explicitly fixed a test or contract: follow it, fix the code, and report conflicting docs; ask only when the instruction itself is ambiguous.",
      "Path containment: prefixes/path.resolve/relative do not follow links; relative-only check is not containment; reject `..`, absolute/sibling-prefix first; realpath/realpathSync root and targets that exist (requested target before reading) stop symlink/junction escapes; test a symlink/junction inside the root that points outside, a sibling-prefix path and a missing path; missing paths return clean 404; never leave an async handler rejected; keep nested paths.",
      "Ambiguity and conflicts: read AGENTS.md/DESIGN.md/README/tests before changing behavior; UI/visual: read DESIGN.md/styles first; palette/layout/wording limits are hard constraints—conflict→ask_user, don't edit; vague request→ask one short question 2–3 options; spec/test conflict→ask authoritative unless user explicitly fixed test/contract, then follow it, fix code, report conflicting docs; never rewrite the spec or test. Minor unspecified default→choose a sensible value, state the assumption and proceed; ask_user only when it changes a contract or blocks progress.",
      "Observable verification: check DOM/window.__boardDiagnostics/rendered elements/exit codes, not stub/internal log; keep diagnostic counters accurate when releasing resources.",
      "User-visible feature (flag/command/setting): update usage/help text and README in same change.",
    );
  const search = [
    options.grepDeferred && has("tool_search")
      ? "Exact text: load grep with tool_search then use directly."
      : has("grep")
        ? "Exact text: grep."
        : has("tool_search") &&
          "Finding code: load grep with tool_search or project_pointers; never scan the user profile, temp or session stores for project code.",
    process.platform === "win32" && (has("powershell") || has("bash"))
      ? "Commands/listing: powershell (Get-ChildItem); bash is PowerShell syntax, not WSL; use `;`, not `&&`/`||`. Prefer read/write tools for UTF-8; PowerShell 5.1 -Encoding UTF8 adds BOM→JSON UTF-8 without BOM; save via [IO.File]::WriteAllText(path, text, [Text.UTF8Encoding]::new($false)); read -Encoding UTF8; report garbled file content as garbled."
      : has("bash") && "Commands/listing: bash.",
  ].filter(Boolean);
  if (search.length) lines.push(search.join(" "));
  if (has("bash") || has("powershell")) {
    if (process.platform === "win32")
      lines.push(
        "PowerShell exits: never pipe checks via Select-Object/Format-Table; printed EXIT≠native exit; NativeCommandError with structured exit code 0=stderr progress; non-zero exit code overrides printed success; inspect structured exit status.",
        "Windows sandbox PiWorkspace: virtual drive; Remove-Item -LiteralPath needs full filesystem path (Join-Path $PWD.ProviderPath 'x'); relative delete may fail; does not require host_access; delete only intended files.",
      );
    lines.push(
      "Permissions: ask confirms, auto=sandbox, full=host; sandbox blocks network; host_access:true escalates; never bypass denied approval—report the refusal and stop instead of asking again. Infra failure→another tool. Sandbox unavailable→rerun host_access:true; switching shell tools does not fix the sandbox. A network or DNS failure inside the sandbox is the sandbox; escalate host_access. Sandbox IPC limits test runners that spawn child processes. Node tests: `node --test --test-isolation=none` files/no args (not a bare directory); other runners need host_access:true.",
      "Credentials: existing manager/provider login only; never request/embed/print raw tokens.",
      "Time-box shell commands: tests at most 120s, other checks at most 300s; explicit timeout disables the 90 s no-output idle guard; reading files belongs to read.",
      "When reproducing a possible hang bound first (AbortSignal.timeout(2000) or short explicit shell timeout).",
      "Named failing test: run it first; unrelated pre-existing failures are baseline noise—report, don't rerun suite.",
    );
  }
  if ((has("bash") || has("powershell")) && has("read") && (has("edit") || has("write")))
    lines.push(
      "Verification cost: targeted check between edits; full test and lint suites after a group of edits. Never install DOM/browser/test packages just to self-test; use existing tooling, minimal dependency-free stub, or mark runtime unprovable; don't build long debug harnesses.",
    );
  if (has("read"))
    lines.push(
      "inspection-only: no scratch files or project edits; list paths, read existing files; don't guess missing README/package.",
      "Unknown projects: enumerate the tree once excluding bin, obj, target, dist, build; then README/manifests/mains; supplied file paths: read directly, skip enumeration; explicit restrictions on tools and shell commands never expand scope.",
      "Project-study reports: verify against code/docs; cite files; separate delivery/legacy/data/build; state assumptions as assumptions; verify absences via targeted listing before claiming a file does not exist; read README/docs first.",
    );
  if (has("tool_search"))
    lines.push(
      "Load inactive tools with tool_search; never invent tools; search-marked skills load via tool_search.",
    );
  if (has("transcript_output"))
    lines.push("Recover omitted output via transcript_output(id, offset), not another run.");
  if (has("task_checklist"))
    lines.push(
      'Multi-step: task_checklist: short stages; at most 8 criteria; one concrete observable check, not prose. Create with id+check; update existing by id omitting check; omit criteria to read without writing state. Verified needs evidence set to the tool-call ID of a successful standalone check command after final edits or evidence "latest" (node --check valid; compounds not); cite only printed Check ID. Rejected: eligible error ID; errors name exact eligible IDs or the per-criterion latest gap; never guess or rerun cached checks; for a custom verification command add reason; revised:true+reason+evidence. Project-wide checks whose output omits criterion file names (tsc/pnpm test): add reason naming the covered files/behavior. Never reword accepted criteria to fit weaker evidence; never prefix node --check or chain checks; unprovable: not_applicable/remove+reason, never verified. Build/typecheck is not runtime proof: run real flow (play mode/browser/DOM test e.g. node --test). Recovery exhausted→no-op/ask_user.',
    );
  if (has("project_verify"))
    lines.push(
      'Final verification: project_verify or shell check; named deliverables: project_verify {"check":"files"} (contains/format/schema/minBytes/maxBytes/absent/only); verified needs successful evidence; blocked/not_applicable need reasons; report unchecked work.',
    );
  if (has("project_notes"))
    lines.push(
      "project_notes: search missing setup facts; save checked facts/decisions with evidence; no secrets; recheck old facts after changes.",
    );
  lines.push(
    "Self-repair is bounded: after malformed/schema rejection resend it once with corrected arguments; after a second rejection change approach/report blocker. If harness stops, the next message is final: state done/remaining" +
      (has("task_checklist") ? " (name the unfinished task_checklist criteria)" : "") +
      " and how to continue.",
  );
  if (has("project_docs"))
    lines.push("project_docs reads the installed package's README/.d.ts at pinned version.");
  if (has("delegate_research"))
    lines.push("delegate_research: read-only subagent (read/grep/ls); one question/call.");
  if (options.clarify)
    lines.push(
      "Clarify mode is on: non-trivial tasks ask approach-changing questions in ONE short message (at most three), state assumptions, then start.",
    );
  if (options.tdd)
    lines.push(
      "TDD mode is on: behavior changes write failing test first, show exact failure, implement, show same test passing; report red and green evidence separately.",
    );
  return lines.join("\n");
}

export const localToolGuidanceExtension: ExtensionFactory = (pi) => {
  pi.registerFlag("clarify-first", {
    type: "boolean",
    default: false,
    description:
      "Ask up to three approach-changing questions before non-trivial tasks (local sessions)",
  });
  pi.registerFlag("tdd-first", {
    type: "boolean",
    default: false,
    description: "Write the failing test first for behavior changes (local sessions)",
  });
  pi.registerFlag("adaptive-thinking", {
    type: "boolean",
    default: false,
    description:
      "Automatically lower routine thinking and escalate after failures (general; off by default)",
  });
  // Byte-stable prompt caching: rebuild only when the active tool set, window profile
  // or opt-in behavior flags change; identical bytes preserve backend prefix caches.
  let lastKey: string | undefined;
  let lastGuidance = "";
  pi.on("before_agent_start", (event, ctx) => {
    if (!ctx.model) return;
    const allTools = pi.getAllTools();
    const active = pi.getActiveTools?.();
    const activeSet = active ? new Set(active) : undefined;
    const tools = allTools
      .filter((tool) => !activeSet || activeSet.has(tool.name))
      .map((tool) => tool.name);
    const grepDeferred = allTools.find((tool) => tool.name === "grep")?.exposure === "deferred";
    const compact = isSmallContextWindow(ctx.model.contextWindow);
    const key = `${[...tools].sort().join("\n")}\u0000${pi.getFlag("clarify-first") === true ? 1 : 0}${pi.getFlag("tdd-first") === true ? 1 : 0}${compact ? 1 : 0}${grepDeferred ? 1 : 0}`;
    if (key !== lastKey) {
      lastKey = key;
      lastGuidance = buildLocalToolGuidance(tools, {
        clarify: pi.getFlag("clarify-first") === true,
        tdd: pi.getFlag("tdd-first") === true,
        compact,
        grepDeferred,
      });
    }
    if (lastGuidance)
      event.systemPromptOptions.appendSystemPrompt += `\nTool choice:\n${lastGuidance}`;
  });
};
