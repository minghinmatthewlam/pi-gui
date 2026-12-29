import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import type { AgentPermissionMode, DesktopAppState } from "../../../contracts/desktop-state";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { updateSnapshot } from "../../app/desktop-app-state";
import { useI18n } from "../../i18n";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { CheckIcon, StatusIcon } from "../../ui/icons";

const FULL_ACCESS_ACKNOWLEDGED = "pi-gui.full-access-acknowledged";

function fullAccessAcknowledged(): boolean {
  try {
    return window.localStorage.getItem(FULL_ACCESS_ACKNOWLEDGED) === "1";
  } catch {
    return false;
  }
}

function acknowledgeFullAccess(): void {
  try {
    window.localStorage.setItem(FULL_ACCESS_ACKNOWLEDGED, "1");
  } catch {
    // A blocked storage API only means the warning shows again next time.
  }
}

export function useAgentPermissionControl(
  api: PiDesktopApi | null | undefined,
  snapshot: DesktopAppState | null,
  setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
) {
  const onChange = useCallback(
    (mode: AgentPermissionMode) => {
      if (api)
        void updateSnapshot(setSnapshot, () => api.setAgentPermissionMode(mode)).catch(
          (error: unknown) => console.error("[permissions]", error),
        );
    },
    [api, setSnapshot],
  );
  const running =
    snapshot?.workspaces
      .find((workspace) => workspace.id === snapshot.selectedWorkspaceId)
      ?.sessions.find((session) => session.id === snapshot.selectedSessionId)?.status === "running";
  return (folder: string, below = false) =>
    snapshot ? (
      <AgentPermissionSelector
        mode={snapshot.agentPermissionMode}
        folder={folder}
        below={below}
        sandboxAvailable={snapshot.sandboxAvailable !== false}
        disabled={!below && running}
        onChange={onChange}
      />
    ) : null;
}

export function AgentPermissionSelector({
  mode,
  folder,
  disabled = false,
  below = false,
  sandboxAvailable = true,
  onChange,
}: {
  readonly mode: AgentPermissionMode;
  readonly folder: string;
  readonly disabled?: boolean;
  readonly below?: boolean;
  readonly sandboxAvailable?: boolean;
  readonly onChange: (mode: AgentPermissionMode) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [confirmingFull, setConfirmingFull] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const options = [
    { value: "ask", label: t("permissions.ask"), description: t("permissions.askDescription") },
    { value: "auto", label: t("permissions.auto"), description: t("permissions.autoDescription") },
    { value: "full", label: t("permissions.full"), description: t("permissions.fullDescription") },
  ] as const;
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    anchor.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  return (
    <span className="model-selector__anchor permission-selector" ref={anchor}>
      <button
        ref={button}
        className={`permission-selector__button${mode === "full" ? " permission-selector--full" : ""}`}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("permissions.label")}
        data-testid="agent-permission-selector"
        onClick={() => setOpen(!open)}
      >
        {options.find((option) => option.value === mode)?.label}
        {sandboxAvailable ? null : (
          <span
            className="permission-selector__no-sandbox"
            title={t("permissions.sandboxUnavailable")}
            aria-label={t("permissions.sandboxUnavailable")}
          >
            !
          </span>
        )}
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={t("permissions.label")}
          className={`model-selector__dropdown permission-selector__menu${below ? " model-selector__dropdown--below" : ""}`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setOpen(false);
              button.current?.focus();
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const items = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
              );
              const current = items.indexOf(document.activeElement as HTMLButtonElement);
              items[
                (current + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length
              ]?.focus();
            }
          }}
        >
          <div className="model-selector__group-title">{t("permissions.label")}</div>
          {options.map((option) => (
            <button
              key={option.value}
              role="menuitemradio"
              aria-checked={mode === option.value}
              type="button"
              className={`model-selector__item permission-selector__option${mode === option.value ? " model-selector__item--active" : ""}`}
              onClick={() => {
                if (option.value === "full" && mode !== "full" && !fullAccessAcknowledged()) {
                  setOpen(false);
                  setConfirmingFull(true);
                  return;
                }
                onChange(option.value);
                setOpen(false);
                button.current?.focus();
              }}
            >
              <span>
                <span className="model-selector__item-label">{option.label}</span>
                <span className="permission-selector__description">{option.description}</span>
              </span>
              {mode === option.value ? <CheckIcon /> : null}
            </button>
          ))}
          <p className="permission-selector__scope">
            {t("permissions.folder")}: {folder || t("permissions.chooseFolder")}
            <br />
            {t("permissions.network")}
          </p>
        </div>
      ) : null}
      {confirmingFull ? (
        <FullAccessConfirmDialog
          cancelLabel={t("permissions.fullConfirmCancel")}
          confirmLabel={t("permissions.fullConfirmEnable")}
          description={t("permissions.fullConfirm")}
          title={t("permissions.fullConfirmTitle")}
          onCancel={() => {
            setConfirmingFull(false);
            button.current?.focus();
          }}
          onConfirm={() => {
            acknowledgeFullAccess();
            setConfirmingFull(false);
            onChange("full");
            button.current?.focus();
          }}
        />
      ) : null}
    </span>
  );
}

function FullAccessConfirmDialog({
  title,
  description,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  readonly title: string;
  readonly description: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>(".full-access-confirm__cancel")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") trapDialogFocus(event, dialogRef.current);
  };

  return createPortal(
    <div
      aria-label={title}
      aria-modal="true"
      className="full-access-confirm"
      data-testid="full-access-confirm"
      role="dialog"
      tabIndex={-1}
      ref={dialogRef}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="full-access-confirm__card">
        <header className="full-access-confirm__header">
          <span aria-hidden="true" className="full-access-confirm__icon">
            <StatusIcon />
          </span>
          <div>
            <h2>{title}</h2>
            <p>{description}</p>
          </div>
        </header>
        <footer className="full-access-confirm__actions">
          <button
            className="full-access-confirm__cancel"
            data-testid="full-access-confirm-cancel"
            type="button"
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            className="full-access-confirm__enable"
            data-testid="full-access-confirm-enable"
            type="button"
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
