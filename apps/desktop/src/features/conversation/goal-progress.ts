import { useMemo } from "react";
import type { ExtensionAction, ExtensionCard, ExtensionCardRow } from "@pi-gui/session-driver";
import type { TimelineTranscriptItem } from "../../../contracts/timeline-types";
import type { TurnChangeSummary } from "../../../contracts/review";
import { goalTimerFromCard, type GoalTimerInfo } from "./goal-timer";

export const GOAL_CARD_KEY = "pi-gui.goal";
const READINESS_PREFIX = "readiness-";

export type GoalStatus = "active" | "paused" | "blocked" | "complete";
export type GoalTaskStatus = "pending" | "verified" | "blocked" | "not_applicable" | "next";

export interface GoalTaskItem {
  readonly kind: GoalTaskStatus;
  readonly text: string;
  readonly note?: string;
}

export interface GoalChecklist {
  readonly cardKey: string;
  readonly verified: number;
  readonly total: number;
  readonly stage?: string;
  readonly items: readonly GoalTaskItem[];
}

export interface GoalChangedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  readonly turn: TurnChangeSummary;
}

export interface GoalChanges {
  readonly files: readonly GoalChangedFile[];
  readonly added: number;
  readonly removed: number;
}

export interface GoalDetails {
  readonly objective: string;
  readonly reason?: string;
  readonly timer?: GoalTimerInfo;
}

export type GoalMenuAction = "pause" | "resume" | "complete";

export interface GoalProgress {
  readonly status: GoalStatus;
  readonly goal?: GoalDetails;
  readonly checklist?: GoalChecklist;
  readonly changes?: GoalChanges;
}

type CardItem = Extract<TimelineTranscriptItem, { kind: "card" }>;

const TASK_STATUSES: readonly GoalTaskStatus[] = [
  "pending",
  "verified",
  "blocked",
  "not_applicable",
];

function normalizeTaskStatus(value: string): GoalTaskStatus | undefined {
  const normalized = value.trim().toLowerCase().replaceAll("_", " ");
  return TASK_STATUSES.find((status) => status === normalized);
}

/** Splits a checklist value ("<status>[ · <reason>]") into its status and remaining note. */
function splitTaskValue(value: string): { status?: GoalTaskStatus; rest: string } {
  const separator = value.indexOf(" · ");
  if (separator === -1) {
    const status = normalizeTaskStatus(value);
    return status ? { status, rest: "" } : { rest: value };
  }
  const status = normalizeTaskStatus(value.slice(0, separator));
  const rest = value.slice(separator + 3);
  return status ? { status, rest } : { rest: value };
}

function goalDetailsOf(card: ExtensionCard, createdAt: string, status: GoalStatus): GoalDetails {
  const valueOf = (label: string) =>
    card.rows.find((row) => row.label.trim().toLowerCase() === label)?.value.trim();
  const reason = valueOf("reason");
  const timer = goalTimerFromCard(card, createdAt, status);
  return {
    objective: valueOf("objective") ?? "",
    ...(reason ? { reason } : {}),
    ...(timer ? { timer } : {}),
  };
}

function goalStatusOf(card: ExtensionCard): GoalStatus | undefined {
  const subtitle = card.subtitle?.trim().toLowerCase();
  return subtitle === "active" ||
    subtitle === "paused" ||
    subtitle === "blocked" ||
    subtitle === "complete"
    ? subtitle
    : undefined;
}

function cardTimestamp(item: CardItem): number {
  const value = Date.parse(item.createdAt);
  return Number.isNaN(value) ? 0 : value;
}

function latestCard(
  timeline: readonly TimelineTranscriptItem[],
  matches: (card: ExtensionCard) => boolean,
): { readonly item: CardItem; readonly index: number } | undefined {
  let best: { readonly item: CardItem; readonly index: number } | undefined;
  for (let index = 0; index < timeline.length; index += 1) {
    const item = timeline[index];
    if (!item || item.kind !== "card" || !matches(item.card)) continue;
    if (!best || cardTimestamp(item) >= cardTimestamp(best.item)) {
      best = { item, index };
    }
  }
  return best;
}

function isMetaRow(row: ExtensionCardRow): boolean {
  if (row.kind === "next" || row.kind === "stage") return true;
  // Older transcripts have no row kind; keep their English meta labels out of the criteria.
  return row.kind === undefined && (row.label === "Next" || row.label === "Stage");
}

function checklistSubtitle(card: ExtensionCard): {
  stage?: string;
  verified?: number;
  total?: number;
} {
  const match = /^(.*?)(\d+)\/(\d+) verified$/.exec(card.subtitle?.trim() ?? "");
  if (!match) return {};
  const stage = (match[1] ?? "").replace(/·\s*$/, "").trim() || undefined;
  return { stage, verified: Number(match[2]), total: Number(match[3]) };
}

function deriveChecklist(timeline: readonly TimelineTranscriptItem[]): GoalChecklist | undefined {
  const found = latestCard(timeline, (card) => card.key?.startsWith(READINESS_PREFIX) === true);
  if (!found) return undefined;
  const card = found.item.card;
  const criteria: GoalTaskItem[] = [];
  const nextSteps: GoalTaskItem[] = [];
  for (const row of card.rows) {
    if (isMetaRow(row)) {
      if (row.kind === "next" || (row.kind === undefined && row.label === "Next")) {
        const text = row.value.trim();
        if (text) nextSteps.push({ kind: "next", text });
      }
      continue;
    }
    const parsed = splitTaskValue(row.value);
    const kind = parsed.status ?? "pending";
    const text = row.label.trim();
    if (!text) continue;
    criteria.push({
      kind,
      text,
      ...(parsed.rest ? { note: parsed.rest } : {}),
    });
  }
  const subtitle = checklistSubtitle(card);
  const total = criteria.length || subtitle.total || 0;
  const verified = criteria.length
    ? criteria.filter((item) => item.kind === "verified").length
    : (subtitle.verified ?? 0);

  // The next step reads as the current work: keep it between finished and pending items.
  const items: GoalTaskItem[] = [];
  let nextPlaced = false;
  for (const item of criteria) {
    if (!nextPlaced && item.kind === "pending" && nextSteps.length > 0) {
      items.push(...nextSteps);
      nextPlaced = true;
    }
    items.push(item);
  }
  if (!nextPlaced) items.push(...nextSteps);

  return {
    cardKey: card.key ?? READINESS_PREFIX,
    verified,
    total,
    ...(subtitle.stage ? { stage: subtitle.stage } : {}),
    items,
  };
}

function deriveChanges(
  timeline: readonly TimelineTranscriptItem[],
  goalIndex: number | undefined,
  turns: readonly TurnChangeSummary[],
): GoalChanges | undefined {
  if (turns.length === 0) return undefined;
  let selected = turns;
  if (goalIndex !== undefined) {
    const goalEntries = new Set<string>();
    for (let index = goalIndex; index < timeline.length; index += 1) {
      const item = timeline[index];
      if (item?.kind === "message") goalEntries.add(item.sourceMessageId ?? item.id);
    }
    selected = turns.filter((turn) => turn.entryIds.some((entryId) => goalEntries.has(entryId)));
  }
  if (selected.length === 0) return undefined;

  const byPath = new Map<string, GoalChangedFile>();
  for (const turn of selected) {
    for (const file of turn.files) {
      const existing = byPath.get(file.path);
      const added = file.lines?.added ?? 0;
      const removed = file.lines?.removed ?? 0;
      const binary = file.lines === null;
      if (existing) {
        byPath.set(file.path, {
          path: file.path,
          added: existing.added + added,
          removed: existing.removed + removed,
          binary: existing.binary && binary,
          turn,
        });
      } else {
        byPath.set(file.path, { path: file.path, added, removed, binary, turn });
      }
    }
  }
  const files = [...byPath.values()];
  if (files.length === 0) return undefined;
  return {
    files,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
  };
}

/**
 * Projection of the active goal's progress for the composer: status from the keyed goal card,
 * tasks from the latest readiness card and changed files from the goal's captured turns.
 * Cards stay where they first appeared, so the newest readiness write is chosen by timestamp.
 */
export function deriveGoalProgress(
  timeline: readonly TimelineTranscriptItem[],
  turns: readonly TurnChangeSummary[],
): GoalProgress | undefined {
  const found = latestCard(timeline, (card) => card.key === GOAL_CARD_KEY);
  const status = found ? goalStatusOf(found.item.card) : undefined;
  if (found && !status) return undefined;
  const checklist = deriveChecklist(timeline);
  // A task_checklist without a goal still belongs above the composer; a goal card keeps its
  // own lifecycle status, while a readiness-only task is shown as active work.
  if (!found && !checklist) return undefined;
  const changes = deriveChanges(timeline, found?.index, turns);
  return {
    status: status ?? "active",
    ...(found
      ? { goal: goalDetailsOf(found.item.card, found.item.createdAt, status ?? "active") }
      : {}),
    ...(checklist ? { checklist } : {}),
    ...(changes ? { changes } : {}),
  };
}

export interface GoalComposerProps {
  readonly goalProgress: GoalProgress | undefined;
  readonly onRunGoalAction: (action: GoalMenuAction) => void;
}

interface GoalTurnChanges {
  readonly turns: readonly TurnChangeSummary[];
  readonly openTurnChange: (turn: TurnChangeSummary, path: string) => void;
}

/** Stable composer props for goal progress; derived from the latest timeline and turn captures. */
export function useGoalProps(
  timeline: readonly TimelineTranscriptItem[],
  turnChanges: GoalTurnChanges,
  runExtensionAction?: (action: ExtensionAction) => void,
): GoalComposerProps {
  return useMemo(
    () => ({
      goalProgress: deriveGoalProgress(timeline, turnChanges.turns),
      onRunGoalAction: (action: GoalMenuAction) =>
        runExtensionAction?.({
          type: "command",
          label: `/goal ${action}`,
          command: `/goal ${action}`,
        }),
    }),
    [timeline, turnChanges.turns, runExtensionAction],
  );
}
