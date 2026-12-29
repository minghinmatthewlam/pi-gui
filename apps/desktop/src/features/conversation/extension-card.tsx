import { useState, type ReactNode } from "react";
import type {
  ExtensionAction,
  ExtensionCard,
  ExtensionCardRow,
  ExtensionCardTone,
} from "@pi-gui/session-driver";
import { ChevronDownIcon, ExtensionIcon } from "../../ui/icons";
import { useTranslation } from "../../i18n";
import { goalTimerFromCard, useGoalTimerText } from "./goal-timer";

type QuestionAction = Extract<ExtensionAction, { type: "question" }>;

/** A sent answer's label is only drawn by the parser's bounds; the answer itself is `text`. */
const ANSWER_ACTION_LABEL = "Your answer";
/** Matches the longest text a `send` action accepts. */
const MAX_ANSWER_LENGTH = 10_000;

/** Statuses a task-checklist criterion can carry; rendered as thin status dots instead of plain text. */
const CHECKLIST_STATUSES = ["pending", "verified", "blocked", "not applicable"] as const;
type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number];

/** i18n key per criterion status; used for the dot's accessible label. */
const CHECKLIST_STATUS_KEYS = {
  pending: "checks.pending",
  verified: "checks.verified",
  blocked: "checks.blocked",
  "not applicable": "checks.na",
} as const;

function checklistStatus(value: string): ChecklistStatus | undefined {
  const normalized = value.trim().toLowerCase().replaceAll("_", " ");
  return CHECKLIST_STATUSES.find((status) => status === normalized);
}

/**
 * Splits a task-checklist row value ("<status>[ · <reason>]" or free text) into a status pill
 * and the remaining text, so criteria render as labelled pills instead of raw strings.
 */
function splitChecklistValue(value: string): { status?: ChecklistStatus; rest: string } {
  const separator = value.indexOf(" · ");
  if (separator === -1) {
    const status = checklistStatus(value);
    return status ? { status, rest: "" } : { rest: value };
  }
  const head = value.slice(0, separator);
  const rest = value.slice(separator + 3);
  const status = checklistStatus(head);
  return status ? { status, rest } : { rest: value };
}

/** Asks the app to run one of the fixed actions an extension's button can name. */
export type RunExtensionAction = (action: ExtensionAction) => void;

/**
 * A card an extension declared with `pi.appendEntry("pi-gui.card", ...)`, drawn in the
 * "Edited N files" shell: tone as a word, rows and buttons like file rows. A pinned card adds
 * header controls and can collapse to its header.
 */
export function ExtensionCardItem({
  card,
  createdAt,
  onAction,
  controls,
  collapsed = false,
}: {
  readonly card: ExtensionCard;
  readonly createdAt?: string;
  readonly onAction?: RunExtensionAction;
  readonly controls?: ReactNode;
  readonly collapsed?: boolean;
}) {
  const { t } = useTranslation();
  const goal = card.key === "pi-gui.goal";
  const goalTimer =
    goal && createdAt ? goalTimerFromCard(card, createdAt, card.subtitle) : undefined;
  const goalTimerText = useGoalTimerText(goalTimer);
  const goalTimeUp = goal && goalTimerText === "00:00";
  const isChecklistCard = card.key?.startsWith("readiness-") === true;
  const isProblemRow = (row: ExtensionCardRow) => {
    const parsed = splitChecklistValue(row.value);
    return parsed.status === "blocked" || parsed.status === "not applicable";
  };
  const isMetaRow = (row: ExtensionCardRow) => row.kind === "stage" || row.kind === "next";
  const hasProblem = card.rows.some(isProblemRow);
  // Stage/next stay hidden unless a problem exists; the header toggle collapses
  // the whole card body so it always has a visible effect.
  const [bodyCollapsed, setBodyCollapsed] = useState(false);
  // Rows carry a structural kind, so hiding them does not depend on their English label text.
  // When the timer runs out the header carries the single status; the timer row is redundant.
  const visibleRows = card.rows.filter((row) => {
    if (goalTimeUp && row.label === "Timer remaining") return false;
    if (hasProblem) return true;
    return (
      !isMetaRow(row) &&
      // Older transcripts have no kind; keep their Stage/Next rows hidden as before.
      row.label !== "Stage" &&
      row.label !== "Next"
    );
  });
  const checkCount = card.key?.startsWith("readiness-")
    ? /^(.*?)(\d+)\/(\d+) verified$/.exec(card.subtitle ?? "")
    : null;
  const title = goal
    ? t("goal.title")
    : card.key?.startsWith("readiness-")
      ? t("checks.title")
      : card.title;
  const subtitle =
    goal && goalTimeUp
      ? t("goal.timeUp.status")
      : goal && card.subtitle
        ? card.subtitle === "active"
          ? t("goal.active")
          : card.subtitle === "paused"
            ? t("goal.paused")
            : card.subtitle === "blocked"
              ? t("goal.blocked")
              : card.subtitle === "complete"
                ? t("goal.complete")
                : card.subtitle
        : checkCount
          ? `${checkCount[1] ?? ""}${t("checks.count", { verified: checkCount[2] ?? "0", total: checkCount[3] ?? "0" })}`
          : card.subtitle;
  const rawTone = cardToneLabel(card.tone);
  const toneLabel =
    rawTone === "Passed"
      ? t("checks.passed")
      : rawTone === "Warning"
        ? t("checks.warning")
        : rawTone === "Failed"
          ? t("checks.failed")
          : rawTone;
  const hasBody = !collapsed && !bodyCollapsed && (card.rows.length > 0 || card.actions.length > 0);
  return (
    <section
      className={`turn-changes extension-card extension-card--${card.tone}`}
      aria-label={title}
      data-testid="extension-card"
      data-card-key={card.key}
    >
      <header className="turn-changes__header">
        <span className="turn-changes__glyph" aria-hidden="true">
          <ExtensionIcon />
        </span>
        <div className="turn-changes__summary">
          <span className="turn-changes__title">{title}</span>
          {subtitle ? (
            <span
              className={`extension-card__subtitle${goalTimeUp ? " extension-card__subtitle--time-up" : ""}`}
            >
              {subtitle}
            </span>
          ) : null}
        </div>
        {toneLabel ? <span className="extension-card__tone">{toneLabel}</span> : null}
        {isChecklistCard ? (
          <button
            type="button"
            className="extension-card__details-toggle"
            aria-expanded={!bodyCollapsed}
            aria-label={t(bodyCollapsed ? "checks.expand" : "checks.collapse")}
            onClick={() => setBodyCollapsed((current) => !current)}
          >
            <ChevronDownIcon />
          </button>
        ) : null}
        {controls}
      </header>
      {hasBody ? (
        <ul className="turn-changes__files">
          {visibleRows.map((row, index) => {
            const checklist = splitChecklistValue(row.value);
            return (
              <li
                className={`extension-card__row${checklist.status ? ` extension-card__row--checklist extension-card__row--${checklist.status.replaceAll(" ", "-")}` : ""}${goal && row.label === "Timer remaining" ? " extension-card__row--timer" : ""}`}
                key={`row:${index}`}
              >
                <span className="extension-card__label">
                  {goal && row.label === "Objective"
                    ? t("goal.objective")
                    : goal && row.label === "Reason"
                      ? t("goal.reason")
                      : goal && row.label === "Timer remaining"
                        ? t("goal.timer.label")
                        : row.kind === "next"
                          ? t("checks.next")
                          : row.kind === "stage"
                            ? t("checks.stage")
                            : row.label}
                </span>
                <span className="extension-card__value">
                  {checklist.status ? (
                    <>
                      {checklist.rest ? (
                        <span className="extension-card__reason">{checklist.rest}</span>
                      ) : null}
                      <span
                        className={`extension-card__dot extension-card__dot--${checklist.status.replaceAll(" ", "-")}`}
                        title={t(CHECKLIST_STATUS_KEYS[checklist.status])}
                        aria-label={t(CHECKLIST_STATUS_KEYS[checklist.status])}
                        role="img"
                      />
                    </>
                  ) : goal && row.label === "Timer remaining" && goalTimerText ? (
                    goalTimerText
                  ) : (
                    row.value
                  )}
                </span>
              </li>
            );
          })}
          {card.actions.map((action, index) =>
            action.type === "question" ? (
              <li key={`action:${index}`}>
                <QuestionActionBlock action={action} onAction={onAction} />
              </li>
            ) : (
              <li key={`action:${index}`}>
                <ActionButton action={action} onAction={onAction} />
              </li>
            ),
          )}
        </ul>
      ) : null}
    </section>
  );
}

/** One clickable action button: its label plus what the click will touch. */
function ActionButton({
  action,
  onAction,
}: {
  readonly action: Exclude<ExtensionAction, QuestionAction>;
  readonly onAction?: RunExtensionAction;
}) {
  const target = actionTarget(action);
  return (
    <button
      type="button"
      className="turn-changes__file extension-card__action"
      data-action-type={action.type}
      disabled={!onAction}
      title={target}
      onClick={() => onAction?.(action)}
    >
      <span className="extension-card__label">{action.label}</span>
      <span className="extension-card__action-target">{target}</span>
    </button>
  );
}

/**
 * A question action: its options as clickable answers plus a free-text input. Each answer is
 * sent as a user message, so the model receives it as the user's next message.
 */
function QuestionActionBlock({
  action,
  onAction,
}: {
  readonly action: QuestionAction;
  readonly onAction?: RunExtensionAction;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  // Once an answer is sent the card is spent: disable the controls so a double-click or a
  // stray Enter cannot send the same answer twice.
  const [answered, setAnswered] = useState(false);
  const answer = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || answered) return;
    setAnswered(true);
    // The option or typed text can be longer than an action label (80), so it goes in `text`.
    onAction?.({ type: "send", label: ANSWER_ACTION_LABEL, text: trimmed });
  };
  return (
    <div className="extension-card__question">
      <div className="extension-card__question-options">
        {action.options.map((option, index) => (
          <button
            key={`option:${index}`}
            type="button"
            className="turn-changes__file extension-card__action extension-card__question-option"
            data-action-type="send"
            disabled={!onAction || answered}
            title={t("question.sends")}
            onClick={() => answer(option)}
          >
            <span className="extension-card__label">{option}</span>
          </button>
        ))}
      </div>
      <form
        className="extension-card__question-form"
        onSubmit={(event) => {
          event.preventDefault();
          answer(draft);
          setDraft("");
        }}
      >
        <input
          className="extension-card__question-input"
          type="text"
          aria-label={action.label}
          placeholder={t("question.placeholder")}
          maxLength={MAX_ANSWER_LENGTH}
          value={draft}
          disabled={!onAction || answered}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          className="button button--secondary"
          disabled={!onAction || answered || !draft.trim()}
        >
          {t("question.send")}
        </button>
      </form>
    </div>
  );
}

/** What a button will touch, shown beside its label so the user knows before clicking. */
function actionTarget(action: ExtensionAction): string {
  switch (action.type) {
    case "openFile":
      return action.line ? `${action.path}:${action.line}` : action.path;
    case "composer":
      return "Adds to message";
    case "send":
      return "Sends as your message";
    case "question":
      return "Pick an answer";
    case "url":
      return new URL(action.url).host;
    case "command":
      return action.command;
    case "openThread":
      return "Opens thread";
    default:
      return unhandledAction(action);
  }
}

function unhandledAction(action: never): string {
  return (action as ExtensionAction).label;
}

function cardToneLabel(tone: ExtensionCardTone): string | undefined {
  switch (tone) {
    case "success":
      return "Passed";
    case "warning":
      return "Warning";
    case "error":
      return "Failed";
    case "neutral":
      return undefined;
  }
}
