import type { DefaultResourceLoader, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { toolConfirmedSourceChange } from "./tool-result-freshness.js";
import { RecoveryTracker } from "./recovery-state.js";
import {
  runsVerificationCommand,
  stripShellQuotedText,
  withoutExitReportTail,
} from "./verification-command.js";

export function isLocalOnly(): boolean {
  return process.env.PI_GUI_LOCAL_ONLY === "1";
}

/**
 * Privacy mode: every provider stays available, but automatic project-memory injection is
 * disabled for non-loopback models. It does not filter providers, tools or permissions.
 */
export function isNoEgress(): boolean {
  return process.env.PI_GUI_NO_EGRESS === "1";
}

/** Benchmark-only hardening: non-test shell commands run in the workspace sandbox. */
export function benchmarkIsolationEnabled(): boolean {
  return process.env.PI_GUI_BENCH_ISOLATED === "1";
}

const TEST_RUNNER_COMMAND =
  /\b(?:node\s+--test|(?:pnpm|npm|yarn|bun)\b[^\n;&|]*\btest\b|playwright\s+test\b|vitest\b|jest\b|cargo\s+test\b|dotnet\s+test\b|go\s+test\b|pytest\b)/i;

const SAFE_TEST_EXIT =
  /;\s*(?:exit\s+\$LASTEXITCODE|if\s*\(\s*\$LASTEXITCODE\s+-ne\s+0\s*\)\s*\{\s*exit\s+1\s*\})\s*$/i;

/** Detects a test runner even when it is combined with other statements or named in a comment. */
export function hasTestRunnerCommand(command: string): boolean {
  return TEST_RUNNER_COMMAND.test(command);
}

export function isLoopbackModel(model: { readonly baseUrl: string }): boolean {
  try {
    const url = new URL(model.baseUrl);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Stable classes for repeated shell failures. The text differs per line/column/command but the
 * cause does not, so the three-strike guard must count by kind, not by exact message.
 */
export function shellFailureClass(text: string, infrastructure: boolean): string {
  if (infrastructure) return "infrastructure";
  if (
    /Не удается найти параметр|A parameter cannot be found|ParameterBindingException|parameter.*cannot be found/i.test(
      text,
    )
  )
    return "unknown-parameter";
  if (
    /ParserError|TerminatorExpectedAtEndOfString|Missing closing|Unexpected token|В выражении.*отсутствует|отсутствует закрывающ|непредвиденный токен/i.test(
      text,
    )
  )
    return "parse";
  if (
    /Не удается найти путь|Cannot find (?:path|drive)|does not exist|No such file|Путь .* не существует/i.test(
      text,
    )
  )
    return "missing-path";
  if (
    /is not a valid regular expression|Недопустимая обратная косая|регулярным выражением/i.test(
      text,
    )
  )
    return "regex";
  if (
    /not recognized as the name of a cmdlet|не является именем командлета|CommandNotFoundException/i.test(
      text,
    )
  )
    return "unknown-command";
  return "distinct";
}

export function assertLocalModel(model: { readonly baseUrl: string } | undefined): void {
  if (isLocalOnly() && model && !isLoopbackModel(model)) {
    throw new Error(
      "Local-only mode requires a model hosted on this computer. Select a local model.",
    );
  }
}

type ResourceOptions = NonNullable<ConstructorParameters<typeof DefaultResourceLoader>[0]>;

export function localResourceOptions(): Partial<ResourceOptions> {
  if (!isLocalOnly()) return {};
  return {
    noExtensions: true,
    skillsOverride: (base) => ({
      ...base,
      skills: base.skills.map((skill) => ({ ...skill, disableModelInvocation: true })),
    }),
  };
}

/** Strip comments and quoted text so their contents cannot look like executable proof. */
function stripPowerShellNoise(command: string): string {
  return stripShellQuotedText(command);
}

/**
 * The one runner the workspace sandbox can host: a standalone `node --test`. Runner text
 * inside a comment or a string is not a runner, and an explicit process isolation would
 * bring back the child processes whose IPC hangs in AppContainer.
 */
export function isSandboxedNodeTest(command: string): boolean {
  const code = stripPowerShellNoise(withoutExitReportTail(command))
    .trim()
    .replace(SAFE_TEST_EXIT, "")
    .trimEnd();
  if (/[;\r\n|]|&&|\|\||\.\./.test(code)) return false;
  if (/\$env:|%USERPROFILE%|%TEMP%|%TMP%/i.test(code)) return false;
  if (/--test-isolation(?:\s+|=)\s*process\b/i.test(code)) return false;
  return /^node(?:\.exe)?\s+--test\b/i.test(code);
}

/** The sandbox runs node tests in one process; the flag is added only when absent. */
export function inProcessNodeTest(command: string): string {
  return /--test-isolation(?:\s+|=)\s*none\b/i.test(command)
    ? command
    : command.replace(/^(\s*node(?:\.exe)?\s+--test)\b/i, "$1 --test-isolation=none");
}

const PIPED_TEST_RUNNER =
  "(?:node\\s+--test|(?:pnpm|npm|yarn|bun)\\s+(?:run\\s+)?test|playwright\\s+test|vitest|jest)";

/** Only the canonical fail-accumulating loop is accepted; text `exit` is not proof. */
function isSafePipedTestLoop(command: string): boolean {
  const code = stripPowerShellNoise(command);
  if ((code.match(/\bexit\b/gi)?.length ?? 0) !== 1) return false;
  if ((code.match(/\$fail\s*\+\+/gi)?.length ?? 0) !== 1) return false;
  // A reset of the exit status or the counter after the test is the same false green.
  if ((code.match(/\$fail\s*=/gi)?.length ?? 0) !== 1) return false;
  if (/\$LASTEXITCODE\s*=/i.test(code)) return false;
  if (/\$[a-z]+:LASTEXITCODE\s*=/i.test(code)) return false;
  if (/\$fail\s*(?:--|-=|-)/.test(code)) return false;
  if (/\$[a-z]+:fail\s*=/i.test(code)) return false;
  if (/\b(?:Set-Variable|Remove-Variable)\b[^\n;]*\b(?:fail|LASTEXITCODE)\b/i.test(code))
    return false;
  const loop = new RegExp(
    `^\\s*\\$fail\\s*=\\s*0\\s*;([\\s\\S]*?)\\|\\s*(?:ForEach-Object|%)\\s*\\{([\\s\\S]*)\\}\\s*;\\s*(?:if\\s*\\(\\s*\\$fail\\s*\\)\\s*\\{\\s*exit\\s+1\\s*\\}|exit\\s+\\$fail)\\s*$`,
    "i",
  ).exec(code);
  if (!loop) return false;
  const prefix = loop[1] ?? "";
  const body = loop[2] ?? "";
  // A dead wrapper around the whole pipeline is not a safe aggregation.
  if (/[{}]/.test(prefix) || /\bif\s*\(/i.test(prefix)) return false;
  // The body is exactly one runner plus one reachable failure increment: no extra
  // blocks or conditionals that could make the increment unreachable or inverted.
  if ((body.match(/\{/g)?.length ?? 0) !== 1) return false;
  if ((body.match(/\}/g)?.length ?? 0) !== 1) return false;
  if ((body.match(/\bif\s*\(/gi)?.length ?? 0) !== 1) return false;
  const increment = /if\s*\(\s*\$LASTEXITCODE\s+-ne\s+0\s*\)\s*\{\s*\$fail\s*\+\+\s*\}/i.exec(body);
  if (!increment) return false;
  const runners = [...body.matchAll(new RegExp(PIPED_TEST_RUNNER, "gi"))];
  if (runners.length !== 1) return false;
  const runnerIndex = runners[0]?.index ?? -1;
  if (runnerIndex < 0 || runnerIndex >= increment.index) return false;
  // Nothing may run between the test and the increment: a native command, pipe or
  // second statement could replace $LASTEXITCODE before the failure is counted.
  const runnerEnd = runnerIndex + (runners[0]?.[0].length ?? 0);
  const tail = body.slice(runnerEnd, increment.index);
  if ((tail.match(/;/g)?.length ?? 0) > 1 || /\||&&|\|\|/.test(tail)) return false;
  return true;
}

/** A test runner whose output is piped downstream loses its exit code. */
const TEST_RUNNER_PATTERN =
  /\b(?:playwright\s+test|vitest|jest|node\s+--test)\b|\b(?:pnpm|npm|yarn|bun)\b[^\n;&]*\btest\b/gi;

function masksTestExit(command: string): boolean {
  for (const match of command.matchAll(TEST_RUNNER_PATTERN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    // A pipe after the runner in the same statement makes the pipeline status win.
    const tail = command.slice(end);
    const boundary = tail.search(/[;\r\n]/);
    const sameStatement = boundary < 0 ? tail : tail.slice(0, boundary);
    if (stripShellQuotedText(sameStatement).includes("|")) return true;

    // A runner inside a piped ForEach-Object loop is safe only for the canonical
    // fail-accumulating shape; arbitrary `exit` text is not evidence it runs.
    const prefix = stripShellQuotedText(command.slice(0, start));
    const insidePipedLoop = /\|\s*(?:ForEach-Object|%)\s*\{[^}]*$/i.test(prefix);
    if (insidePipedLoop && !isSafePipedTestLoop(command)) return true;
  }
  return false;
}

function isBuildCommand(command: string): boolean {
  return /\b(?:pnpm|npm|yarn|bun)\b[^\n;&|]*\bbuild\b|\btsc\b|\bcargo\s+build\b|\bdotnet\s+build\b/i.test(
    command,
  );
}

/** Shell intents that must not cycle without a code change. */
function shellIntents(command: string): string[] {
  const intents: string[] = [];
  // Only creating a stash is capped: popping the existing one must stay available so
  // the guard cannot strand the user's working tree changes.
  if (
    /\bgit\s+stash(?:\s+(?:push|save))?\b(?!\s+(?:pop|apply|list|show|drop|branch|create|store|export|import))/i.test(
      command,
    )
  )
    intents.push("git stash push");
  if (
    (runsVerificationCommand(command) &&
      /\bcargo\s+(?:check|test|build|clippy)\b/i.test(command)) ||
    /\b(?:pnpm|npm|yarn|bun)\b[^\n;&|]*\b(?:test|typecheck|lint)\b|\bplaywright\s+test\b|\bvitest\b|\bjest\b|\bnode\s+--test\b/i.test(
      command,
    )
  )
    intents.push("verification run");
  return intents;
}

/** Failing checks allowed per turn before an edit; a passing check starts a fresh budget. */
const VERIFICATION_LIMIT = 3;

export function createLocalToolGuards(recovery: RecoveryTracker): ExtensionFactory {
  return (pi) => {
    recovery.attach(pi);
    const calls = new Map<string, number>();
    const intents = new Map<string, number>();
    let stalledResults = 0;
    // Successful identical results repeat for a long time without any failure (session 01a2a792:
    // the empty `art/` listing). Count them separately from errors, which have their own budget.
    let sameSuccessResults = 0;
    const seenResults = new Set<string>();
    const failures = new Map<string, { count: number; infrastructure: boolean; tool: string }>();
    // R10 live finding: 160 successful read-only calls in one turn (unique
    // commands, windows of the same file) dither without tripping the stall or
    // identical-call guards. Count consecutive successful read results whose
    // content is contained in the already-seen output history — re-reading what
    // this turn has already delivered — while genuinely new content resets it.
    const READ_FAMILY = new Set([
      "bash",
      "powershell",
      "read",
      "grep",
      "find",
      "ls",
      "project_pointers",
    ]);
    let repeatedReads = 0;
    let readHistory = "";
    // Session 01a2a792: the same assistant sentence and tool call repeated 19 turns in a row
    // while every individual call looked new to result-based guards.
    let lastTurnSignature = "";
    let repeatedTurns = 0;
    let loopBlocked: { toolName: string; args: string } | undefined;
    const turnSignature = (
      message: unknown,
    ): { signature: string; call?: { toolName: string; args: string } } => {
      if (!message || typeof message !== "object") return { signature: "" };
      const record = message as { role?: unknown; content?: unknown };
      if (record.role !== "assistant" || !Array.isArray(record.content)) return { signature: "" };
      const texts: string[] = [];
      const calls: string[] = [];
      let first: { toolName: string; args: string } | undefined;
      for (const part of record.content) {
        if (!part || typeof part !== "object") continue;
        const item = part as {
          type?: unknown;
          text?: unknown;
          name?: unknown;
          arguments?: unknown;
        };
        if (item.type === "text" && typeof item.text === "string")
          texts.push(item.text.replace(/\s+/g, " ").trim());
        if (item.type === "toolCall" && typeof item.name === "string") {
          const args = JSON.stringify(item.arguments ?? {});
          calls.push(`${item.name}:${args}`);
          first ??= { toolName: item.name, args };
        }
      }
      if (calls.length) return { signature: calls.join("|"), ...(first ? { call: first } : {}) };
      const text = texts.join(" ").slice(0, 240);
      return { signature: text ? `text:${text}` : "" };
    };
    pi.on("before_agent_start", () => {
      calls.clear();
      intents.clear();
      stalledResults = 0;
      sameSuccessResults = 0;
      repeatedReads = 0;
      readHistory = "";
      seenResults.clear();
      failures.clear();
      lastTurnSignature = "";
      repeatedTurns = 0;
      loopBlocked = undefined;
    });
    pi.on("turn_end", ((event: unknown) => {
      const { signature, call } = turnSignature((event as { message?: unknown })?.message);
      if (!signature) return;
      if (signature === lastTurnSignature) repeatedTurns += 1;
      else {
        lastTurnSignature = signature;
        repeatedTurns = 1;
        loopBlocked = undefined;
      }
      if (repeatedTurns < 3) return;
      if (call) loopBlocked = call;
      (pi as { sendMessage?: (message: unknown, options?: unknown) => unknown }).sendMessage?.(
        {
          customType: "pi-gui.loop-warning",
          display: false,
          content:
            "The last three assistant turns repeated the same text or tool call without new evidence. The repeated tool is blocked for the next step: treat the result as established and either take a different action, or report what blocks progress.",
        },
        { deliverAs: "steer" },
      );
    }) as never);
    pi.on("tool_result", (event, ctx) => {
      let syntax: string | undefined;
      if (!event.isError) {
        for (const [key, failure] of failures)
          if (
            failure.tool === event.toolName ||
            (["write", "edit"].includes(event.toolName) && !failure.infrastructure)
          )
            failures.delete(key);
      } else if (["bash", "powershell", "project_verify"].includes(event.toolName)) {
        const text = event.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
          .slice(0, 4000);
        // A path/read success is not evidence that a failed shell backend recovered.
        const clean = text.replace(/[\x00-\x1f]/g, "");
        const infrastructure =
          /wsl\.exe|no installed distributions|sandbox (?:is unavailable|could not start)|spawn .*ENOENT/i.test(
            clean,
          );
        const kind = shellFailureClass(clean, infrastructure);
        syntax = kind;
        const key = `${event.toolName}:${
          kind === "distinct" ? createHash("sha256").update(text).digest("hex") : kind
        }`;
        const prior = failures.get(key);
        failures.set(key, { count: (prior?.count ?? 0) + 1, infrastructure, tool: event.toolName });
        if (failures.size > 128) failures.delete(failures.keys().next().value!);
      }
      const input = event.input as { command?: unknown } | undefined;
      const command = typeof input?.command === "string" ? String(input.command) : "";
      const build =
        !event.isError &&
        ["bash", "powershell"].includes(event.toolName) &&
        isBuildCommand(command);
      const verificationRan =
        !event.isError &&
        ["bash", "powershell"].includes(event.toolName) &&
        runsVerificationCommand(command);
      // A successful build or check is progress; only repeated failing checks spend
      // the verification retry budget.
      if (build || verificationRan) intents.delete("verification run");
      if (["edit", "write"].includes(event.toolName) && !event.isError) {
        calls.clear();
        intents.clear();
      }
      const details = event.details as
        { piGuiWorkspace?: { changed?: boolean; fingerprint?: string } } | undefined;
      const state = details?.piGuiWorkspace;
      const confirmedChange = toolConfirmedSourceChange(event.details);
      const progress =
        !event.isError && (["edit", "write"].includes(event.toolName) || confirmedChange || build);
      recovery.result(ctx as never, event, { progress, ...(syntax ? { syntax } : {}) });
      // Mutations start a fresh content history; successful read-family results
      // either repeat known content (dither) or extend the history (research).
      if (confirmedChange || (["edit", "write"].includes(event.toolName) && !event.isError)) {
        repeatedReads = 0;
        readHistory = "";
      } else if (!event.isError && READ_FAMILY.has(event.toolName)) {
        const text = event.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
          .replace(/\s+/g, " ")
          .trim();
        if (text.length >= 40) {
          if (readHistory.includes(text)) repeatedReads += 1;
          else {
            repeatedReads = 0;
            readHistory = `${readHistory}\n${text}`.slice(-16000);
          }
        }
      }
      const signature =
        confirmedChange && state?.fingerprint
          ? `source:${state.fingerprint}`
          : createHash("sha256")
              .update(
                `${event.toolName}:${event.isError}:${JSON.stringify(event.content ?? []).slice(0, 4000)}`,
              )
              .digest("hex");
      const repeated = seenResults.has(signature);
      if (event.isError || repeated) stalledResults++;
      else {
        stalledResults = 0;
        seenResults.add(signature);
      }
      if (!event.isError) {
        sameSuccessResults = repeated ? sameSuccessResults + 1 : 0;
      }
      if (seenResults.size > 128) seenResults.delete(seenResults.values().next().value!);
    });
    pi.on("tool_call", (event, ctx) => {
      // Every guard returns through deny(): one counter, one threshold, one terminate.
      // The turn continues after a block so the model can try a different action.
      const deny = (reason: string) => {
        const verdict = recovery.block(
          ctx,
          reason,
          typeof event.toolCallId === "string" ? event.toolCallId : undefined,
        );
        const terminate = verdict.terminate;
        const text =
          verdict.needsUser && !terminate
            ? `${reason} Recovery budget exhausted: if evidence already proves the requested behavior is correct, deliver a verified no-op report with that evidence; otherwise call ask_user with the blocker and 2-3 concrete options; the same action stays blocked.`
            : reason;
        if (terminate && verdict.counted)
          ctx.ui?.notify(
            "Recovery budget exhausted. Report the blocker instead of retrying; the next message should be a decision.",
            "warning",
          );
        return {
          block: true,
          ...(terminate ? { terminate: true } : {}),
          reason: terminate
            ? `${text} Recovery stopped after repeated blocked actions: state what you learned and wait for the user's decision.`
            : text,
        };
      };
      if (
        [...failures.values()].some(
          (failure) => failure.tool === event.toolName && failure.count >= 3,
        )
      )
        return deny(
          "The same tool failure occurred three times. This tool is blocked for this run; changing command text does not repair its backend. Use another available tool or report the blocker.",
        );
      if (loopBlocked && event.toolName === loopBlocked.toolName) {
        if (JSON.stringify(event.input ?? {}) === loopBlocked.args)
          return deny(
            `The assistant already repeated this exact ${event.toolName} call three turns in a row with the same result. This tool call is blocked: treat its result as established, take a different action, or report the blocker.`,
          );
      }
      if (stalledResults >= 20)
        return deny(
          "No observable progress across 20 results. Report current evidence and list the unfinished task criteria explicitly, then wait for the user to continue.",
        );
      if (sameSuccessResults >= 3)
        return deny(
          "This exact tool result has already come back 3 times without any change. Treat it as established, take the next concrete action, or report the blocker and list the unfinished task criteria.",
        );
      if (repeatedReads >= 25)
        return deny(
          "Many consecutive reads re-delivered already seen content without progress. State what is done, list the unfinished task criteria explicitly, and wait for the user to continue.",
        );
      // Stash/test cycles: the model can alternate two successful commands (stash push/pop,
      // rerun the same failing spec) while every individual call looks new. Cap the intent,
      // not the exact text, and reset it only after a real edit.
      if (event.toolName === "bash" || event.toolName === "powershell") {
        const command =
          typeof (event.input as { command?: unknown }).command === "string"
            ? String((event.input as { command: string }).command)
            : "";
        if (masksTestExit(command)) {
          // The advice must not point at a rerun the verification limit would then block.
          const rerun =
            (intents.get("verification run") ?? 0) < VERIFICATION_LIMIT
              ? "Rerun the same test without `|` (the shell tool already caps output; use transcript_output for the full log), then fix the failure or report it as pre-existing."
              : "Do not rerun: this turn's verification budget is spent. Use the last recorded test output (transcript_output has the full log), then fix the failure or report it as pre-existing.";
          return deny(
            `A pipe after a test command hides its exit code: the pipeline reports success even when the spec fails. ${rerun}`,
          );
        }
        for (const intent of shellIntents(command)) {
          const count = (intents.get(intent) ?? 0) + 1;
          intents.set(intent, count);
          const limit = intent === "git stash push" ? 2 : VERIFICATION_LIMIT;
          if (count <= limit) continue;
          return deny(
            intent === "git stash push"
              ? `Creating stashes has been used ${count} times this turn without a successful code change. Stop stashing: pop the existing stash if you need those files, read the test failure, then fix the code or report it as pre-existing. A successful edit resets this limit.`
              : `This verification was run ${count} times this turn without a successful code change. Use the last failure output: fix the code or report the blocker instead of rerunning it unchanged. A successful edit resets this limit.`,
          );
        }
      }
      // Writes and patches may deliberately be retried after an intervening change.
      if (
        ![
          "bash",
          "powershell",
          "read",
          "grep",
          "find",
          "ls",
          "project_pointers",
          "project_verify",
        ].includes(event.toolName)
      )
        return;
      const key = JSON.stringify([event.toolName, event.input]);
      const count = (calls.get(key) ?? 0) + 1;
      calls.set(key, count);
      if (calls.size > 128) calls.delete(calls.keys().next().value!);
      if (count > 3)
        return deny(
          "Identical tool call already attempted three times this turn. Use its previous result or try a different approach.",
        );
    });
  };
}

/** Test/default entry point: each invocation gets its own tracker. */
export const limitRepeatedLocalTools: ExtensionFactory = (pi) =>
  createLocalToolGuards(new RecoveryTracker())(pi);
