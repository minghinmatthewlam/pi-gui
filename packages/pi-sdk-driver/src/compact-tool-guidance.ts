/** Dense guidance for bounded-window profiles; keeps every workflow rule in fewer bytes. */
export function buildCompactToolGuidance(
  tools: readonly string[],
  options: { clarify?: boolean; tdd?: boolean; grepDeferred?: boolean } = {},
): string {
  const has = (name: string) => tools.includes(name);
  const lines: string[] = [];
  if (has("computer_use"))
    lines.push(
      "computer_use: one approved application window when useful (tool_search); no desktop/full-monitor; window list≠verification—fresh frame; never bypass denied permissions.",
      "UI check: exact launcher/entrypoint; fresh frame or verify/finish visible condition; exit 0/PID/not visual proof; packaged needs assets; release before another; observe after changes; access stopped→new user turn.",
    );
  if (tools.length)
    lines.push(
      "Tools: 1–2 progress sentences before first batch; commentary with calls; claim success after verification.",
      "Reports: installed implementation/source/scope; observation≠inference; bytes are not lines; tests exist not passed; counts only measured/read markers; metadata reported not measured; estimates not upper bounds; state unknowns.",
      "Session: keep model, active tools and system prompt fixed; load deferred tools upfront.",
      "Failures: after 2–3 identical tool/command errors stop; change strategy, check contract/environment, or report blocker.",
      "State: re-read goal/readiness; never claim verified from summary or while full verification red; never weaken/mask flakes.",
      "Coverage: loopback and non-loopback providers; include tool/time cost.",
    );
  if (tools.length > 1) lines.push("Parallel tool calls: batch independent calls in one message.");
  if (has("codemode") || has("bash") || has("powershell"))
    lines.push(
      "Contracts: verify arg/result/OS limits; codemode nested details.calls JSON args; PowerShell 5.1 lacks .NET ArgumentList; nested pnpm cross-env→declared script/node CLI; rebuild before visual tests; TS: local tsc or `npx --yes -p typescript tsc --noEmit -p tsconfig.json`; bare npx tsc may be wrong package.",
    );
  if (has("edit") || has("write"))
    lines.push(
      "Checkpoints: commit each logical stage separately; stage only that stage's files; minimal documented config patches.",
    );
  if (has("codemode")) {
    const evidenceTools = ["task_checklist", "goal_status"].filter((name) => has(name));
    lines.push(
      `Codemode: 3+ dependent steps/loops/Promise.allSettled; 1–2 independent calls→native parallel; ${
        evidenceTools.length
          ? `no ${evidenceTools.join("/")} inside script—top-level evidence; `
          : ""
      }injected tools/store/load/ALL_TOOLS + globals searchTools/describeTool/describeNamespace/image; never redeclare names const/let/var; failure→inspect applied changes.`,
    );
    lines.push(
      "Large output: filter large output in codemode; print only the needed answer or excerpt, not raw data.",
    );
  }
  if (has("read"))
    lines.push(
      "Known paths: read(path,offset,limit), not shell reads; skip tree enumeration; preserve scope/restrictions; edit/write for changes.",
      "Asked questions only; check exact keys before claiming absent; missing import≠compile failure; unknown until check/contract proves it.",
      "Before large unknown files: project_pointers/search; don't re-read returned ranges.",
      "inspection-only: no scratch/project files; list paths, read existing files; don't guess missing README/package.",
      "Unknown locations: enumerate once excluding bin, obj, target, dist, build; then entry points; supplied paths skip enumeration; obey explicit restrictions.",
      "Reports: verify code/docs; cite files; separate delivery/legacy/data/build; assumptions as assumptions; absences by targeted listing.",
      "read only changed ranges; after edit re-read exact affected range; oldText miss→smaller unique fragment; full test/lint suites after a group of edits. Never install DOM/browser/test packages just to self-test; use existing tooling, minimal stub, or mark runtime unprovable; no long debug harnesses.",
    );
  const hasMcpTools = tools.some((name) => name.startsWith("mcp__"));
  if (has("bash") && !hasMcpTools)
    lines.push(
      "MCP tools: mcp__<server>__<tool>; if absent ask user to enable server in Settings -> MCP; no ad-hoc bridge/undocumented endpoints.",
    );
  if (hasMcpTools && has("codemode"))
    lines.push(
      "MCP via codemode: CallToolResult content/structuredContent/isError; check isError every call; never assume structuredContent.text; forward image(result.content[0]); inspect schemas once via describeTool/describeNamespace; track IDs returned by create calls; blocked/empty/partial result means the batch did not apply—inspect state; Never pass an argument whose description says it is ignored; verify one item of a large batch before rest.",
    );
  if (has("bash") && (has("edit") || has("write")))
    lines.push(
      "Project files: prefer edit/write; no timestamp rewrites (editor refresh); no vendored DLLs/render-pipeline switch without ask_user; install matching package.",
    );
  if (has("project_pointers") && has("read"))
    lines.push("Unknown code: project_pointers→read range; known: read directly.");
  if (has("read") && (has("edit") || has("write")))
    lines.push(
      has("task_checklist")
        ? "Before code changes state original contract + observable checks with task_checklist; verify from requirements/callers, not implementation; keep contract unchanged."
        : "Before code changes state original contract + one observable check; verify from requirements/callers, not implementation; keep contract unchanged.",
      "Before editing read affected ranges; keep user changes/unrelated code; edit/write not shell replacement/heredocs; don't shell-probe/re-derive held text.",
      "Docs: use exact example values from existing tests/callers; execute that call, write returned value; never copy expected/test values/percent claims; code/tests conflict: state actual output, name defect wrong/outdated.",
      "Reported bug: reproduce; absent named test with path: add minimal regression test, fix cause; already-correct→verified no-op report; prompt conflicts test/contract: preserve/report conflict; never rewrite for misread prompt. user-fixed test/contract wins: follow it, fix code, report conflicting docs; ask only if instruction ambiguous; never rewrite designated test.",
      "Path containment: reject `..`, absolute/sibling-prefix; prefixes/path.resolve/relative don't follow links; relative-only isn't containment; realpath root/existing targets (requested before read) stop symlink/junction escapes; test outside symlink inside root, sibling-prefix, missing; 404; no rejected async handler; keep nested paths.",
      "Ambiguity: read AGENTS.md/DESIGN.md/README/tests; UI/visual→DESIGN.md/styles; palette/layout/wording limits hard→conflict ask_user, don't edit; vague→one question 2–3 options; spec/test conflict→ask authoritative unless user fixed it; never rewrite spec/test; minor unspecified default→pick sensible value, state assumption, proceed; ask_user only for contract change/blocker.",
      "Observable verification: DOM/window.__boardDiagnostics/rendered elements/exit codes, not stub log; keep diagnostic counters accurate when releasing resources.",
      "Visible feature (flag/command/setting): update usage/help and README same change.",
    );
  const search = [
    options.grepDeferred && has("tool_search")
      ? "Exact text: load grep with tool_search then use directly."
      : has("grep")
        ? "Exact text: grep."
        : has("tool_search") &&
          "Finding code: tool_search grep or project_pointers; never scan user profile/temp/session stores.",
    process.platform === "win32" && (has("powershell") || has("bash"))
      ? "Commands: powershell (Get-ChildItem); bash=PowerShell syntax; read/write for UTF-8; PowerShell 5.1 -Encoding UTF8 adds BOM→JSON UTF-8 without BOM; save [IO.File]::WriteAllText(path,text,[Text.UTF8Encoding]::new($false)); read -Encoding UTF8; report garbled as garbled."
      : has("bash") && "Commands: bash.",
  ].filter(Boolean);
  if (search.length) lines.push(search.join(" "));
  if (has("bash") || has("powershell")) {
    if (process.platform === "win32")
      lines.push(
        "PowerShell exits: never pipe checks via Select-Object/Format-Table; don't trust EXIT=...; NativeCommandError with exit code 0=stderr progress; non-zero overrides success; inspect structured exit.",
        "Windows sandbox PiWorkspace: virtual drive; Remove-Item -LiteralPath needs full path (Join-Path $PWD.ProviderPath 'x'); relative delete may fail; does not require host_access; delete only intended files.",
      );
    lines.push(
      "Permissions: ask confirms, auto=sandbox, full=host; sandbox blocks network; host_access:true escalates; never bypass denial—report refusal and stop; Windows=PowerShell. Infra failure→other tool. Sandbox unavailable→rerun host_access:true; switching shell doesn't fix sandbox. Network/DNS failure=sandbox→host_access. Sandbox IPC limits child-process runners. Node tests: `node --test --test-isolation=none` files/no args, not bare dir; other runners need host_access:true.",
      "Credentials: existing manager/provider login only; never request/embed/print raw tokens.",
      "Time-box shell commands: tests at most 120s, other checks at most 300s; explicit timeout disables the 90 s no-output idle guard; reading files belongs to read.",
      "Hang/missing response reproduction: bound first (AbortSignal.timeout(2000) or short explicit shell timeout).",
      "Named failing test: run it first; unrelated pre-existing failures are baseline noise—report, don't rerun suite.",
    );
  }
  if (has("tool_search"))
    lines.push(
      "Load inactive tools with tool_search; never invent tools; search-marked skills load via tool_search.",
    );
  if (has("transcript_output"))
    lines.push("Recover omitted output via transcript_output(id, offset), not another run.");
  if (has("task_checklist"))
    lines.push(
      'Multi-step: task_checklist: short stages; resume:true same task; at most 8 criteria; concrete observable check, not prose. Create with id+check; update existing by id omitting check; omit criteria to read without state writes. Verified needs evidence set to the tool-call ID of a successful standalone check command after final edits or evidence "latest" (node --check valid; compounds not); cite only printed Check ID. Rejected errors name exact eligible IDs or per-criterion latest gap; never guess or rerun cached checks; for a custom verification command add reason; revised:true+reason+evidence. Project-wide checks whose output omits criterion file names (tsc/pnpm test): add reason naming the covered files/behavior. Never reword accepted criteria to fit weaker evidence; never prefix node --check or chain checks; unprovable: not_applicable/remove+reason, never verified; build/typecheck≠runtime proof—real flow (play mode/browser/DOM test e.g. node --test); recovery exhausted→no-op/ask_user.',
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
    "Self-repair: one resend after malformed/schema rejection with corrections; second→change approach/report blocker. Harness stops→next message final: state done/remaining" +
      (has("task_checklist") ? " (name unfinished task_checklist criteria)" : "") +
      " and how to continue.",
  );
  if (has("project_docs"))
    lines.push("project_docs reads installed package README/.d.ts at pinned version.");
  if (has("delegate_research"))
    lines.push("delegate_research: read-only subagent (read/grep/ls); one question/call.");
  if (options.clarify)
    lines.push(
      "Clarify mode: non-trivial tasks ask approach-changing questions in ONE short message (at most three), state assumptions, then start.",
    );
  if (options.tdd)
    lines.push(
      "TDD mode: behavior changes write failing test first, show exact failure, implement, show same test passing; report red/green evidence separately.",
    );
  return lines.join("\n");
}
