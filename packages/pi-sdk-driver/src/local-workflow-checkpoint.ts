import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isOmissionNotice } from "./context-assets.js";
import { DeadEndTracker, deadEndReason, searchIntents, searchLiterals } from "./local-dead-end.js";
import { isLoopbackModel } from "./local-only.js";
import { toolConfirmedSourceChange } from "./tool-result-freshness.js";
import { successfulSourceCalls } from "./transcript-assets.js";
import { RecoveryTracker } from "./recovery-state.js";
import { firstVerificationFailure, newFailureDiagnostic } from "./verification-check-cache.js";
import {
  isBuildOrVerificationScript,
  checkCommand,
  isCustomNodeCheck,
  isTemporaryVerificationPath,
  normalizedVerificationCommand,
  runsVerificationCommand,
  shellChangesOnlyTemporaryArtifacts,
  verificationTargetKey,
} from "./verification-command.js";

/** Criterion ids in a task_checklist call that ask for "latest" evidence. */
function checklistLatestIds(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const criteria = (input as { criteria?: unknown }).criteria;
  if (!Array.isArray(criteria)) return [];
  const ids = new Set<string>();
  for (const row of criteria) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const entry = row as { id?: unknown; status?: unknown; evidence?: unknown };
    if (
      entry.status === "verified" &&
      typeof entry.evidence === "string" &&
      /^(?:latest|last|last[-_ ]?(?:check|success|verification))$/i.test(entry.evidence.trim()) &&
      typeof entry.id === "string" &&
      entry.id
    )
      ids.add(entry.id);
  }
  return [...ids];
}

/** A UI/style edit must first read the project's DESIGN.md when one exists. */
function designDocRead(branch: unknown[]): boolean {
  const readIds = new Set<string>();
  for (const entry of branch) {
    if (!entry || typeof entry !== "object" || (entry as { type?: unknown }).type !== "message")
      continue;
    const message = (entry as { message?: unknown }).message;
    if (!message || typeof message !== "object") continue;
    const record = message as {
      role?: unknown;
      content?: unknown;
      toolCallId?: unknown;
      isError?: unknown;
    };
    if (record.role === "assistant" && Array.isArray(record.content)) {
      for (const part of record.content) {
        if (!part || typeof part !== "object") continue;
        const call = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
        if (call.type !== "toolCall" || call.name !== "read" || typeof call.id !== "string")
          continue;
        const path = (call.arguments as { path?: unknown } | undefined)?.path;
        if (typeof path === "string" && /(?:^|[\\/])DESIGN\.md$/i.test(path.trim()))
          readIds.add(call.id);
      }
    }
    if (
      record.role === "toolResult" &&
      record.isError !== true &&
      typeof record.toolCallId === "string" &&
      readIds.has(record.toolCallId)
    )
      return true;
  }
  return false;
}

const EDIT_CONTEXT_MAX_BYTES = 512 * 1024;
const EDIT_CONTEXT_MAX_CHARS = 800;

/** Index named by Pi's edit conflict, so a batch failure points at the right fragment. */
function failedEditIndex(message: string): number | undefined {
  const match = /(?:Could not find|Found \d+ occurrences of) edits\[(\d+)\]/i.exec(message);
  if (!match) return undefined;
  const index = Number(match[1]);
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

/** Bounded file excerpt around a replacement; used only on edit conflicts. */
function currentEditContext(
  cwd: string,
  input: Record<string, unknown>,
  path?: string,
  errorText?: string,
): string | undefined {
  const editPath = path ?? (typeof input.path === "string" ? input.path : "");
  if (!editPath) return undefined;
  const rows = Array.isArray(input.edits) ? input.edits : [input];
  const index = errorText ? failedEditIndex(errorText) : undefined;
  const failed =
    index !== undefined && index < rows.length
      ? (rows[index] as Record<string, unknown> | undefined)
      : undefined;
  const first =
    failed && typeof failed.oldText === "string"
      ? failed
      : rows.find(
          (row): row is Record<string, unknown> =>
            !!row &&
            typeof row === "object" &&
            typeof (row as Record<string, unknown>).oldText === "string",
        );
  const oldText = typeof first?.oldText === "string" ? first.oldText : "";
  if (!oldText.trim()) return undefined;
  const newText = typeof first?.newText === "string" ? first.newText : "";
  try {
    const file = resolve(cwd, editPath);
    const info = statSync(file);
    if (!info.isFile() || info.size > EDIT_CONTEXT_MAX_BYTES) return undefined;
    const content = readFileSync(file, "utf8");
    const findAnchor = (): { index: number; anchor: string } | undefined => {
      for (const candidate of [oldText, newText]) {
        if (!candidate.trim()) continue;
        const exact = content.indexOf(candidate);
        if (exact >= 0) return { index: exact, anchor: candidate };
        for (const line of candidate.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const lineIndex = content.indexOf(trimmed);
          if (lineIndex >= 0 && content.indexOf(trimmed, lineIndex + 1) < 0)
            return { index: lineIndex, anchor: trimmed };
        }
      }
      return undefined;
    };
    const match = findAnchor();
    if (!match) return undefined;
    const { index, anchor } = match;
    const lines = content.split(/\r?\n/);
    const startLine = content.slice(0, index).split(/\r?\n/).length - 1;
    const endLine = startLine + anchor.split(/\r?\n/).length - 1;
    const from = Math.max(0, startLine - 2);
    const to = Math.min(lines.length - 1, endLine + 2, from + 7);
    const shown = lines.slice(from, to + 1).map((line, offset) => {
      const number = from + offset + 1;
      const clipped = line.length > 160 ? `${line.slice(0, 159)}…` : line;
      return `${number}: ${clipped}`;
    });
    const snippet = `[Current edit context ${editPath}:${from + 1}-${to + 1}]\n${shown.join("\n")}`;
    return snippet.length > EDIT_CONTEXT_MAX_CHARS
      ? `${snippet.slice(0, EDIT_CONTEXT_MAX_CHARS - 1)}…`
      : snippet;
  } catch {
    return undefined;
  }
}

const STYLE_PATH =
  /\.(?:css|scss|sass|less|html?|svg|tsx|jsx)$|(?:^|[\\/])[^\\/]*(?:style|theme|button|modal|dialog|card|layout)[^\\/]*\.(?:[cm]?[jt]sx?)$/i;
const STYLE_TEXT =
  /\b(?:background(?:-color)?|color|palette|theme|accent|border|font|red|gray|grey|button|stylesheet)\b/i;

/** Safe single-file PowerShell reads/searches route to active tracked tools on every provider. */
function readLikeShellRedirect(command: string, active: readonly string[]): string | undefined {
  if (process.platform !== "win32") return undefined;
  if (active.includes("read")) {
    const match =
      /^\s*Get-Content\s+(?:(?:-LiteralPath|-Path)\s+)?(?:"([^"`$]+)"|'([^']+)'|([^\s'";$`|&()]+))(?:\s*\|\s*Select-Object\s+(?:-First|-Head)\s+(\d{1,4}))?\s*$/i.exec(
        command,
      );
    const path = match?.[1] ?? match?.[2] ?? match?.[3];
    const limit = match?.[4] ? Number(match[4]) : undefined;
    if (path && !/[?*\[\]]/.test(path) && !path.startsWith("-")) {
      return `Use the active read tool with path ${JSON.stringify(path)}${limit ? ` and limit ${limit}` : ""}. It preserves UTF-8, range controls and Pi's read-file tracking. Shell pipelines and actual processing remain available. If shell-specific semantics are required, retry the same explicit command once.`;
    }
  }
  if (!active.includes("grep")) return undefined;
  const search =
    /^\s*Select-String\s+-Path\s+(?:"([^"`$]+)"|'([^']+)'|([^\s'";$`|&()]+))\s+(?:-Pattern\s+)?(?:"([^"]+)"|'([^']+)'|([^\s'";$`|&()]+))\s*$/i.exec(
      command,
    );
  const searchPath = search?.[1] ?? search?.[2] ?? search?.[3];
  const pattern = search?.[4] ?? search?.[5] ?? search?.[6];
  if (searchPath && pattern && !/[?*\[\]]/.test(searchPath) && !searchPath.startsWith("-")) {
    return `Use the active grep tool with path ${JSON.stringify(searchPath)} and pattern ${JSON.stringify(pattern)}. It is bounded and tracked; shell pipelines remain available. If shell-specific semantics are required, retry the same explicit command once.`;
  }
  return undefined;
}

const EXPLORATION = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "project_pointers",
  "bash",
  "powershell",
]);

/** Read/search/shell calls allowed between two changed task checkpoints. */
const EXPLORATION_LIMIT = 48;

/** An identical call failing this many times is blocked instead of being sent again. */
const REPEATED_FAILURE_LIMIT = 2;

/**
 * Accepted checklist updates that refill the exploration budget in one run without a
 * source change. Session 01a25608 reworded `next` every few minutes and refilled the
 * 48-request budget indefinitely, so a checklist rewrite alone must stop refilling it.
 */
const CHECKLIST_REFILL_LIMIT = 3;

/** Same successful verification repeated this many times without a source change is blocked. */
const VERIFICATION_REPEAT_LIMIT = 2;

/**
 * An identical read/search/shell call returning the same successful result this many times
 * without a source change is a loop, not progress: session 01a2a792 listed an empty `art`
 * directory six times with the exact same command and output before the user aborted.
 */
const SAME_RESULT_REPEAT_LIMIT = 2;

/** Even changing successful checks stop being useful without a source change after this many. */
const VERIFICATION_NO_PROGRESS_LIMIT = 24;

/** Consecutive failed task_checklist calls are capped even when guessed evidence IDs change. */
const CHECKLIST_FAILURE_LIMIT = 3;

/**
 * Digest of the whole successful result text, not just a prefix: two outputs that differ only
 * by an inserted omission/essence marker in the middle are different results, and comparing
 * a fixed 200-char prefix made them look identical.
 */
export function resultContentDigest(text: string): string {
  return createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex");
}

/** Canonical call signature so reordered keys still count as the same call. */
function callSignature(toolName: string, input: Record<string, unknown>): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, item]) => [key, stable(item)]),
      );
    return value;
  };
  return `${toolName}\u0000${JSON.stringify(stable(input))}`;
}

/** Same project_verify request ignoring timeout; args order and files still matter. */
function projectVerificationKey(input: Record<string, unknown>): string {
  const { timeout: _timeout, ...rest } = input;
  return callSignature("project_verify", rest);
}

/** Lessons describe an observed failure; they never execute a repaired command. */
export function toolFailureLesson(text: string): string | undefined {
  const toolName =
    /\b(project_pointers|project_verify|project_notes|project_docs|task_checklist|goal_status|ask_user|tool_search|transcript_output|session_handoff|build_state|delegate_research|agent_self_check|computer_use)\b/i.exec(
      text,
    )?.[1];
  if (
    toolName &&
    /(?:not recognized as the name of a cmdlet|not recognized as an internal or external command|command not found|не является именем командлета|не распознано как имя|не найдена команда)/i.test(
      text,
    )
  )
    return `${toolName} is a tool name, not a shell command. Call the ${toolName} tool directly (load it with tool_search first if it is deferred); do not invoke it through bash or PowerShell.`;
  if (/Get-Content/i.test(text) && /Offset/i.test(text) && /parameter|параметр/i.test(text))
    return "Get-Content has no -Offset parameter. Use read with path, offset and limit for file ranges.";
  if (
    /\brg:\s+.*(?:syntax error in file name|Синтаксическая ошибка в имени файла|unrecognized file type)/i.test(
      text,
    ) ||
    /\brg:\s+\S*\*\.(?:tsx?|jsx?)\b/i.test(text)
  )
    return 'Do not pass a glob mask such as src/*.ts as a path to rg on Windows. Use the grep tool with path and glob, or rg -g "*.ts" <pattern> <dir>; do not repeat the same mask.';
  if (/No test files found|No tests found/i.test(text))
    return "The test runner found no tests from the current working directory. Verify cwd and the test path (for pnpm run from the package directory or use --filter), then rerun only with the corrected path; do not repeat the same command unchanged.";
  if (/Select-Object/i.test(text) && /First/i.test(text) && /argument|аргумент/i.test(text))
    return "Select-Object -First requires a number. Correct the missing argument once; reuse the working form.";
  if (/Measure-Object/i.test(text) && /parameter|параметр/i.test(text))
    return "Count files, bytes and lines separately. File Length is bytes, not line count; do not combine -Line with -Sum.";
  if (/PathNotFound|ObjectNotFound|Cannot find path|не удается найти путь/i.test(text))
    return "The attempted path was not found. List its known parent once, use the actual returned path and read it; do not invent another location.";
  if (
    /Select-String/i.test(text) &&
    /Recurse/i.test(text) &&
    /parameter|параметр|cannot be found|не удается/i.test(text)
  )
    return "Select-String has no -Recurse parameter. Use the grep tool, or enumerate with Get-ChildItem -Recurse -Filter *.ts | Select-String -Pattern <pattern>.";
  if (
    /TerminatorExpectedAtEndOfString|ParserError|Empty pipe element|An empty pipe element is not allowed|Missing expression after|Unexpected token .* in expression or statement/i.test(
      text,
    )
  )
    return "The shell command did not parse. Correct quoting once (for inline JS prefer a single-quoted here-string or a temporary .mjs file), avoid empty pipes, or use the file tool; do not treat this as a source-code failure.";
  if (/\berror TS2307\b|Cannot find module .* or its corresponding type declarations/i.test(text))
    return "TypeScript cannot resolve that import. Fix the path or install the dependency, then rerun typecheck; do not change unrelated types.";
  if (
    /\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find module|Cannot find package)\b/i.test(
      text,
    )
  )
    return "A module path did not resolve. Check the working directory, the import path and whether the package is installed; fix that one line, then rerun the same check.";
  if (/\bModuleNotFoundError\b/i.test(text))
    return "The Python module is not installed in this interpreter. Install it or use an available module; do not retry the same command unchanged.";
  if (/\bEADDRINUSE\b/i.test(text))
    return "That port is already in use. Stop the previous process or choose another port, then retry once.";
  if (/\bENOENT\b.*\bno such file or directory\b/i.test(text))
    return "The path does not exist. List its known parent once and use a returned path; do not invent another location.";
  if (/Command timed out after|timed out after \d+ seconds|ETIMEDOUT|idle timeout/i.test(text))
    return "The command hit its time budget. Do not rerun it unchanged: if it was still printing progress, narrow the test or file (or raise an explicit timeout only for a known long check); if it was silent or hung, diagnose the hung test or process first.";
  return undefined;
}

/**
 * The context projection replaces old write arguments with a notice. A model may copy that notice
 * back as file content, so it is stopped before it reaches the file; replacing it in oldText stays allowed.
 */
function copiedOmissionNotice(
  toolName: string,
  input: Record<string, unknown>,
): "write" | "edit" | undefined {
  if (toolName === "write") return isOmissionNotice(input.content) ? "write" : undefined;
  if (toolName !== "edit") return undefined;
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  return edits.some((edit) => isOmissionNotice((edit as Record<string, unknown> | null)?.newText))
    ? "edit"
    : undefined;
}

export function createLocalWorkflowCheckpointExtension(
  recovery: RecoveryTracker,
): ExtensionFactory {
  return (pi) => {
    recovery.attach(pi);
    let exploration = 0;
    let checkpoint = "";
    let checklistRefills = 0;
    let runStartedAt = 0;
    let lastStatusAt = 0;
    let toolCalls = 0;
    let lastAction = "";
    let consecutiveChecklistFailures = 0;
    const checklistAwaitingFreshVerification = new Set<string>();
    let verificationSuccessTotal = 0;
    const verificationSuccesses = new Map<string, number>();
    const failedVerificationTargets = new Map<string, number>();
    const pendingVerificationKeys = new Map<string, string>();
    const pendingVerificationTargets = new Map<string, string>();
    const lastGreenVerifications = new Map<
      string,
      { callId: string; command: string; editSeq: number }
    >();
    const verificationEdits: { seq: number; path: string }[] = [];
    const newFailureStates = new Set<string>();
    let verificationEditSeq = 0;
    const deadEnds = new DeadEndTracker();
    const failures = new Map<string, { message: string; count: number; toolName?: string }>();
    const repeatedResults = new Map<string, { text: string; digest: string; count: number }>();
    const pending = new Set<string>();
    const signatures = new Map<string, string>();
    const verificationCalls = new Set<string>();
    // Calls blocked here never executed, so their results are not exploration.
    const suppressed = new Set<string>();
    const redirectedReads = new Set<string>();
    const cloudRedirectedReads = new Set<string>();
    const redirect = (command: string, reason: string, toolCallId: string) => {
      const key = command.trim();
      if (redirectedReads.has(key)) return;
      redirectedReads.add(key);
      recovery.ignore(toolCallId);
      pending.delete(toolCallId);
      suppressed.add(toolCallId);
      if (redirectedReads.size > 64) redirectedReads.delete(redirectedReads.values().next().value!);
      return { block: true, reason };
    };
    const resetVerificationProgress = () => {
      verificationSuccesses.clear();
      failedVerificationTargets.clear();
      pendingVerificationTargets.clear();
      verificationSuccessTotal = 0;
    };
    const reset = () => {
      exploration = 0;
      pending.clear();
      signatures.clear();
      verificationCalls.clear();
      failures.clear();
      repeatedResults.clear();
    };
    // A source change or an accepted task checkpoint buys half the exploration budget, not a
    // full refill: one edit in session 01a2a792 refilled all 48 slots and the identical listing
    // loop continued, and checklist rewrites could refill it the same way.
    const partialReset = () => {
      exploration = Math.floor(exploration / 2);
      pending.clear();
      signatures.clear();
      verificationCalls.clear();
      failures.clear();
      repeatedResults.clear();
    };
    pi.on("before_agent_start", () => {
      reset();
      resetVerificationProgress();
      consecutiveChecklistFailures = 0;
      checklistAwaitingFreshVerification.clear();
      pendingVerificationKeys.clear();
      checkpoint = "";
      checklistRefills = 0;
      runStartedAt = Date.now();
      lastStatusAt = 0;
      toolCalls = 0;
      lastAction = "";
      deadEnds.reset();
      redirectedReads.clear();
      cloudRedirectedReads.clear();
      suppressed.clear();
      lastGreenVerifications.clear();
      verificationEdits.length = 0;
      newFailureStates.clear();
      verificationEditSeq = 0;
    });
    // Long silent runs (session 01a25608: 37 minutes without a user-visible update) get a
    // visible status card, so the user can see the run is alive and what it last touched.
    // Session 01a28574 looped inside tool calls, where turn_end never fired; tool_result
    // also checks the same throttle so the card appears during an active loop.
    const maybeShowLongRunCard = (model: { readonly baseUrl: string } | null | undefined) => {
      if (!model || !isLoopbackModel(model) || !runStartedAt) return;
      const now = Date.now();
      if (now - runStartedAt < 20 * 60_000 || now - lastStatusAt < 20 * 60_000) return;
      lastStatusAt = now;
      pi.appendEntry("pi-gui.card", {
        key: `long-run-${runStartedAt}`,
        title: "Long run",
        subtitle: `${Math.round((now - runStartedAt) / 60_000)} min · ${toolCalls} tool calls`,
        tone: "neutral",
        rows: lastAction ? [{ label: "Last action", value: lastAction.slice(0, 200) }] : [],
        actions: [],
      });
    };
    pi.on("turn_end", (_event, ctx) => {
      maybeShowLongRunCard(ctx.model);
    });
    pi.on("tool_call", (event, ctx) => {
      if (["edit", "write"].includes(event.toolName) && typeof ctx.cwd === "string") {
        const editInput = event.input as Record<string, unknown>;
        const editPath = typeof editInput.path === "string" ? editInput.path : "";
        const editPayload =
          event.toolName === "write"
            ? typeof editInput.content === "string"
              ? editInput.content
              : ""
            : JSON.stringify(editInput.edits ?? "");
        if (
          (STYLE_PATH.test(editPath) || STYLE_TEXT.test(editPayload)) &&
          existsSync(join(ctx.cwd, "DESIGN.md")) &&
          !designDocRead(ctx.sessionManager.getBranch())
        )
          return {
            block: true,
            reason:
              "This project has DESIGN.md and this edit changes UI/style. Read DESIGN.md before editing; obey its design constraints, and if the request conflicts, call ask_user instead of editing.",
          };
      }
      const local = Boolean(ctx.model && isLoopbackModel(ctx.model));
      if (!local) {
        if (ctx.model && ["bash", "powershell"].includes(event.toolName)) {
          const cloudCommand = (event.input as { command?: unknown } | undefined)?.command;
          if (typeof cloudCommand === "string") {
            const reason = readLikeShellRedirect(cloudCommand, pi.getActiveTools());
            if (reason) {
              const key = cloudCommand.trim();
              if (!cloudRedirectedReads.has(key)) {
                cloudRedirectedReads.add(key);
                if (cloudRedirectedReads.size > 64)
                  cloudRedirectedReads.delete(cloudRedirectedReads.values().next().value!);
                return { block: true, reason };
              }
            }
          }
        }
      }
      if (!ctx.model) return;
      const deny = (reason: string) => {
        const verdict = recovery.block(
          ctx,
          reason,
          typeof event.toolCallId === "string" ? event.toolCallId : undefined,
        );
        if (verdict.terminate && verdict.counted) {
          pi.sendMessage({
            customType: "pi-gui.run-stopped",
            display: true,
            content: `Run stopped at a task checkpoint: ${reason}`,
          });
          ctx.ui?.notify(
            "Recovery budget exhausted. Unfinished work remains in the thread.",
            "warning",
          );
        }
        const text =
          verdict.needsUser && !verdict.terminate
            ? `${reason} Recovery budget exhausted: if evidence already proves the requested behavior is correct, deliver a verified no-op report with that evidence; otherwise call ask_user with the blocker and 2-3 concrete options; the same action stays blocked.`
            : reason;
        return {
          block: true,
          ...(verdict.terminate ? { terminate: true } : {}),
          reason: text,
        };
      };
      const input = event.input as Record<string, unknown>;
      const command = "command" in event.input ? event.input.command : undefined;
      const shellVerification =
        typeof command === "string" &&
        ["bash", "powershell"].includes(event.toolName) &&
        runsVerificationCommand(command);
      const projectVerification = event.toolName === "project_verify";
      const verification = shellVerification || projectVerification;
      const verificationKey = projectVerification
        ? projectVerificationKey(input)
        : shellVerification && typeof command === "string"
          ? normalizedVerificationCommand(command)
          : undefined;
      const checklistCriteria = Array.isArray(input.criteria) ? input.criteria : [];
      const triesChecklistVerified = checklistCriteria.some(
        (row) =>
          Boolean(row) &&
          typeof row === "object" &&
          !Array.isArray(row) &&
          (row as Record<string, unknown>).status === "verified",
      );
      const latestIds = checklistLatestIds(input);
      const blockedLatestIds = latestIds.filter(
        (id) =>
          checklistAwaitingFreshVerification.has("*") || checklistAwaitingFreshVerification.has(id),
      );
      if (event.toolName === "task_checklist" && blockedLatestIds.length > 0) {
        if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
        return deny(
          `Criterion ${blockedLatestIds.map((id) => `"${id}"`).join(", ")} still has no matching successful standalone verification after the last edit. Do not repeat evidence "latest" for that criterion yet. Run one fresh standalone verification command that proves it (no chaining, pipe or extra command; one trailing exit report such as ; "EXIT=$LASTEXITCODE" is allowed), then cite its call ID or "latest". Other criteria can be updated separately, and reading the checklist or marking criteria not_applicable/removing them stays allowed.`,
        );
      }
      if (
        event.toolName === "task_checklist" &&
        triesChecklistVerified &&
        consecutiveChecklistFailures >= CHECKLIST_FAILURE_LIMIT
      ) {
        if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
        return deny(
          `task_checklist failed ${consecutiveChecklistFailures} times in a row with different arguments, so another guessed evidence ID will not be accepted. Do not invent or guess evidence call IDs: copy one of the eligible call IDs listed in the last error, or mark a criterion that no command can prove not_applicable with a reason or remove it with remove:true (with a reason). Reading the checklist, recording progress, and marking criteria not_applicable or removing them stay allowed; a fresh successful standalone verification (including node --check) clears this lock. If the remaining criteria are genuinely blocked, deliver a factual report or call ask_user instead of retrying task_checklist.`,
        );
      }
      // Session 01a28574 repeated a successful cached verification hundreds of times with
      // no source change; exploration/dead-end guards intentionally skip verification calls,
      // so cap repeated successful checks separately for every provider.
      if (verificationKey) {
        const repeated = verificationSuccesses.get(verificationKey) ?? 0;
        if (repeated >= VERIFICATION_REPEAT_LIMIT) {
          if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
          return deny(
            `This verification command already succeeded ${repeated} times without any source change: "${verificationKey.slice(0, 180)}". Do not run it again; reuse the existing successful call ID as evidence, change the source files, or finalize the report.`,
          );
        }
        if (verificationSuccessTotal >= VERIFICATION_NO_PROGRESS_LIMIT) {
          if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
          return deny(
            `${verificationSuccessTotal} successful verification calls without any source change. Stop rerunning checks: reuse the collected evidence and call IDs, mark criteria that no command can prove not_applicable or remove them with a reason, or change the source files before running another check.`,
          );
        }
        if (typeof event.toolCallId === "string")
          pendingVerificationKeys.set(event.toolCallId, verificationKey);
      }
      if (shellVerification && typeof command === "string") {
        const targetKey = verificationTargetKey(command);
        if (targetKey) {
          const failuresBefore = failedVerificationTargets.get(targetKey) ?? 0;
          if (failuresBefore >= 2) {
            if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
            return deny(
              `The same verification target (${targetKey.replace(/^(?:test|script|cmd):/, "")}) already failed ${failuresBefore} times without a source edit: "${command.replace(/\s+/g, " ").slice(0, 140)}". Do not rerun it with different flags or redirects. Inspect the last failure and edit the source/test, run a genuinely different diagnostic command, or report the blocker; a successful source edit resets this limit.`,
            );
          }
          if (typeof event.toolCallId === "string")
            pendingVerificationTargets.set(event.toolCallId, targetKey);
        }
      }
      if (!local) return;
      toolCalls += 1;
      lastAction =
        typeof command === "string"
          ? `${event.toolName}: ${command.replace(/\s+/g, " ").slice(0, 120)}`
          : event.toolName;
      const copied = copiedOmissionNotice(event.toolName, event.input);
      if (copied) {
        recovery.ignore(typeof event.toolCallId === "string" ? event.toolCallId : undefined);
        const path =
          "path" in event.input && typeof event.input.path === "string" ? event.input.path : "";
        const earlier = successfulSourceCalls(ctx.sessionManager.getBranch()).find(
          (call) => call.name === "write" && call.path === path,
        );
        return {
          block: true,
          reason: `You copied the service notice that replaces omitted history instead of ${
            copied === "write"
              ? "file content; nothing was written"
              : "replacement text; nothing was changed"
          }. ${
            earlier
              ? `The last successful write to this path is call ${earlier.id}: read it with transcript_output({"id":${JSON.stringify(earlier.id)},"source":"arguments","field":"/content","offset":0}); load transcript_output with tool_search first. The file on disk was not changed by this call, so read it for its current content.`
              : "No earlier write to this path exists in this branch: compose the real content."
          }`,
        };
      }
      // A model can resend one rejected call for many turns (session 01a24fae: 12 identical
      // task_checklist calls). The exploration guard counts only read/search/shell, so stop
      // the exact repeat here instead of letting the turn burn on the same failure.
      const signature = callSignature(event.toolName, event.input as Record<string, unknown>);
      const failure = failures.get(signature);
      if (failure && failure.count >= REPEATED_FAILURE_LIMIT) {
        if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
        return deny(
          `This exact call already failed ${failure.count} times with the same error: "${failure.message}". Do not resend it unchanged. Change the arguments or the approach${
            event.toolName === "task_checklist"
              ? "; fix the criterion or evidence named in the error, or mark an unverifiable criterion not_applicable with a reason"
              : ""
          }.`,
        );
      }
      const sameResult = repeatedResults.get(signature);
      if (
        sameResult &&
        sameResult.count >= SAME_RESULT_REPEAT_LIMIT &&
        EXPLORATION.has(event.toolName) &&
        !verification
      ) {
        if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
        return deny(
          `This exact call already returned the same result ${sameResult.count} times without any source change: "${sameResult.text}". Do not resend it unchanged: treat that result as established, move to the next action, or change the arguments. If it shows the expected item is absent, create it or report the blocker with ask_user.`,
        );
      }
      if (typeof event.toolCallId === "string") signatures.set(event.toolCallId, signature);
      // A build/test/typecheck command is the evidence a checkpoint needs, so the
      // exploration gate must never block it: that would deadlock the checklist.
      if (verification && typeof event.toolCallId === "string")
        verificationCalls.add(event.toolCallId);
      // A lookup that "succeeds" with "not found" looks like progress to every result-based
      // guard, so the same literal can be searched for hours in new phrasings. Counting
      // distinct variants of one search breaks that loop where it starts.
      if (!verification) {
        const deadEnd = deadEnds.observe(
          signature,
          searchLiterals(event.toolName, event.input as Record<string, unknown>),
          searchIntents(event.toolName, event.input as Record<string, unknown>),
        );
        if (deadEnd) {
          if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
          return deny(deadEndReason(deadEnd));
        }
      }
      // A deferred checklist can be loaded with tool_search; an unregistered one cannot.
      if (
        pi.getAllTools().some((tool) => tool.name === "task_checklist") &&
        !verification &&
        EXPLORATION.has(event.toolName) &&
        exploration + pending.size >= EXPLORATION_LIMIT
      ) {
        if (typeof event.toolCallId === "string") suppressed.add(event.toolCallId);
        const advice =
          checklistRefills >= CHECKLIST_REFILL_LIMIT
            ? "checklist-only updates no longer refill this budget in this run: make a concrete source change, run the verification a criterion needs, deliver the report, or call ask_user with the blocker."
            : "call task_checklist to update stage and next with findings and the next missing fact; it stays callable even if tool discovery does not list it. Keep criteria pending, do not mark them verified now. Create 1-8 observable criteria if no checklist exists. Then retry the blocked calls still needed for the authorized task. An unchanged checklist does not advance it.";
        return deny(
          `${EXPLORATION_LIMIT} completed or in-flight read/search/shell requests without a changed task checkpoint. This is an INTERMEDIATE checkpoint, not final verification: ${advice} This blocked call did not execute: do not infer unread content from filenames or patterns. For an analysis task, deliver the report when sufficient. This does not authorize edits or require code changes.`,
        );
      }
      if (EXPLORATION.has(event.toolName) && !verification && typeof event.toolCallId === "string")
        pending.add(event.toolCallId);
      if (!["bash", "powershell"].includes(event.toolName)) return;
      if (typeof command !== "string") return;
      const active = pi.getActiveTools();
      if (
        (active.includes("edit") || active.includes("write")) &&
        /(?:^|\||;|\r?\n)\s*(?:Set-Content|Out-File)\b[^\r\n]*\.(?:cjs|mjs|js|jsx|ts|tsx|css|html)\b/i.test(
          command,
        )
      )
        return redirect(
          command,
          "Use the active edit or write tool to change source code instead of a shell heredoc or Set-Content/Out-File. This keeps edits tracked and avoids encoding changes. If this shell behavior itself is explicitly required, retry the same command once.",
          event.toolCallId,
        );
      if (
        (active.includes("edit") || active.includes("write")) &&
        /^\s*node(?:\.exe)?\s+.*(?:-e|--eval)\b/.test(command) &&
        /\.readFileSync\s*\(/.test(command) &&
        /\.replace\s*\(/.test(command) &&
        /\.writeFileSync\s*\(/.test(command)
      )
        return redirect(
          command,
          "Use the active edit or write tool for this source replacement, preserving tracked changes and exact matches. Keep shell commands for checks or processing. If the shell-specific behavior itself is explicitly required, retry the same command once.",
          event.toolCallId,
        );
      // A reimport is driven by the editor; rewriting mtimes breaks its incremental import
      // and the app's own workspace fingerprints (session 01a25608 did this to every script).
      if (/(?:LastWriteTime|CreationTime)\s*=\s*(?:Get-Date|\[DateTime\])/i.test(command))
        return redirect(
          command,
          "Do not rewrite file timestamps to force a reimport: it breaks incremental import and the app's workspace fingerprints. Use the editor's refresh/import (refresh_unity) or make a real file change.",
          event.toolCallId,
        );
      // Vendoring game DLLs changes the runtime; a pipeline/package conflict is a user decision.
      if (/(?:Copy-Item|cp)\b[\s\S]*\.dll[\s\S]*[\\/]Assets[\\/]Plugins/i.test(command))
        return redirect(
          command,
          "Copying compiled DLLs into Assets/Plugins changes the runtime and does not resolve a package conflict. Ask the user about the render pipeline and package version, then install the matching package.",
          event.toolCallId,
        );
      // Redirect single literal reads/searches to active tracked tools on every provider;
      // other pipelines and processing keep shell semantics.
      const readReason = readLikeShellRedirect(command, active);
      if (readReason) return redirect(command, readReason, event.toolCallId);
    });
    pi.on("tool_result", (event, ctx) => {
      const pendingVerificationKey =
        typeof event.toolCallId === "string"
          ? pendingVerificationKeys.get(event.toolCallId)
          : undefined;
      const pendingVerificationTarget =
        typeof event.toolCallId === "string"
          ? pendingVerificationTargets.get(event.toolCallId)
          : undefined;
      if (typeof event.toolCallId === "string") {
        pendingVerificationKeys.delete(event.toolCallId);
        pendingVerificationTargets.delete(event.toolCallId);
      }
      if (typeof event.toolCallId === "string" && suppressed.delete(event.toolCallId)) {
        signatures.delete(event.toolCallId);
        pending.delete(event.toolCallId);
        verificationCalls.delete(event.toolCallId);
        return;
      }
      const local = Boolean(ctx.model && isLoopbackModel(ctx.model));
      const resultInput =
        event.input && typeof event.input === "object" && !Array.isArray(event.input)
          ? (event.input as Record<string, unknown>)
          : {};
      const sourcePath = typeof resultInput.path === "string" ? resultInput.path : "";
      const sourceCommand = typeof resultInput.command === "string" ? resultInput.command : "";
      const temporaryWrite =
        ["edit", "write"].includes(event.toolName) && isTemporaryVerificationPath(sourcePath);
      const resultDetails =
        event.details && typeof event.details === "object" && !Array.isArray(event.details)
          ? (event.details as Record<string, unknown>)
          : undefined;
      const reusedFailure =
        (resultDetails?.piGuiVerificationFailureReuse as { hit?: unknown } | undefined)?.hit ===
        true;
      const sourceChanged =
        !event.isError &&
        !temporaryWrite &&
        (["edit", "write"].includes(event.toolName) ||
          (!shellChangesOnlyTemporaryArtifacts(sourceCommand) &&
            toolConfirmedSourceChange(event.details)));
      if (sourceChanged) {
        resetVerificationProgress();
        consecutiveChecklistFailures = 0;
      }
      if (pendingVerificationTarget) {
        if (reusedFailure) {
          // Reusing a stored failure performs no new execution and is not another failed run.
        } else if (event.isError) {
          failedVerificationTargets.set(
            pendingVerificationTarget,
            (failedVerificationTargets.get(pendingVerificationTarget) ?? 0) + 1,
          );
        } else {
          failedVerificationTargets.delete(pendingVerificationTarget);
        }
      }
      if (
        !event.isError &&
        ["edit", "write"].includes(event.toolName) &&
        !temporaryWrite &&
        sourcePath
      ) {
        verificationEditSeq += 1;
        verificationEdits.push({ seq: verificationEditSeq, path: sourcePath });
        if (verificationEdits.length > 64) verificationEdits.shift();
      } else if (
        !event.isError &&
        ["bash", "powershell"].includes(event.toolName) &&
        !runsVerificationCommand(sourceCommand) &&
        !shellChangesOnlyTemporaryArtifacts(sourceCommand) &&
        toolConfirmedSourceChange(event.details)
      ) {
        verificationEditSeq += 1;
        verificationEdits.push({
          seq: verificationEditSeq,
          path: `shell edit: ${sourceCommand.replace(/\s+/g, " ").slice(0, 80)}`,
        });
        if (verificationEdits.length > 64) verificationEdits.shift();
      }
      const rawResultText = Array.isArray(event.content)
        ? event.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n")
        : "";
      const editContext =
        event.isError && event.toolName === "edit"
          ? currentEditContext(ctx.cwd, resultInput, sourcePath, rawResultText)
          : undefined;
      let verificationDiagnostic: string | undefined;
      const diagnosticCommand =
        typeof resultInput.command === "string" ? resultInput.command : undefined;
      const diagnosticTarget = diagnosticCommand
        ? verificationTargetKey(diagnosticCommand)
        : undefined;
      const shellExitCode =
        typeof (resultDetails?.piGuiShell as { exitCode?: unknown } | undefined)?.exitCode ===
        "number"
          ? ((resultDetails?.piGuiShell as { exitCode: number }).exitCode ?? undefined)
          : undefined;
      if (
        diagnosticTarget &&
        diagnosticCommand &&
        ["bash", "powershell"].includes(event.toolName)
      ) {
        const shellCwd =
          typeof resultDetails?.piGuiShell === "object" &&
          resultDetails.piGuiShell &&
          "cwd" in resultDetails.piGuiShell &&
          typeof (resultDetails.piGuiShell as { cwd?: unknown }).cwd === "string"
            ? (resultDetails.piGuiShell as { cwd: string }).cwd
            : ctx.cwd;
        const greenKey = `${shellCwd}\0${diagnosticTarget}`;
        if (reusedFailure) {
          // Cached failure already names its original call and first failure.
        } else if (!event.isError && shellExitCode === 0) {
          lastGreenVerifications.set(greenKey, {
            callId: String(event.toolCallId ?? ""),
            command: diagnosticCommand,
            editSeq: verificationEditSeq,
          });
        } else if (typeof shellExitCode === "number" && shellExitCode !== 0) {
          const green = lastGreenVerifications.get(greenKey);
          const edits = green ? verificationEdits.filter((entry) => entry.seq > green.editSeq) : [];
          if (green && edits.length) {
            const workspace = resultDetails?.piGuiWorkspace as
              { fingerprint?: unknown } | undefined;
            const failedState =
              typeof workspace?.fingerprint === "string"
                ? workspace.fingerprint
                : `seq:${verificationEditSeq}`;
            const stateKey = `${greenKey}\0${failedState}`;
            if (!newFailureStates.has(stateKey)) {
              newFailureStates.add(stateKey);
              verificationDiagnostic = newFailureDiagnostic({
                greenCallId: green.callId,
                firstFailure: firstVerificationFailure(rawResultText, 500),
                changedFiles: edits.map((entry) => entry.path),
                ...(typeof event.toolCallId === "string" ? { logCallId: event.toolCallId } : {}),
              });
            }
          }
        }
      }
      if (event.toolName === "task_checklist") {
        if (event.isError) {
          consecutiveChecklistFailures += 1;
          const message = event.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
          if (
            /(?:needs a successful verification check after the last edit|No eligible check has run after the last edit)/i.test(
              message,
            )
          ) {
            const latestIds = checklistLatestIds(event.input);
            if (latestIds.length) {
              for (const id of latestIds) checklistAwaitingFreshVerification.add(id);
            } else {
              checklistAwaitingFreshVerification.add("*");
            }
          }
        } else {
          consecutiveChecklistFailures = 0;
          const checklistInput =
            event.input && typeof event.input === "object" && !Array.isArray(event.input)
              ? (event.input as Record<string, unknown>)
              : {};
          const rows = Array.isArray(checklistInput.criteria) ? checklistInput.criteria : [];
          const markedVerified = rows.some(
            (row) =>
              row &&
              typeof row === "object" &&
              !Array.isArray(row) &&
              (row as Record<string, unknown>).status === "verified",
          );
          if (markedVerified) {
            checklistAwaitingFreshVerification.clear();
          } else {
            for (const row of rows) {
              if (row && typeof row === "object" && !Array.isArray(row)) {
                const id = (row as Record<string, unknown>).id;
                if (typeof id === "string") checklistAwaitingFreshVerification.delete(id);
              }
            }
          }
        }
      }
      const inputCommand = "command" in resultInput ? resultInput.command : undefined;
      const customNodeCheck =
        !event.isError &&
        typeof inputCommand === "string" &&
        ["bash", "powershell"].includes(event.toolName) &&
        isCustomNodeCheck(inputCommand);
      const resultWorkspace = (
        event.details && typeof event.details === "object" && !Array.isArray(event.details)
          ? (event.details as { readonly piGuiWorkspace?: { readonly changed?: unknown } })
              .piGuiWorkspace
          : undefined
      ) as { readonly changed?: unknown } | undefined;
      const readOnlyCustomShellCheck =
        !event.isError &&
        typeof inputCommand === "string" &&
        ["bash", "powershell"].includes(event.toolName) &&
        resultWorkspace?.changed === false &&
        checkCommand(inputCommand, "custom check");
      const resultVerificationKey =
        pendingVerificationKey ??
        (event.toolName === "project_verify"
          ? projectVerificationKey(resultInput)
          : typeof inputCommand === "string" && ["bash", "powershell"].includes(event.toolName)
            ? runsVerificationCommand(inputCommand) || customNodeCheck || readOnlyCustomShellCheck
              ? normalizedVerificationCommand(inputCommand)
              : undefined
            : undefined);
      if (resultVerificationKey && !event.isError) {
        const priorSuccesses = verificationSuccesses.get(resultVerificationKey) ?? 0;
        verificationSuccesses.set(resultVerificationKey, priorSuccesses + 1);
        // A repeated successful command without a source change is cached evidence, not fresh
        // progress: it must not clear a rejected "latest" checklist retry lock.
        if (priorSuccesses === 0) {
          verificationSuccessTotal += 1;
          consecutiveChecklistFailures = 0;
          checklistAwaitingFreshVerification.clear();
          for (const [key, failure] of failures) {
            if (failure.toolName === "task_checklist") failures.delete(key);
          }
        }
      }
      maybeShowLongRunCard(ctx.model);
      if (!ctx.model || !local) {
        const additions = [editContext, verificationDiagnostic].filter((entry): entry is string =>
          Boolean(entry),
        );
        return additions.length
          ? {
              content: [
                ...event.content,
                ...additions.map((text) => ({ type: "text" as const, text })),
              ],
              ...(event.structuredContent !== undefined
                ? { structuredContent: event.structuredContent }
                : {}),
            }
          : undefined;
      }
      const signature =
        signatures.get(event.toolCallId) ??
        callSignature(event.toolName, (event.input ?? {}) as Record<string, unknown>);
      signatures.delete(event.toolCallId);
      pending.delete(event.toolCallId);
      const verification = verificationCalls.delete(event.toolCallId);
      if (event.isError) {
        if (!reusedFailure) {
          const text = event.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 240);
          const previous = failures.get(signature);
          failures.set(signature, {
            message: text || previous?.message || "the call failed",
            count: (previous?.count ?? 0) + 1,
            toolName: event.toolName,
          });
        }
      } else {
        failures.delete(signature);
        if (EXPLORATION.has(event.toolName) && !verification && !sourceChanged) {
          const text = rawResultText.replace(/\s+/g, " ").trim().slice(0, 200);
          const digest = resultContentDigest(rawResultText);
          const previous = repeatedResults.get(signature);
          repeatedResults.set(signature, {
            text,
            digest,
            count: previous?.digest === digest ? previous.count + 1 : 1,
          });
          if (repeatedResults.size > 64)
            repeatedResults.delete(repeatedResults.keys().next().value!);
        }
      }
      if (sourceChanged) {
        partialReset();
        // A real source change is new evidence: earlier dead ends no longer bound the run.
        deadEnds.reset();
        checklistRefills = 0;
      }
      if (
        !event.isError &&
        event.toolName === "task_checklist" &&
        event.details &&
        typeof event.details === "object"
      ) {
        const data = event.details as Record<string, unknown>;
        const key = JSON.stringify({ stage: data.stage, next: data.next, criteria: data.criteria });
        if (
          key !== checkpoint &&
          (data.stage || data.next || (Array.isArray(data.criteria) && data.criteria.length))
        ) {
          // Any accepted checklist update is a checkpoint: clear exploration pressure and
          // ignored-reminder strikes, even when only the wording of `next` changed. The
          // refill itself is bounded, otherwise rewording `next` refills it forever.
          checkpoint = key;
          if (checklistRefills < CHECKLIST_REFILL_LIMIT) {
            checklistRefills += 1;
            partialReset();
          }
        }
      }
      if (EXPLORATION.has(event.toolName) && !verification) exploration++;
      if (!["bash", "powershell"].includes(event.toolName)) {
        return editContext
          ? {
              content: [...event.content, { type: "text" as const, text: editContext }],
              ...(event.structuredContent !== undefined
                ? { structuredContent: event.structuredContent }
                : {}),
            }
          : undefined;
      }
      const text = event.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      const command = typeof resultInput.command === "string" ? resultInput.command : "";
      const shellDetails = event.details as { piGuiShell?: { exitCode?: unknown } } | undefined;
      const exitCode =
        typeof shellDetails?.piGuiShell?.exitCode === "number"
          ? shellDetails.piGuiShell.exitCode
          : undefined;
      if (!event.isError) {
        const note =
          exitCode === 0 &&
          isBuildOrVerificationScript(command) &&
          /NativeCommandError|RemoteException/i.test(text)
            ? "The structured exit code is 0: NativeCommandError here came from PowerShell treating stderr progress as an error record, not from a failed build. Do not report the check as failed or rerun it unchanged."
            : undefined;
        const freshNote =
          note && !text.includes(`[Workflow repair] ${note}`)
            ? `[Workflow repair] ${note}`
            : undefined;
        if (!freshNote && !verificationDiagnostic) return;
        return {
          content: [
            ...event.content,
            ...(freshNote ? [{ type: "text" as const, text: freshNote }] : []),
            ...(verificationDiagnostic
              ? [{ type: "text" as const, text: verificationDiagnostic }]
              : []),
          ],
          ...(event.structuredContent !== undefined
            ? { structuredContent: event.structuredContent }
            : {}),
        };
      }
      const lessons = [toolFailureLesson(text)];
      if (typeof exitCode === "number" && exitCode !== 0 && isBuildOrVerificationScript(command))
        lessons.push(
          `The build/package command exited with code ${exitCode}. Printed success lines (sizes, "Finished", "built") do not make the result successful; fix the failure or report it as a blocker before claiming completion.`,
        );
      const fresh = lessons
        .filter((note): note is string => Boolean(note))
        .filter((note) => !text.includes(`[Workflow repair] ${note}`));
      if (!fresh.length && !verificationDiagnostic) return;
      return {
        content: [
          ...event.content,
          ...fresh.map((note) => ({
            type: "text" as const,
            text: `[Workflow repair] ${note}`,
          })),
          ...(verificationDiagnostic
            ? [{ type: "text" as const, text: verificationDiagnostic }]
            : []),
        ],
        ...(event.structuredContent !== undefined
          ? { structuredContent: event.structuredContent }
          : {}),
      };
    });
  };
}

/** Test/default entry point: each invocation gets its own tracker. */
export const localWorkflowCheckpointExtension: ExtensionFactory = (pi) =>
  createLocalWorkflowCheckpointExtension(new RecoveryTracker())(pi);
