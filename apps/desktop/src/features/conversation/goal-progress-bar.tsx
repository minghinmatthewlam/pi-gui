import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../i18n";
import type { GoalMenuAction, GoalProgress } from "./goal-progress";
import { GoalTaskList } from "./goal-task-list";
import { useGoalTimerText } from "./goal-timer";

type OpenPanel = "goal" | "tasks" | null;

const GOAL_STATUS_KEYS = {
  active: "goal.active",
  paused: "goal.paused",
  blocked: "goal.blocked",
  complete: "goal.complete",
} as const;

/**
 * Compact goal status chips in the right side of the composer footer. The goal chip opens the
 * active goal's details and pause/continue/complete menu; the tasks chip reports the checked
 * acceptance criteria. The panels overlay the timeline instead of changing the composer's
 * height, so opening one never shifts the chat.
 */
export function GoalProgressBar({
  progress,
  onRunGoalAction,
}: {
  readonly progress: GoalProgress;
  readonly onRunGoalAction?: (action: GoalMenuAction) => void;
}) {
  const { t } = useTranslation();
  const [openPanel, setOpenPanel] = useState<OpenPanel>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { goal, checklist } = progress;
  const hasGoal = goal !== undefined;
  const hasChecklist = checklist !== undefined;
  const visible = progress.status !== "complete" && (hasGoal || hasChecklist);
  const timerText = useGoalTimerText(goal?.timer);
  const goalTimeUp = hasGoal && timerText === "00:00";

  useEffect(() => {
    if (!visible) setOpenPanel(null);
  }, [visible]);

  useEffect(() => {
    if (openPanel === null) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpenPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPanel(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openPanel]);

  if (!visible) return null;

  const statusKey =
    progress.status === "active"
      ? "goal.progress.running"
      : progress.status === "paused"
        ? "goal.progress.paused"
        : "goal.progress.blocked";
  const toggle = (panel: Exclude<OpenPanel, null>) =>
    setOpenPanel((current) => (current === panel ? null : panel));
  const runGoalAction = (action: GoalMenuAction) => {
    setOpenPanel(null);
    onRunGoalAction?.(action);
  };

  return (
    <div className="goal-progress" data-testid="goal-progress" ref={containerRef}>
      <div className="goal-progress__chips">
        {goal ? (
          <button
            type="button"
            className={`goal-progress__chip${goalTimeUp ? " goal-progress__chip--time-up" : ""}`}
            data-testid="goal-menu-chip"
            aria-expanded={openPanel === "goal"}
            onClick={() => toggle("goal")}
          >
            <span className="codicon codicon-target goal-progress__chip-icon" aria-hidden="true" />
            {goalTimeUp ? (
              <span className="goal-progress__time-up" data-testid="goal-time-up-chip">
                {t("goal.timeUp.status")}
              </span>
            ) : (
              <>
                <span>{t("goal.title")}</span>
                {timerText ? (
                  <span className="goal-progress__timer" data-testid="goal-timer-chip">
                    {timerText}
                  </span>
                ) : null}
              </>
            )}
          </button>
        ) : null}
        {checklist ? (
          <button
            type="button"
            className="goal-progress__chip"
            data-testid="goal-tasks-chip"
            aria-expanded={openPanel === "tasks"}
            onClick={() => toggle("tasks")}
          >
            <span
              className="codicon codicon-checklist goal-progress__chip-icon"
              aria-hidden="true"
            />
            <span>
              {t(statusKey, {
                completed: checklist.verified,
                total: checklist.total,
              })}
            </span>
          </button>
        ) : null}
      </div>
      {openPanel === "goal" && goal ? (
        <div className="goal-progress__popover" data-testid="goal-popover">
          <div className="goal-goal-menu" data-testid="goal-menu">
            <div className="goal-goal-menu__details">
              <div className="goal-goal-menu__objective">{goal.objective || t("goal.title")}</div>
              <div
                className={`goal-goal-menu__status${goalTimeUp ? " goal-goal-menu__status--time-up" : ""}`}
              >
                {goalTimeUp ? t("goal.timeUp.status") : t(GOAL_STATUS_KEYS[progress.status])}
              </div>
              {timerText && !goalTimeUp ? (
                <div className="goal-goal-menu__timer" data-testid="goal-timer-popover">
                  <span className="codicon codicon-clock" aria-hidden="true" />
                  <span>{t("goal.timer.label")}</span>
                  <strong>{timerText}</strong>
                </div>
              ) : null}
              {goal.reason ? <div className="goal-goal-menu__reason">{goal.reason}</div> : null}
            </div>
            <div className="goal-goal-menu__actions">
              <button
                type="button"
                className="goal-goal-menu__action"
                data-testid="goal-action-pause"
                disabled={!onRunGoalAction || progress.status !== "active"}
                onClick={() => runGoalAction("pause")}
              >
                {t("goal.menu.pause")}
              </button>
              <button
                type="button"
                className="goal-goal-menu__action"
                data-testid="goal-action-resume"
                disabled={!onRunGoalAction || progress.status === "active"}
                onClick={() => runGoalAction("resume")}
              >
                {t("goal.menu.resume")}
              </button>
              <button
                type="button"
                className="goal-goal-menu__action"
                data-testid="goal-action-complete"
                disabled={!onRunGoalAction}
                onClick={() => runGoalAction("complete")}
              >
                {t("goal.menu.complete")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {openPanel === "tasks" && checklist ? (
        <div className="goal-progress__popover" data-testid="goal-popover">
          <GoalTaskList checklist={checklist} />
        </div>
      ) : null}
    </div>
  );
}
