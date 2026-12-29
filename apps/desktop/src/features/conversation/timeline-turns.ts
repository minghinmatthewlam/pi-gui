import type { MicroSkillStatus, SessionRetryStatus } from "@pi-gui/session-driver";
import { toolFilePath } from "./tool-file-path";
import { groupCompletedTools } from "./timeline-tool-groups";
import type { TurnChangeSummary } from "../../../contracts/review";
import type {
  DisplayTimelineItem,
  TimelineTranscriptItem,
  TimelineTurnMarker,
  TimelineWorkingPhase,
} from "../../../contracts/timeline-types";

const MIN_WORKED_DURATION_MS = 1_000;

function isUserMessage(item: TimelineTranscriptItem | undefined): boolean {
  return item?.kind === "message" && item.role === "user";
}

/** Readiness/task_checklist cards are projected above the composer, never shown in the chat. */
function isComposerProgressCard(item: TimelineTranscriptItem): boolean {
  return item.kind === "card" && item.card.key?.startsWith("readiness-") === true;
}

/**
 * Insert "Worked for Ns" turn markers, derived purely from real message/tool
 * timestamps. A turn begins at a user message and runs until the next user
 * message; the marker sits directly above the turn's final assistant reply
 * (Codex-style), or at the end of the turn when it has no assistant reply, and
 * reports the elapsed time from the prompt to the last item of that turn.
 *
 * Durations are never fabricated: a marker is emitted only when the turn has
 * downstream work and both endpoints carry parseable timestamps spanning at
 * least one second. The turn still in progress gets no marker, since its final
 * reply is not known yet.
 *
 * Each captured turn that changed files gets a changes card at the end of that turn: after
 * the last transcript item of the turn and any rows that follow it, before the next user
 * message or extension message.
 *
 * While the last turn runs, a "Working" line is appended after everything else so it sits
 * where the newest output appears.
 */
export function buildDisplayTimelineItems(
  transcript: readonly TimelineTranscriptItem[],
  options: {
    readonly lastTurnRunning?: boolean;
    readonly activityPhase?: "compacting" | "retrying";
    readonly retry?: SessionRetryStatus;
    readonly microSkill?: MicroSkillStatus;
    /** When the running turn started; shown as elapsed time on the "Working" line. */
    readonly runningSince?: string;
    readonly turnChanges?: readonly TurnChangeSummary[];
    /** The session's last run outcome; a stopped/failed run appends a status row. */
    readonly lastRunOutcome?: "completed" | "stopped" | "failed" | "incomplete";
  } = {},
): readonly DisplayTimelineItem[] {
  const hasExpiredGoalCard = transcript.some(
    (item) =>
      item.kind === "card" &&
      item.card.key === "pi-gui.goal" &&
      item.card.rows.some((row) => row.label === "Timer remaining" && row.value.trim() === "0"),
  );
  const visibleTranscript = transcript.filter(
    (item) =>
      !isComposerProgressCard(item) &&
      !(hasExpiredGoalCard && item.kind === "custom" && item.customType === "pi-gui.goal-time-up"),
  );
  // Marker to emit immediately before the transcript item at that index.
  // Index `visibleTranscript.length` means "after the last item".
  const markersBefore = new Map<number, TimelineTurnMarker>();
  const toolEditsBefore = new Map<number, DisplayTimelineItem>();
  const capturedEntries = new Set(options.turnChanges?.flatMap((turn) => turn.entryIds));

  for (let start = 0; start < visibleTranscript.length; start += 1) {
    const prompt = visibleTranscript[start];
    if (!prompt || !isUserMessage(prompt)) {
      continue;
    }

    let end = start + 1;
    while (end < visibleTranscript.length && !isUserMessage(visibleTranscript[end])) {
      end += 1;
    }
    if (end === visibleTranscript.length && options.lastTurnRunning) {
      break;
    }

    const startMs = Date.parse(prompt.createdAt);
    if (Number.isNaN(startMs)) {
      continue;
    }

    let endMs: number | null = null;
    let finalReplyIndex: number | null = null;
    let captured = capturedEntries.has(
      prompt.kind === "message" ? (prompt.sourceMessageId ?? prompt.id) : prompt.id,
    );
    const editedFiles = new Set<string>();
    for (let index = start + 1; index < end; index += 1) {
      const item = visibleTranscript[index];
      if (!item) {
        continue;
      }
      if (item.kind === "message" && capturedEntries.has(item.sourceMessageId ?? item.id))
        captured = true;
      if (
        item.kind === "tool" &&
        item.status === "success" &&
        (item.toolName === "edit" || item.toolName === "write")
      ) {
        const path = toolFilePath(item.input).replaceAll("\\", "/").replace(/^\.\//, "");
        if (path) editedFiles.add(path);
      }
      if (item.kind === "message" && item.role === "assistant") {
        finalReplyIndex = index;
      }
      // An extension can post into the thread long after the run settled, and a keyed card
      // carries its latest write's time; a message steered into the run is already covered
      // by the reply that follows it.
      if (item.kind === "custom" || item.kind === "card") {
        continue;
      }
      const itemMs = Date.parse(item.createdAt);
      if (!Number.isNaN(itemMs)) {
        endMs = endMs == null ? itemMs : Math.max(endMs, itemMs);
      }
    }

    if (!captured && editedFiles.size > 0) {
      const count = editedFiles.size;
      toolEditsBefore.set(end, {
        kind: "activity",
        id: `tool-edits:${prompt.id}`,
        createdAt: visibleTranscript[end - 1]?.createdAt ?? prompt.createdAt,
        label: `Edited ${count} ${count === 1 ? "file" : "files"} with tools`,
      });
    }

    const finalReply = finalReplyIndex === null ? undefined : transcript[finalReplyIndex];
    const hasInlineDuration =
      finalReply?.kind === "message" &&
      finalReply.response?.durationMs !== undefined &&
      finalReplyIndex === start + 1;
    if (hasInlineDuration || endMs == null || endMs - startMs < MIN_WORKED_DURATION_MS) {
      continue;
    }

    markersBefore.set(finalReplyIndex ?? end, {
      kind: "turn-marker",
      id: `turn-marker:${prompt.id}`,
      durationMs: endMs - startMs,
    });
  }

  const cardsAfter = turnChangeCardPositions(visibleTranscript, options.turnChanges ?? []);
  const runStatus = runStatusItem(options.lastRunOutcome);
  if (
    markersBefore.size === 0 &&
    cardsAfter.size === 0 &&
    toolEditsBefore.size === 0 &&
    !options.lastTurnRunning &&
    !options.microSkill &&
    !runStatus
  ) {
    return groupCompletedTools(visibleTranscript);
  }

  const result: DisplayTimelineItem[] = [];
  for (let index = 0; index <= visibleTranscript.length; index += 1) {
    const toolEdits = toolEditsBefore.get(index);
    if (toolEdits) result.push(toolEdits);
    const marker = markersBefore.get(index);
    if (marker) {
      result.push(marker);
    }
    const item = visibleTranscript[index];
    if (item) {
      if (!(options.lastTurnRunning && item.id === "assistant-thinking")) result.push(item);
    }
    for (const turn of cardsAfter.get(index) ?? []) {
      result.push({ kind: "turn-changes", id: `turn-changes:${turn.checkpointId}`, turn });
    }
  }
  if (options.lastTurnRunning || options.microSkill) {
    const thinking = visibleTranscript.at(-1)?.id === "assistant-thinking";
    result.push({
      kind: "working",
      id: "working-indicator",
      startedAt: options.lastTurnRunning ? options.runningSince : undefined,
      phase:
        options.activityPhase ??
        (thinking
          ? "thinking"
          : visibleTranscript.some((item) => item.kind === "tool" && item.status === "running")
            ? "tool"
            : workingPhase(visibleTranscript)),
      ...(options.retry ? { retry: options.retry } : {}),
      ...(options.microSkill ? { microSkill: options.microSkill } : {}),
    });
  }
  if (runStatus) {
    result.push(runStatus);
  }
  return groupCompletedTools(result);
}

/** A terminal status row for the session's last run outcome, or null while it is uneventful. */
function runStatusItem(
  outcome: "completed" | "stopped" | "failed" | "incomplete" | undefined,
): DisplayTimelineItem | undefined {
  if (outcome === "stopped") {
    return {
      kind: "run-status",
      id: "run-status:last",
      tone: "warning",
      label: "Interrupted — stopped by user",
    };
  }
  if (outcome === "incomplete") {
    return {
      kind: "run-status",
      id: "run-status:last",
      tone: "warning",
      label: "Last run did not finish",
    };
  }
  if (outcome === "failed") {
    return {
      kind: "run-status",
      id: "run-status:last",
      tone: "error",
      label: "Last run failed",
    };
  }
  return undefined;
}

/**
 * App-known run phase (design.md #7): derived only from real transcript facts —
 * an assistant message without settled response details is still streaming.
 */
function workingPhase(transcript: readonly TimelineTranscriptItem[]): TimelineWorkingPhase {
  const last = transcript.at(-1);
  if (last?.kind === "message" && last.role === "assistant" && last.response === undefined) {
    return "responding";
  }
  return "waiting";
}

/** Usage belongs to the final reply of each settled turn, never to progress or live text. */
export function completedResponseMessageIds(
  transcript: readonly TimelineTranscriptItem[],
  lastTurnRunning: boolean,
): ReadonlySet<string> {
  const ids = new Set<string>();
  let reply: Extract<TimelineTranscriptItem, { kind: "message" }> | undefined;
  const finish = () => {
    if (reply?.response && reply.response.stopReason !== "toolUse") ids.add(reply.id);
    reply = undefined;
  };
  for (const item of transcript) {
    if (item.kind === "message" && item.role === "user") finish();
    else if (item.kind === "message" && item.role === "assistant") reply = item;
    else if (item.kind === "tool") reply = undefined;
  }
  if (!lastTurnRunning) finish();
  return ids;
}

function turnChangeCardPositions(
  transcript: readonly TimelineTranscriptItem[],
  turnChanges: readonly TurnChangeSummary[],
): ReadonlyMap<number, TurnChangeSummary[]> {
  const positions = new Map<number, TurnChangeSummary[]>();
  if (turnChanges.length === 0) return positions;
  const turnByEntry = new Map<string, TurnChangeSummary>();
  for (const turn of turnChanges)
    for (const entryId of turn.entryIds) turnByEntry.set(entryId, turn);
  const lastIndex = new Map<TurnChangeSummary, number>();
  transcript.forEach((item, index) => {
    if (item.kind !== "message") return;
    const turn = turnByEntry.get(item.sourceMessageId ?? item.id);
    if (turn) lastIndex.set(turn, index);
  });
  // Cards keep the capture order when several turns end at the same row.
  for (const turn of turnChanges) {
    let index = lastIndex.get(turn);
    if (index === undefined) continue;
    while (index + 1 < transcript.length && !startsAnotherTurn(transcript[index + 1], turn)) {
      index += 1;
    }
    positions.set(index, [...(positions.get(index) ?? []), turn]);
  }
  return positions;

  function startsAnotherTurn(item: TimelineTranscriptItem | undefined, turn: TurnChangeSummary) {
    // A later extension message or card is not part of the turn's work, so the card stays above it.
    if (item?.kind === "custom" || item?.kind === "card") return true;
    if (item?.kind !== "message") return false;
    const owner = turnByEntry.get(item.sourceMessageId ?? item.id);
    return item.role === "user" || (owner !== undefined && owner !== turn);
  }
}
