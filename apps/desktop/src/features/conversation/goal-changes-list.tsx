import { useTranslation } from "../../i18n";
import type { GoalChangedFile, GoalChanges } from "./goal-progress";

/**
 * Expanded changed-files list above the composer: one row per goal file with its line
 * counts; clicking a row opens the change in the workbench.
 */
export function GoalChangesList({
  changes,
  onOpenFile,
}: {
  readonly changes: GoalChanges;
  readonly onOpenFile?: (file: GoalChangedFile) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="goal-changes-list" data-testid="goal-changes-list" role="list">
      {changes.files.map((file) => (
        <button
          key={file.path}
          type="button"
          className="goal-changes-list__file"
          role="listitem"
          title={file.path}
          onClick={() => onOpenFile?.(file)}
        >
          <span className="codicon codicon-file goal-changes-list__icon" aria-hidden="true" />
          <span className="goal-changes-list__path">{file.path}</span>
          {file.binary ? (
            <span className="goal-changes-list__binary">{t("goal.progress.binary")}</span>
          ) : (
            <span className="goal-changes-list__stats">
              <span className="goal-changes-list__added">+{file.added}</span>
              <span className="goal-changes-list__removed">−{file.removed}</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
