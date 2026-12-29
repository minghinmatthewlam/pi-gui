import { useTranslation } from "../../i18n";
import { StatusIcon } from "../../ui/icons";
import { describeComposerError, shortErrorText } from "./composer-error";

interface CompactErrorCardProps {
  readonly message: string;
  readonly title?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly legacyComposer?: boolean;
}

/** One-line error summary; raw provider/helper details stay out of the chat surface. */
export function CompactErrorCard({
  message,
  title,
  className,
  testId,
  legacyComposer = false,
}: CompactErrorCardProps) {
  const { t } = useTranslation();
  const described = describeComposerError(message);
  const label = title ?? described?.title ?? (shortErrorText(message) || t("checks.failed"));
  const legacy = (name: string) => (legacyComposer ? ` composer__error-${name}` : "");
  return (
    <div
      className={`compact-error-card${className ? ` ${className}` : ""}`}
      data-testid={testId}
      role="alert"
    >
      <span className={`compact-error-card__icon${legacy("icon")}`}>
        <StatusIcon />
      </span>
      <span className={`compact-error-card__text${legacy("text")}`}>
        <span className={`compact-error-card__title${legacy("title")}`}>{label}</span>
      </span>
    </div>
  );
}
