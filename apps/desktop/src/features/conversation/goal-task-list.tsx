import { useTranslation } from "../../i18n";
import type { GoalChecklist, GoalTaskItem } from "./goal-progress";

const ICON_BY_STATUS: Record<GoalTaskItem["kind"], string> = {
  verified: "codicon-pass",
  pending: "codicon-circle-outline",
  blocked: "codicon-warning",
  not_applicable: "codicon-circle-slash",
  next: "codicon-arrow-right",
};

const STATUS_KEYS = {
  verified: "checks.verified",
  pending: "checks.pending",
  blocked: "checks.blocked",
  not_applicable: "checks.na",
  next: "checks.next",
} as const;

/**
 * Expanded task checklist above the composer: finished criteria are muted with a green
 * pass icon, the next step is an arrow in strong text and pending criteria keep an empty circle.
 */
export function GoalTaskList({ checklist }: { readonly checklist: GoalChecklist }) {
  const { t } = useTranslation();
  return (
    <div
      className="goal-task-list"
      data-testid="goal-task-list"
      role="list"
      aria-label={t("checks.title")}
    >
      {checklist.stage ? <span className="goal-task-list__stage">{checklist.stage}</span> : null}
      {checklist.items.map((item, index) => {
        const statusLabel = t(STATUS_KEYS[item.kind]);
        return (
          <div
            key={`${item.kind}:${index}`}
            className={`goal-task-list__item goal-task-list__item--${item.kind}`}
            data-status={item.kind}
            role="listitem"
            title={item.note}
          >
            <span
              className={`codicon ${ICON_BY_STATUS[item.kind]} goal-task-list__icon`}
              role="img"
              aria-label={statusLabel}
            />
            <span className="goal-task-list__text">{item.text}</span>
          </div>
        );
      })}
    </div>
  );
}
