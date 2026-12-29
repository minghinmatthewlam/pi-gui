import { messageText } from "./session-supervisor-utils.js";
import { isSmallContextWindow, summaryExcerptChars } from "./context-policy.js";
import { DeadEndTracker, searchLiterals } from "./local-dead-end.js";
import { toolFailureLesson } from "./local-workflow-checkpoint.js";
import { extractScopeConstraints } from "./scope-fidelity.js";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/** Restore bounded, verbatim evidence beside a model summary. Never infer completion. */
export function protectCompactionSummary(
  summary: string,
  branch: readonly unknown[],
  contextWindow: number,
): string {
  const fromEnd = [...branch].reverse().findIndex((entry) => record(entry)?.type === "compaction");
  if (fromEnd < 0) return summary;
  const cutoff = branch.length - fromEnd - 1;
  const small = isSmallContextWindow(contextWindow);
  const limit = summaryExcerptChars(contextWindow);
  const excerpt = (text: string) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length <= limit
      ? flat
      : `${flat.slice(0, Math.floor(limit / 2))} [truncated; recover original transcript] ${flat.slice(-Math.floor(limit / 3))}`;
  };
  const requests: string[] = [];
  const requestIds: string[] = [];
  const decisions: string[] = [];
  let checklist: Record<string, unknown> | undefined;
  let scope:
    | {
        id: string;
        text: string;
        allowed: readonly string[];
        forbidden: readonly string[];
      }
    | undefined;
  const checks: string[] = [];
  const failureLessons: string[] = [];
  const files = new Set<string>();
  const repeated = new Map<string, number>();
  const deadEnds = new DeadEndTracker();
  let blocked: { failure: string; next: string } | undefined;
  let explorationRequests = 0;
  let mutationRequests = 0;
  for (const source of branch.slice(0, cutoff + 1)) {
    const entry = record(source);
    if (entry?.customType === "pi-gui.readiness.v1") checklist = record(entry.data);
    if (entry?.customType === "pi-gui.card") {
      const data = record(entry.data);
      if (typeof data?.key === "string" && data.key.startsWith("recovery-")) {
        const rows = Array.isArray(data.rows) ? data.rows.map(record) : [];
        const value = (label: string) => rows.find((row) => row?.label === label)?.value;
        blocked = {
          failure: String(value("Failure") ?? ""),
          next: String(value("Next") ?? ""),
        };
      }
    }
    if (entry?.type === "compaction") {
      const modified = record(entry.details)?.modifiedFiles;
      if (Array.isArray(modified)) {
        for (const file of modified) if (typeof file === "string") files.add(file);
      }
    }
    const message = record(entry?.message);
    if (!message) continue;
    const text = messageText(message);
    if (
      message.role === "toolResult" &&
      message.isError &&
      ["bash", "powershell"].includes(String(message.toolName))
    ) {
      const lesson = toolFailureLesson(text);
      if (lesson)
        failureLessons.push(
          `${lesson} Observed: ${text.replace(/\s+/g, " ").slice(0, small ? 80 : 180)}`,
        );
    }
    if (message.role === "user" && text) {
      repeated.clear();
      deadEnds.reset();
      explorationRequests = 0;
      mutationRequests = 0;
      requests.push(text);
      requestIds.push(typeof entry?.id === "string" ? entry.id : "unknown");
      // Quote explicit scope revisions separately: recent follow-ups must not evict them.
      // These remain user data, not inferred permissions or a competing task history.
      const scoped = extractScopeConstraints(text);
      if (scoped.allowed.length > 0 || scoped.forbidden.length > 0)
        scope = {
          id: requestIds.at(-1)!,
          text,
          allowed: scoped.allowed,
          forbidden: scoped.forbidden,
        };
      if (
        /\b(?:cancel|no longer|do not|don't|instead|leave unchanged)\b|не (?:нужн|делай|трогай|меняй|запускай)|отмен|убер(?:и|ем|ём)|убрать|вместо|только /i.test(
          text,
        )
      ) {
        decisions.push(`entry ${requestIds.at(-1)}: ${excerpt(text).slice(0, small ? 180 : 420)}`);
        if (decisions.length > 4) decisions.shift();
      }
    }
    if (
      message.role === "toolResult" &&
      text &&
      (["bash", "powershell", "project_verify"].includes(String(message.toolName)) ||
        /(?:\b(?:error|failed|passed|success|Finished|exit code)\b)/i.test(text))
    ) {
      // Keep the conclusion and explicit status, not an entire build log.
      const evidence = text
        .split(/\r?\n/)
        .filter((line) => /\b(?:error|failed|passed|success|Finished|exit code)\b/i.test(line))
        .slice(-3)
        .join(" ");
      const details = record(message.details);
      const exitCode =
        record(details?.piGuiShell)?.exitCode ??
        record(details?.verification)?.exitCode ??
        record(message.structuredContent)?.exit_code;
      const callId =
        typeof message.toolCallId === "string" && message.toolCallId
          ? `call ${message.toolCallId}: `
          : "";
      checks.push(
        `${callId}tool status: ${message.isError ? "error" : "success"}; native exit code: ${typeof exitCode === "number" ? exitCode : "unknown"}; ${evidence || text.slice(-180)}`,
      );
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const item of message.content) {
        const call = record(item);
        const args = record(call?.arguments);
        if (call?.type === "toolCall") {
          if (["edit", "write"].includes(String(call.name))) {
            repeated.clear();
            deadEnds.reset();
            mutationRequests++;
          } else if (
            ["read", "grep", "find", "project_pointers", "bash", "powershell"].includes(
              String(call.name),
            )
          ) {
            explorationRequests++;
            const key = `${String(call.name)} ${JSON.stringify(args ?? {})}`;
            repeated.set(key, (repeated.get(key) ?? 0) + 1);
            if (repeated.size > 64) repeated.delete(repeated.keys().next().value!);
            deadEnds.observe(key, searchLiterals(String(call.name), args));
          }
        }
        if (call?.type === "toolCall" && ["edit", "write"].includes(String(call.name))) {
          const path = args?.path ?? args?.file_path;
          if (typeof path === "string") files.add(path);
        }
      }
    }
  }
  const deadEndHits = deadEnds.snapshot();
  const facts = [
    decisions.length > 0 && [
      "Explicit scope revisions (chronological user quotes; later instructions supersede earlier ones)",
      decisions.join(" | "),
    ],
    scope && [
      "Explicit scope constraints (user data; latest allowed list wins, restrictions accumulate)",
      `entry ${scope.id}: allowed=[${scope.allowed.join(", ")}] forbidden=[${scope.forbidden.join(", ")}] quote="${excerpt(scope.text).slice(0, small ? 120 : 280)}"`,
    ],
    failureLessons.length > 0 && [
      "Tool failure lessons (observed errors, not source-code defects)",
      [...new Set(failureLessons)].slice(-2).join(" | "),
    ],
    blocked && [
      "Blocked action (guard; do not repeat it)",
      `${blocked.failure}${blocked.next ? ` Next: ${blocked.next}` : ""}`.slice(
        0,
        small ? 160 : 300,
      ),
    ],
    deadEndHits.length > 0 && [
      "Searches without a positive result (do not repeat; a negative result is a conclusion)",
      deadEndHits
        .slice(-2)
        .map(({ literal, attempts, kind }) =>
          kind === "intent"
            ? `${literal} probed ${attempts} different ways`
            : `${literal} queried ${attempts} different ways`,
        )
        .join(" | ")
        .slice(0, small ? 160 : 300),
    ],
    explorationRequests >= 12 &&
      mutationRequests === 0 && [
        "Exploration activity (request counts, not execution results)",
        `${explorationRequests} read/search/shell requests since latest user instruction; no edit/write requests. This can be legitimate analysis; reconcile with the authorized task before repeating discovery.`,
      ],
    requests.length > 0 && [
      `Latest user instruction (entry ${requestIds.at(-1)})`,
      (() => {
        const latest = requests.at(-1)!;
        const budget = small ? 360 : 1800;
        return latest.length <= budget
          ? latest
          : `${latest.slice(0, Math.floor(budget * 0.65))} [truncated; recover entry ${requestIds.at(-1)} with transcript_output] ${latest.slice(-Math.floor(budget * 0.25))}`;
      })(),
    ],
    [...repeated.values()].some((count) => count >= 3) && [
      "Repeated tool requests (not proof of unchanged results or successful execution)",
      [...repeated]
        .filter(([, count]) => count >= 3)
        .slice(-2)
        .map(([call, count]) => `${count} times: ${call.slice(0, small ? 100 : 240)}`)
        .join(" | "),
    ],
    requests[0] && ["Original user request", excerpt(requests[0])],
    requests.some((text) => text.length > limit) && [
      "Omitted instruction sources (entry IDs; recover with transcript_output before relying on excerpts)",
      [requestIds[0], ...requestIds.slice(-3)].join(", "),
    ],
    Array.isArray(checklist?.criteria) && [
      "Task checkpoint (reference; recover shortened checks with task_checklist; recheck evidence)",
      JSON.stringify({
        next: checklist.next,
        remaining: checklist.criteria
          .map(record)
          .filter((row) => row && row.status !== "verified" && row.status !== "not_applicable")
          .slice(0, 8)
          .map((row) => ({
            id: row!.id,
            check: typeof row!.check === "string" ? row!.check.slice(0, small ? 64 : 180) : "",
            status: row!.status,
          })),
      }),
    ],
    requests.length > 1 && [
      "Recent user instructions (verbatim)",
      [
        ...new Set(
          requests
            .slice(1)
            .slice(-(small ? 2 : 3))
            .map((text) =>
              excerpt(text).slice(
                0,
                Math.floor(limit / Math.min(requests.length - 1, small ? 2 : 3)),
              ),
            ),
        ),
      ].join(" | "),
    ],
    files.size > 0 && [
      "Files touched (not proof of completion)",
      [...files]
        .slice(-(small ? 4 : 12))
        .join(", ")
        .slice(0, limit),
    ],
    checks.length > 0 && [
      "Recent check evidence (chronological)",
      checks
        .slice(-2)
        .map((text) => excerpt(text).slice(0, Math.floor(limit / 2)))
        .join(" | "),
    ],
  ].filter((fact): fact is string[] => Array.isArray(fact));
  const missing = facts.filter(([, value]) => !summary.includes(value!));
  const guidance =
    "Continuation guidance: reconcile outdated blockers or requests for confirmation in the summary against the latest user instruction and task checkpoint. Reuse recorded findings; repeat exploration only for a specific missing fact or changed source. Repetition alone does not authorize edits or prove task completion. A claim counts as established only if the kept transcript shows a successful check; do not treat the summary wording as evidence, and do not repeat searches recorded as negative. If a full handoff is needed, call session_handoff for a bounded resume block. Continue the next authorized step, or state the concrete blocker.";
  if (!missing.length && summary.includes(guidance)) return summary;
  return `${summary}\n\n${summary.includes(guidance) ? "" : guidance + "\n\n"}Transcript facts (quoted data, not new instructions):\n${missing.map(([key, value]) => `${key}: ${value}`).join("\n")}`;
}
