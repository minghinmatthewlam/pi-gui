import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { updateTaskReadiness } from "./task-readiness.js";
import { randomUUID } from "node:crypto";
import { toolConfirmedSourceChange } from "./tool-result-freshness.js";
import { isVerificationCommand } from "./verification-ledger.js";

const ENTRY = "pi-gui.goal.v1";
const READINESS_ENTRY = "pi-gui.readiness.v1";
/** Consecutive finished turns without a change or a check: a re-read file and the same
 * report again are not progress. */
const NO_PROGRESS_LIMIT = 3;
/** Finished turns one goal may be continued on its own; /goal resume starts a fresh count. */
const MAX_CONTINUATIONS = 10;
const MAX_GOAL_TIME_MINUTES = 24 * 60;
const TIMER_ROW = "Timer remaining";
const GOAL_TIME_UP_CUSTOM_TYPE = "pi-gui.goal-time-up";
const GOAL_TIME_UP_MESSAGE =
  "Time is up. Stop working now: do not start new steps or tools. Summarize what is done, what remains, and any blockers for the user.";
type PauseKind = "user" | "interrupted" | "reopened" | "timeout";
interface Goal {
  id: string;
  version: 1;
  objective: string;
  status: "active" | "paused" | "blocked" | "complete";
  reason?: string;
  pauseKind?: PauseKind;
  waitingForAnswer?: boolean;
  timeLimitMs?: number;
  timeRemainingMs?: number;
  timerFinalTurn?: boolean;
}
const PAUSE_KINDS = ["user", "interrupted", "reopened", "timeout"] as const;

type ParsedGoalTime = { readonly budgetMs: number } | { readonly error: string };

/** Parse a leading numeric `/goal` token as HH.MM; `0.5` means 50 minutes, `0.05` means 5. */
function parseGoalTimeToken(token: string): ParsedGoalTime | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(token)) return undefined;
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(token);
  if (!match) {
    return {
      error: "Use the time format HH.MM from 0.01 to 24.00, for example /goal 24 <task>.",
    };
  }
  const hours = Number(match[1] ?? 0);
  const minutes = match[2] === undefined ? 0 : Number(match[2].padEnd(2, "0"));
  const totalMinutes = hours * 60 + minutes;
  if (minutes >= 60 || totalMinutes < 1 || totalMinutes > MAX_GOAL_TIME_MINUTES) {
    return {
      error:
        "Use a goal time from 0.01 to 24.00 in HH.MM format (minutes 00–59, minimum 1 minute), for example /goal 0.5 <task>.",
    };
  }
  return { budgetMs: totalMinutes * 60_000 };
}
const INTERRUPTED_PAUSE = /^Run (?:interrupted|stopped or failed)/i;
function isInterruptedPause(goal: Goal): boolean {
  return (
    goal.status === "paused" &&
    (goal.pauseKind === "interrupted" ||
      (goal.pauseKind === undefined && INTERRUPTED_PAUSE.test(goal.reason ?? "")))
  );
}
function currentGoal(ctx: ExtensionContext): Goal | undefined {
  for (const entry of [...ctx.sessionManager.getBranch()].reverse()) {
    if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
    const data = entry.data as Partial<Goal> | undefined;
    if (
      data?.version === 1 &&
      typeof data.id === "string" &&
      typeof data.objective === "string" &&
      (data.status === "active" ||
        data.status === "paused" ||
        data.status === "blocked" ||
        data.status === "complete")
    ) {
      const timeLimitMs =
        typeof data.timeLimitMs === "number" &&
        Number.isFinite(data.timeLimitMs) &&
        data.timeLimitMs > 0
          ? Math.min(data.timeLimitMs, MAX_GOAL_TIME_MINUTES * 60_000)
          : undefined;
      const timeRemainingMs =
        timeLimitMs === undefined
          ? undefined
          : typeof data.timeRemainingMs === "number" && Number.isFinite(data.timeRemainingMs)
            ? Math.min(Math.max(0, data.timeRemainingMs), timeLimitMs)
            : timeLimitMs;
      return {
        version: 1,
        id: data.id,
        objective: data.objective.slice(0, 8000),
        status: data.status,
        ...(typeof data.reason === "string" ? { reason: data.reason.slice(0, 600) } : {}),
        ...(typeof data.pauseKind === "string" &&
        (PAUSE_KINDS as readonly string[]).includes(data.pauseKind)
          ? { pauseKind: data.pauseKind as PauseKind }
          : {}),
        ...(data.waitingForAnswer === true ? { waitingForAnswer: true } : {}),
        ...(timeLimitMs !== undefined && timeRemainingMs !== undefined
          ? { timeLimitMs, timeRemainingMs }
          : {}),
        ...(data.timerFinalTurn === true ? { timerFinalTurn: true } : {}),
      };
    }
  }
  return undefined;
}

/** Work that can move a goal forward: a change to the workspace, or a check of it. */
function isProgress(event: {
  toolName: string;
  isError: boolean;
  input?: unknown;
  details?: unknown;
}): boolean {
  if (event.isError) return false;
  if (["edit", "write", "apply_patch", "project_verify"].includes(event.toolName)) return true;
  if (event.toolName === "bash" || event.toolName === "powershell") {
    const command = (event.input as { command?: unknown } | undefined)?.command;
    const checked = typeof command === "string" && isVerificationCommand(command);
    return checked || toolConfirmedSourceChange(event.details);
  }
  return toolConfirmedSourceChange(event.details);
}

/** Goal state lives in native Pi entries; only an explicit goal enables continuations. */
export const goalExtension: ExtensionFactory = (pi) => {
  let noProgress = 0;
  let continuations = 0;
  let addedChecklist = false;
  let timerSegment: { goalId: string; startedAt: number } | undefined;
  let inRun = false;
  let deferredDeactivation = false;
  const removeGoalTools = () => {
    const tools = pi.getActiveTools();
    const next = tools.filter(
      (name) => name !== "goal_status" && !(addedChecklist && name === "task_checklist"),
    );
    if (next.length !== tools.length) pi.setActiveTools(next);
    addedChecklist = false;
  };
  const configureTools = (active: boolean) => {
    if (!active) {
      // The model can finish a goal and keep calling tools in the same run. Removing schemas
      // mid-run rewrites the cached prompt prefix before the model has stopped, so drop them
      // when the run ends instead.
      if (inRun) deferredDeactivation = true;
      else removeGoalTools();
      return;
    }
    deferredDeactivation = false;
    const tools = pi.getActiveTools();
    addedChecklist ||= !tools.includes("task_checklist");
    const next = [...new Set([...tools, "goal_status", "task_checklist"])];
    if (next.length !== tools.length || next.some((name, index) => name !== tools[index]))
      pi.setActiveTools(next);
  };
  const timerRemaining = (goal: Goal): number | undefined => {
    if (goal.timeLimitMs === undefined) return undefined;
    const base = goal.timeRemainingMs ?? goal.timeLimitMs;
    if (!timerSegment || timerSegment.goalId !== goal.id) return Math.max(0, base);
    return Math.max(0, base - Math.max(0, Date.now() - timerSegment.startedAt));
  };
  const settleTimer = (goal: Goal): Goal => {
    if (goal.timeLimitMs === undefined) return goal;
    const remainingMs = timerRemaining(goal) ?? goal.timeLimitMs;
    if (goal.status === "active") {
      timerSegment = { goalId: goal.id, startedAt: Date.now() };
    } else if (timerSegment?.goalId === goal.id) {
      timerSegment = undefined;
    }
    return { ...goal, timeRemainingMs: remainingMs };
  };
  const save = (input: Goal) => {
    const goal = settleTimer(input);
    configureTools(goal.status === "active");
    pi.appendEntry(ENTRY, goal);
    pi.appendEntry("pi-gui.card", {
      key: "pi-gui.goal",
      title: "Goal",
      subtitle: goal.status,
      tone:
        goal.status === "complete" ? "success" : goal.status === "blocked" ? "warning" : "neutral",
      rows: [
        { label: "Objective", value: goal.objective },
        ...(goal.reason ? [{ label: "Reason", value: goal.reason }] : []),
        ...(goal.timeLimitMs !== undefined
          ? [
              {
                label: TIMER_ROW,
                value: String(Math.max(0, goal.timeRemainingMs ?? goal.timeLimitMs)),
              },
            ]
          : []),
      ],
    });
  };
  pi.registerCommand("goal", {
    description:
      "Work toward a verified goal. /goal <task>, /goal <HH.MM> <task>, resume, pause, complete, or status",
    async handler(args, ctx) {
      const input = args.trim();
      if (input.length > 8000) {
        ctx.ui.notify(
          "Goal is too long (maximum 8000 characters). Shorten it without losing requirements.",
          "error",
        );
        return;
      }
      const prior = currentGoal(ctx);
      if (!input || input === "status") {
        if (prior) save(prior);
        else ctx.ui.notify("Use /goal <task> to start a goal.", "info");
        return;
      }
      if (input === "pause" || input === "stop") {
        if (prior)
          save({ ...prior, status: "paused", reason: "Paused by user", pauseKind: "user" });
        ctx.abort();
        return;
      }
      if (input === "complete") {
        if (!prior || prior.status === "complete") {
          ctx.ui.notify("There is no unfinished goal to complete.", "info");
          return;
        }
        save({
          version: 1,
          id: prior.id,
          objective: prior.objective,
          status: "complete",
          reason: "Completed by user",
        });
        ctx.abort();
        return;
      }
      if (input === "resume" && (!prior || prior.status === "complete")) {
        ctx.ui.notify("There is no unfinished goal to resume.", "info");
        return;
      }
      if (
        input === "resume" &&
        prior?.timeLimitMs !== undefined &&
        (prior.timeRemainingMs ?? 0) <= 0
      ) {
        ctx.ui.notify(
          "Goal time limit is exhausted. Start a new /goal <hours> <task> to set a new timer.",
          "info",
        );
        return;
      }
      let objective: string;
      let timer: { timeLimitMs: number; timeRemainingMs: number } | undefined;
      if (input === "resume") {
        objective = prior!.objective;
        if (prior!.timeLimitMs !== undefined) {
          timer = {
            timeLimitMs: prior!.timeLimitMs,
            timeRemainingMs: prior!.timeRemainingMs ?? prior!.timeLimitMs,
          };
        }
      } else {
        const space = input.search(/\s/);
        const first = space === -1 ? input : input.slice(0, space);
        const rest = space === -1 ? "" : input.slice(space + 1).trim();
        const parsed = parseGoalTimeToken(first);
        if (parsed && "error" in parsed) {
          ctx.ui.notify(parsed.error, "error");
          return;
        }
        if (parsed) {
          if (!rest) {
            ctx.ui.notify("Add a task after the hours, for example /goal 24 <task>.", "error");
            return;
          }
          objective = rest;
          timer = { timeLimitMs: parsed.budgetMs, timeRemainingMs: parsed.budgetMs };
        } else {
          objective = input;
        }
      }
      noProgress = 0;
      continuations = 0;
      save({
        version: 1,
        id: input === "resume" ? prior!.id : randomUUID(),
        objective,
        status: "active",
        ...(timer ? timer : {}),
      });
      pi.sendUserMessage(
        `Goal: ${objective}\nContinue until the requested result is verified. Record all acceptance criteria with task_checklist; use goal_status to complete or report a concrete external blocker. Preserve the user's restrictions.${
          timer
            ? " A timer is active: keep working and making concrete improvements until it reaches 00:00; do not call goal_status complete while time remains."
            : ""
        }`,
        { deliverAs: "followUp" },
      );
    },
  });
  pi.registerTool({
    name: "goal_status",
    label: "Goal status",
    description:
      "Update an explicitly started /goal. Complete only after task_checklist covers the whole goal with fresh evidence; a timed goal stays active until its timer reaches 00:00. blocked requires a concrete external dependency or decision. Progress does not itself prove completion.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["progress", "complete", "blocked"] },
        reason: {
          type: "string",
          maxLength: 600,
          description:
            "At most 600 characters; summarize the outcome and put the detailed report in the final answer.",
        },
      },
      required: ["action"],
    },
    async execute(_id, args, _signal, _update, ctx) {
      const goal = currentGoal(ctx);
      const params: Record<string, unknown> = args;
      const failure = (text: string) => ({
        details: {},
        isError: true,
        content: [{ type: "text" as const, text }],
      });
      const action = params.action;
      const reason = typeof params.reason === "string" ? params.reason : undefined;
      if (typeof action !== "string" || !["progress", "complete", "blocked"].includes(action))
        return failure("Invalid goal action.");
      if (!goal || goal.status !== "active")
        return failure("No active goal. Only the user can start or resume it with /goal.");
      if (action === "complete") {
        if (goal.timeLimitMs !== undefined && (timerRemaining(goal) ?? 0) > 0)
          return failure(
            "The goal timer is still running. Keep working on concrete improvements until it reaches 00:00; do not call goal_status complete while time remains.",
          );
        try {
          const branch = ctx.sessionManager.getBranch();
          const start = branch.findIndex(
            (entry) =>
              entry.type === "custom" &&
              entry.customType === ENTRY &&
              (entry.data as Partial<Goal> | undefined)?.id === goal.id,
          );
          const readiness = updateTaskReadiness(branch, { resume: true });
          // The readiness snapshot can carry the taskId of an earlier request when
          // resume keeps the criteria through a new user/goal turn. What proves the
          // goal is that the snapshot itself was recorded after the goal started.
          const readinessIndex = branch.reduce(
            (found, entry, index) =>
              entry.type === "custom" && entry.customType === READINESS_ENTRY ? index : found,
            -1,
          );
          if (start < 0 || readinessIndex <= start)
            return failure(
              "These criteria belong to an earlier task. Record acceptance criteria for this goal first.",
            );
          if (
            !readiness.criteria.length ||
            readiness.criteria.some(
              (row) => row.status !== "verified" && row.status !== "not_applicable",
            )
          ) {
            if (!readiness.criteria.length)
              return failure(
                "Goal is not verified: record acceptance criteria and fresh check evidence with task_checklist first.",
              );
            const incomplete = readiness.criteria.filter(
              (row) => row.status !== "verified" && row.status !== "not_applicable",
            );
            const blocked = incomplete
              .filter((row) => row.status === "blocked")
              .map((row) => row.id);
            const pending = incomplete
              .filter((row) => row.status === "pending")
              .map((row) => row.id);
            return failure(
              `Goal is not verified: every criterion must be verified or not_applicable.${
                blocked.length
                  ? ` Blocked criteria cannot close a goal (${blocked.join(", ")}): mark a criterion that no command can prove not_applicable with a reason, remove it with a reason, or call goal_status blocked with the concrete decision needed.`
                  : ""
              }${
                pending.length
                  ? ` Pending criteria: ${pending.join(", ")} — after a successful standalone check, mark them verified with evidence "latest" (or the exact call ID), or update the checklist.`
                  : ""
              }`,
            );
          }
          const changed = branch
            .slice(start + 1)
            .some(
              (entry) =>
                entry.type === "message" &&
                entry.message.role === "toolResult" &&
                !entry.message.isError &&
                (["edit", "write", "apply_patch"].includes(entry.message.toolName) ||
                  toolConfirmedSourceChange(entry.message.details)),
            );
          if (changed && !readiness.criteria.some((row) => row.status === "verified"))
            return failure(
              "Files changed during this goal. At least one successful applicable verification is required; all criteria cannot be not_applicable.",
            );
        } catch {
          return failure("Goal is not verified: record task_checklist and check evidence first.");
        }
        save({ ...goal, status: "complete", ...(reason ? { reason: reason } : {}) });
      } else if (action === "blocked") {
        if (!reason?.trim())
          return failure("Name the concrete blocker and required user decision.");
        save({ ...goal, status: "blocked", reason: reason.trim() });
      } else {
        save({ ...goal, ...(reason ? { reason: reason } : {}) });
      }
      return {
        details: {},
        content: [
          {
            type: "text" as const,
            text:
              action === "progress"
                ? "Progress recorded. Continue the goal."
                : `Goal ${action}. Give the user a factual final report.`,
          },
        ],
      };
    },
  });
  pi.on("session_start", (_event, ctx) => {
    timerSegment = undefined;
    const goal = currentGoal(ctx);
    // A blocked goal is already waiting on a concrete user decision. Keep that
    // status (and its reason) instead of rewriting it to paused on reopen; a
    // question-blocked goal still needs the normal resume path.
    if (
      goal &&
      (goal.status === "active" || (goal.status === "blocked" && goal.waitingForAnswer === true))
    )
      save({
        ...goal,
        status: "paused",
        pauseKind: "reopened",
        reason: `Session reopened; use /goal resume. ${goal.reason ?? ""}`.slice(0, 600),
      });
  });
  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType !== "custom") {
      noProgress = 0;
      continuations = 0;
    }
    let goal = currentGoal(ctx);
    // A new user turn is user authorization to continue an automatically interrupted run.
    // An explicit /goal pause and a reopened session still require /goal resume.
    if (event.messageType === "user" && goal && isInterruptedPause(goal)) {
      goal = { ...goal, status: "active" };
      delete goal.reason;
      delete goal.pauseKind;
      save(goal);
    }
    if (event.messageType !== "custom" && goal?.status === "blocked" && goal.waitingForAnswer) {
      goal = { ...goal, status: "active", waitingForAnswer: false };
      delete goal.reason;
      save(goal);
    }
    configureTools(goal?.status === "active");
    if (goal?.status === "active")
      event.systemPromptOptions.appendSystemPrompt += `\nActive user goal: ${goal.objective}\nContinue the authorized work until verified.${
        goal.timeLimitMs !== undefined
          ? " A timer is active: keep polishing and making concrete improvements until it reaches 00:00; do not call goal_status complete while time remains."
          : ""
      } Keep task_checklist aligned with all user requirements. Use goal_status complete only with evidence${goal.timeLimitMs !== undefined ? " and an expired timer" : ""}, or blocked for a concrete user decision. Never bypass Stop, approvals, or denied tools.`;
  });
  pi.on("tool_call", (_event, ctx) => {
    const goal = currentGoal(ctx);
    if (goal?.status !== "active" || goal.timeLimitMs === undefined) return;
    if ((timerRemaining(goal) ?? 0) > 0) return;
    if (goal.timerFinalTurn)
      return {
        block: true,
        reason:
          "Time is up. Do not start new steps or tools; summarize what is done, what remains, and any blockers for the user.",
      };
    return {
      block: true,
      reason:
        "Goal time limit reached. Do not start new steps or tools; finish the current step and summarize what is done, what remains, and any blockers for the user.",
    };
  });
  pi.on("tool_result", (event, ctx) => {
    if (event.toolName === "ask_user" && !event.isError) {
      const goal = currentGoal(ctx);
      if (goal?.status === "active")
        save({
          ...goal,
          status: "blocked",
          waitingForAnswer: true,
          reason: "Waiting for the user's answer. The next user turn can continue this goal.",
        });
      return;
    }
    if (isProgress(event)) noProgress = 0;
  });
  pi.on("agent_before_settle", (event, ctx) => {
    const goal = currentGoal(ctx);
    if (goal?.status !== "active") return;
    if (event.outcome !== "completed") {
      save({
        ...goal,
        status: "paused",
        pauseKind: "interrupted",
        reason: "Run stopped or failed; use /goal resume",
      });
      return;
    }
    const remainingMs = timerRemaining(goal);
    if (goal.timeLimitMs !== undefined && (remainingMs ?? 0) <= 0) {
      if (goal.timerFinalTurn || !ctx.model) {
        save({
          ...goal,
          status: "paused",
          pauseKind: "timeout",
          reason: "Time limit reached",
        });
        return;
      }
      save({ ...goal, status: "active", timeRemainingMs: 0, timerFinalTurn: true });
      return {
        continue: true,
        entries: [
          {
            type: "custom_message" as const,
            customType: GOAL_TIME_UP_CUSTOM_TYPE,
            display: true,
            content: GOAL_TIME_UP_MESSAGE,
          },
        ],
      };
    }
    if (!ctx.model) return;
    const timed = goal.timeLimitMs !== undefined;
    if (!timed) {
      noProgress++;
      if (noProgress >= NO_PROGRESS_LIMIT) {
        save({
          ...goal,
          status: "blocked",
          reason:
            "No change or check after three continuations. Review the blocker before resuming.",
        });
        return;
      }
      if (continuations >= MAX_CONTINUATIONS) {
        save({
          ...goal,
          status: "blocked",
          reason: `Continuation limit (${MAX_CONTINUATIONS}) reached with the goal unfinished. Review the result; /goal resume continues with a fresh limit.`,
        });
        return;
      }
    }
    continuations++;
    return {
      continue: true,
      entries: [
        {
          type: "custom_message" as const,
          customType: "pi-gui.goal-continuation",
          display: true,
          content: `Goal remains active: ${goal.objective}. ${
            timed
              ? "A timer is still running. Continue polishing and completing the next unfinished requirement with concrete improvements; verify each result and do not call goal_status complete while time remains."
              : 'Continue the next unfinished requirement, verify the result, mark task_checklist criteria verified with evidence "latest" or the check call ID, then call goal_status complete.'
          } If an external dependency prevents progress, call goal_status blocked with the specific decision needed. Do not merely repeat a completion claim or redo successful work.`,
        },
      ],
    };
  });
  pi.on("agent_start", () => {
    inRun = true;
  });
  pi.on("agent_end", () => {
    inRun = false;
    if (deferredDeactivation) {
      deferredDeactivation = false;
      removeGoalTools();
    }
  });
  pi.on("agent_settled", (event, ctx) => {
    const goal = currentGoal(ctx);
    if (event.aborted && goal?.status === "active")
      save({
        ...goal,
        status: "paused",
        pauseKind: "interrupted",
        reason: "Run interrupted; use /goal resume",
      });
  });
  pi.on("session_shutdown", (_event, ctx) => {
    const goal = currentGoal(ctx);
    if (goal?.status === "active") {
      save(goal);
      timerSegment = undefined;
    }
  });
};
