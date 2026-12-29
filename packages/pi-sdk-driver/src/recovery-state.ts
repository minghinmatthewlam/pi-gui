import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { messageText } from "./session-supervisor-utils.js";

const ENTRY = "pi-gui.recovery.v1";
const MAX_TRIED = 4;
const NEEDS_USER_AT = 3;
const TERMINATE_AT = 5;

export type OutcomeClass =
  "assertion" | "build" | "stale-dist" | "permission" | "infra" | "cycle" | "unknown";

export type RecoveryPhase = "working" | "diagnosing" | "retrying" | "needs_user";

export interface RecoveryFailure {
  class: OutcomeClass;
  syntax?: string;
  summary: string;
  count: number;
  signature?: string;
}

export interface RecoveryState {
  readonly version: 1;
  taskId: string;
  phase: RecoveryPhase;
  failure?: RecoveryFailure;
  tried: string[];
  next?: string;
  updatedAt: string;
}

interface BranchEntry {
  readonly id?: string;
  readonly customType?: string;
  readonly data?: unknown;
  readonly message?: { readonly role?: string; readonly content?: unknown };
}

export interface RecoveryContext {
  readonly sessionManager?: { getBranch(): readonly unknown[] };
  readonly ui?: { notify?(text: string, tone?: string): void };
}

export interface RecoveryResultEvent {
  readonly toolName: string;
  readonly toolCallId?: string;
  readonly isError: boolean;
  readonly content?: unknown;
  readonly input?: unknown;
  readonly details?: unknown;
}

interface TurnEndLike {
  readonly toolResults: readonly { readonly toolName: string }[];
}

export interface FailureClassification {
  outcome: OutcomeClass;
  syntax?: string;
  summary: string;
  signature: string;
  directive: string;
}

function isState(value: unknown): value is RecoveryState {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    typeof record.taskId === "string" &&
    ["working", "diagnosing", "retrying", "needs_user"].includes(String(record.phase)) &&
    Array.isArray(record.tried) &&
    record.tried.every((item) => typeof item === "string")
  );
}

function compact(text: string, max = 180): string {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function resultText(event: RecoveryResultEvent): string {
  const content = event.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { type: "text"; text: string } =>
        !!part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => part.text)
    .join("\n")
    .replace(/[\x00-\x1f]/g, "")
    .slice(0, 4000);
}

/** Directives are what the model should do next; the guard blocks only the failed action. */
export function directiveFor(outcome: OutcomeClass, syntax?: string, attempt = 1): string {
  if (outcome === "permission")
    return "Do not retry. Use an allowed alternative path/tool, or call ask_user with the blocker and concrete options.";
  if (outcome === "infra")
    return "Switch the backend or environment (host_access, another shell, or the missing command), then retry once. If it is still unavailable, call ask_user.";
  if (outcome === "assertion")
    return "Read the failing assertion and stack, state one hypothesis, change the implementation, then rerun only this test. Do not rerun it unchanged.";
  if (outcome === "build")
    return "Read the first compiler error, fix that file, rebuild, then rerun the check. A successful build resets the retry budget.";
  if (outcome === "stale-dist")
    return "Rebuild the dependency whose dist is stale, then rerun the check.";
  if (outcome === "cycle")
    return attempt >= 2
      ? "The same kind of action is still blocked. Stop and re-examine the premise: state what is already established with evidence, name the assumption you cannot verify this way, and move to a different evidence source, tool or method. If that evidence already disproves the reported problem and no change is needed, deliver a verified no-op report and do not edit; otherwise call ask_user. Another variant of the blocked action stays blocked."
      : "Change the action class: inspect the previous result, edit the code, change the command form, or switch tools. Repeating the same intent is blocked.";
  if (syntax === "parse" || syntax === "unknown-parameter" || syntax === "regex")
    return "The command syntax is wrong. Fix the command once using the error text; do not change the implementation for a shell parse error.";
  if (syntax === "missing-path")
    return "List the known parent once and use the returned path; do not guess the same missing path again.";
  if (syntax === "unknown-command")
    return "The command or binary is unavailable. Use an installed alternative (node, host_access, or another tool), then retry once.";
  return "Read the failing output once, state one hypothesis, then take a different action: edit, switch tool, rebuild, or ask_user. If the evidence already proves the reported behavior is correct, deliver a verified no-op report instead of editing or asking.";
}

export function classifyOutcome(
  event: RecoveryResultEvent,
  syntax?: string,
): FailureClassification {
  const text = resultText(event);
  const clean = text.trim();
  let outcome: OutcomeClass = "unknown";
  if (
    /permission denied|access is denied|отказано в доступе|eperm|not permitted|requires approval|explicit user approval/i.test(
      clean,
    )
  )
    outcome = "permission";
  else if (
    syntax === "infrastructure" ||
    /sandbox (?:is unavailable|could not start)|wsl\.exe|no installed distributions|timed? ?out|etimedout|econnrefused|not recognized as the name of a cmdlet|not recognized as the name of a cmdlet|is not recognized as an internal or external command/i.test(
      clean,
    )
  )
    outcome = "infra";
  else if (
    /assertionerror|assertion failed|\bexpected\b.*\b(?:to|but)\b|✖|^\s*fail\b|test failed|spec failed|failed \(/im.test(
      clean,
    )
  )
    outcome = "assertion";
  else if (/error ts\d+|error\[e\d+\]|compilation failed|build failed|\btsc\b.*error/i.test(clean))
    outcome = "build";
  else if (
    /cannot find module .*dist|does not provide an export|is not exported|err_module_not_found/i.test(
      clean,
    )
  )
    outcome = "stale-dist";
  const summary = compact(clean.split(/\r?\n/).find((line) => line.trim()) ?? "tool failed");
  const signature = `${outcome}:${syntax ?? "none"}:${createHash("sha256")
    .update(summary.toLowerCase())
    .digest("hex")
    .slice(0, 12)}`;
  return {
    outcome,
    ...(syntax ? { syntax } : {}),
    summary,
    signature,
    directive: directiveFor(outcome, syntax),
  };
}

function latestUserId(ctx: RecoveryContext): string | undefined {
  const entries = (ctx.sessionManager?.getBranch() ?? []) as BranchEntry[];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.message?.role === "user" && typeof entry.id === "string") return entry.id;
  }
  return undefined;
}

function readStateFrom(ctx: RecoveryContext): RecoveryState | undefined {
  const entries = (ctx.sessionManager?.getBranch() ?? []) as BranchEntry[];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.customType === ENTRY && isState(entry.data)) return entry.data;
  }
  return undefined;
}

/** The current turn already asked the user; a fallback card would duplicate it. */
function askedUserInBranch(ctx: RecoveryContext): boolean {
  const entries = (ctx.sessionManager?.getBranch() ?? []) as Array<
    BranchEntry & {
      message?: {
        role?: string;
        content?: unknown;
      };
    }
  >;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const message = entries[index]?.message;
    if (!message) continue;
    if (message.role === "user") return false;
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    if (
      message.content.some((part) => {
        const call = part as { type?: unknown; name?: unknown } | null;
        return call?.type === "toolCall" && call?.name === "ask_user";
      })
    )
      return true;
  }
  return false;
}

const NO_OP_REPORT_PATTERN =
  /(?:\bno[- ]?op\b|no changes? (?:are )?(?:needed|required)|nothing (?:to change|needs? (?:to be )?changed)|already (?:fixed|correct|passes?)|not (?:needed|required) to (?:change|edit)|(?:баг|дефект|ошибк[аи])\s+(?:уже\s+)?(?:отсутствует|нет|исправлен)|изменения не (?:нужны|требуются)|правки не (?:нужны|требуются)|не требует(?:ся)? (?:изменений|правок)|уже (?:исправлен|корректн))/i;

function lastAssistantText(ctx: RecoveryContext): string {
  const entries = (ctx.sessionManager?.getBranch() ?? []) as BranchEntry[];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const message = entries[index]?.message;
    if (message?.role === "assistant") return messageText(message as Record<string, unknown>);
  }
  return "";
}

function isVerifiedNoOpReport(ctx: RecoveryContext): boolean {
  return NO_OP_REPORT_PATTERN.test(lastAssistantText(ctx));
}

function render(state: RecoveryState): string {
  const failure = state.failure
    ? `${state.failure.class}${state.failure.syntax ? `/${state.failure.syntax}` : ""}: ${state.failure.summary}`
    : "previous run needs recovery";
  const tried = state.tried.length ? ` Tried: ${state.tried.slice(-3).join(" → ")}.` : "";
  const next =
    state.phase === "needs_user"
      ? " Next: if the evidence already proves the reported behavior is correct, deliver a verified no-op report; otherwise call ask_user with the blocker and 2-3 concrete options, then wait."
      : state.next
        ? ` Next: ${state.next}`
        : "";
  return `Recovery ${state.phase}: ${failure}.${tried}${next}`.slice(0, 900);
}

function card(state: RecoveryState) {
  return {
    key: `recovery-${state.taskId}`,
    title: "Recovery",
    subtitle:
      state.phase === "needs_user"
        ? "Needs your decision"
        : state.phase === "retrying"
          ? "Blocked; trying another path"
          : state.phase === "diagnosing"
            ? "Diagnosing the failure"
            : "Working",
    tone: state.phase === "needs_user" ? "warning" : "neutral",
    rows: [
      ...(state.failure
        ? [
            {
              label: "Failure",
              value: `${state.failure.class}${state.failure.syntax ? ` / ${state.failure.syntax}` : ""}: ${state.failure.summary}`,
            },
          ]
        : [{ label: "Status", value: "No active failure" }]),
      ...state.tried.slice(-3).map((text, index) => ({
        label: `Tried ${index + 1}`,
        value: text,
      })),
      ...(state.next ? [{ label: "Next", value: state.next }] : []),
    ],
    actions: [],
  };
}

/**
 * One durable recovery state per session. `appendEntry` keeps it across reloads and draws the
 * UI card; it does not enter model context. `before_agent_start.message` injects a compact copy
 * only when the state changed, so repeated turns do not accumulate duplicate cards.
 */
export class RecoveryTracker {
  private pi: ExtensionAPI | undefined;
  private state: RecoveryState | undefined;
  private injected = "";
  private blockedStreak = 0;
  private blockedThisTurn = false;
  private sawTurnStart = false;
  private blockedCalls = new Set<string>();
  private ignoredCalls = new Set<string>();
  private askedUser = false;

  attach(pi: ExtensionAPI): void {
    if (this.pi) return;
    this.pi = pi;
    pi.on("before_agent_start", ((_event: unknown, ctx: unknown) =>
      this.beforeAgentStart(ctx as RecoveryContext)) as never);
    pi.on("turn_start", (() => {
      this.sawTurnStart = true;
      this.blockedThisTurn = false;
    }) as never);
    pi.on("tool_call", ((event: unknown) => {
      if ((event as { toolName?: unknown }).toolName === "ask_user") this.askedUser = true;
    }) as never);
    pi.on("turn_end", ((event: unknown, ctx: unknown) =>
      this.turnEnd(event as TurnEndLike, ctx as RecoveryContext)) as never);
  }

  /** Test/embedding hook for a new turn when the host does not emit `turn_start`. */
  nextTurn(): void {
    this.sawTurnStart = true;
    this.blockedThisTurn = false;
  }

  /** A one-time nudge, not a recovery failure: its result must not create a card. */
  ignore(toolCallId?: string): void {
    if (toolCallId) this.ignoredCalls.add(toolCallId);
  }

  block(
    ctx: RecoveryContext,
    reason: string,
    toolCallId?: string,
  ): { needsUser: boolean; terminate: boolean; counted: boolean } {
    if (toolCallId && this.blockedCalls.has(toolCallId))
      return {
        needsUser: this.blockedStreak >= NEEDS_USER_AT,
        terminate: this.blockedStreak >= TERMINATE_AT,
        counted: false,
      };
    if (toolCallId) this.blockedCalls.add(toolCallId);
    if (this.sawTurnStart && this.blockedThisTurn)
      return {
        needsUser: this.blockedStreak >= NEEDS_USER_AT,
        terminate: this.blockedStreak >= TERMINATE_AT,
        counted: false,
      };
    this.blockedThisTurn = true;
    this.blockedStreak += 1;
    const needsUser = this.blockedStreak >= NEEDS_USER_AT;
    const terminate = this.blockedStreak >= TERMINATE_AT;
    const state = this.ensure(ctx);
    const signature = `cycle:${createHash("sha256").update(reason).digest("hex").slice(0, 12)}`;
    this.record(
      state,
      "cycle",
      reason,
      directiveFor("cycle", undefined, this.blockedStreak),
      this.blockedStreak,
      needsUser,
      undefined,
      signature,
    );
    return { needsUser, terminate, counted: true };
  }

  result(
    ctx: RecoveryContext,
    event: RecoveryResultEvent,
    options: { readonly progress: boolean; readonly syntax?: string },
  ): void {
    const ignored =
      typeof event.toolCallId === "string" && this.ignoredCalls.delete(event.toolCallId);
    if (ignored) return;
    const blocked =
      typeof event.toolCallId === "string" && this.blockedCalls.delete(event.toolCallId);
    // A successful call is not progress by itself: a lookup that returns "not found" also
    // succeeds, and resetting here let a model alternate block/success forever without ever
    // reaching NEEDS_USER_AT (session 01a25608). Only real progress, a new user message or
    // clear() resets the streak.
    if (blocked) return;
    if (options.progress) {
      this.clear(ctx);
      return;
    }
    if (!event.isError) return;
    const classification = classifyOutcome(event, options.syntax);
    const state = this.ensure(ctx);
    if (state.phase === "needs_user") return;
    const same = state.failure?.signature === classification.signature;
    // A different failure signature means the model found new information, not another
    // retry of the same strategy: the retry budget starts fresh. A guard cycle is not a
    // strategy failure, so its result must not clear the block streak.
    if (state.failure && state.failure.class !== "cycle" && !same) this.blockedStreak = 0;
    this.record(
      state,
      classification.outcome,
      classification.summary,
      classification.directive,
      same ? (state.failure?.count ?? 0) + 1 : 1,
      false,
      classification.syntax,
      classification.signature,
    );
  }

  beforeAgentStart(ctx: RecoveryContext):
    | {
        message: {
          customType: string;
          content: string;
          display: boolean;
          details: RecoveryState;
        };
      }
    | undefined {
    // A new agent run is a new attempt: stale block streaks must not carry over.
    this.blockedStreak = 0;
    this.blockedThisTurn = false;
    this.blockedCalls.clear();
    this.ignoredCalls.clear();
    this.askedUser = false;
    if (!readStateFrom(ctx) && !this.state) return undefined;
    const state = this.ensure(ctx);
    if (state.phase === "working") return undefined;
    const version = JSON.stringify(state);
    if (version === this.injected) return undefined;
    this.injected = version;
    return {
      message: {
        customType: "pi-gui.recovery",
        content: render(state),
        display: false,
        details: state,
      },
    };
  }

  turnEnd(event: TurnEndLike, ctx: RecoveryContext): void {
    const existing = readStateFrom(ctx) ?? this.state;
    if (!existing || existing.phase !== "needs_user") {
      this.askedUser = false;
      return;
    }
    const state = this.ensure(ctx);
    if (state.phase !== "needs_user") {
      this.askedUser = false;
      return;
    }
    if (isVerifiedNoOpReport(ctx)) {
      this.askedUser = false;
      return;
    }
    if (
      this.askedUser ||
      askedUserInBranch(ctx) ||
      event.toolResults.some((result) => result.toolName === "ask_user")
    ) {
      this.askedUser = false;
      return;
    }
    this.pi?.appendEntry("pi-gui.card", {
      ...card(state),
      title: "Recovery needs input",
      subtitle: "Ask the user with ask_user",
    });
    ctx.ui?.notify?.(
      "Recovery needs a decision: call ask_user with the blocker and concrete options.",
      "warning",
    );
    this.askedUser = false;
  }

  private ensure(ctx: RecoveryContext): RecoveryState {
    const durable = readStateFrom(ctx);
    const taskId = latestUserId(ctx) ?? durable?.taskId ?? this.state?.taskId ?? "task";
    const base = durable ?? this.state;
    if (!base || base.taskId !== taskId) {
      // A new task is not a recovery event. Inheriting `tried` from the previous task
      // attributed its dead ends to this one (session 01a26f09: a checkpoint-guard message
      // from 11:01 was replayed into every later task id). Persist the new task with an empty
      // list so the durable state matches the in-memory one.
      this.state = {
        version: 1,
        taskId,
        phase: "working",
        tried: [],
        updatedAt: new Date().toISOString(),
      };
      this.save();
      return this.state;
    }
    this.state = base;
    return base;
  }

  private record(
    state: RecoveryState,
    outcome: OutcomeClass,
    summary: string,
    directive: string,
    count: number,
    needsUser: boolean,
    syntax?: string,
    signature?: string,
  ): void {
    const value = compact(summary);
    const tried =
      state.tried.at(-1) === value ? state.tried : [...state.tried, value].slice(-MAX_TRIED);
    this.state = {
      ...state,
      phase: needsUser ? "needs_user" : outcome === "cycle" ? "retrying" : "diagnosing",
      failure: {
        class: outcome,
        ...(syntax ? { syntax } : {}),
        ...(signature ? { signature } : {}),
        summary: value,
        count,
      },
      tried,
      next: directive,
      updatedAt: new Date().toISOString(),
    };
    this.save();
  }

  private clear(ctx: RecoveryContext): void {
    if (!readStateFrom(ctx) && !this.state) return;
    const state = this.ensure(ctx);
    this.blockedStreak = 0;
    this.state = {
      version: 1,
      taskId: state.taskId,
      phase: "working",
      tried: [],
      updatedAt: new Date().toISOString(),
    };
    this.save();
    this.pi?.appendEntry("pi-gui.card", card(this.state));
  }

  private save(): void {
    if (!this.state || !this.pi) return;
    this.pi.appendEntry(ENTRY, this.state);
    // A bare working state is not a recovery event; showing it on the first block
    // would flash an extra "Working" card before the real failure card.
    if (this.state.failure || this.state.phase === "needs_user")
      this.pi.appendEntry("pi-gui.card", card(this.state));
  }
}
