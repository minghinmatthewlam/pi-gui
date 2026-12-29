import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../i18n";
import { showActionFeedback } from "../../ui/action-feedback";
import { CopyIcon, FolderIcon } from "../../ui/icons";

export type MessageLinkMenuTarget =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly workspaceId?: string;
      readonly x: number;
      readonly y: number;
      readonly trigger: HTMLElement;
    }
  | {
      readonly kind: "link";
      readonly url: string;
      readonly x: number;
      readonly y: number;
      readonly trigger: HTMLElement;
    };

function copyText(text: string, success: string, failure: string): void {
  try {
    void navigator.clipboard.writeText(text).then(
      () => showActionFeedback(success, "success"),
      () => showActionFeedback(failure, "error"),
    );
  } catch {
    showActionFeedback(failure, "error");
  }
}

export function MessageLinkMenu({
  target,
  onClose,
}: {
  readonly target: MessageLinkMenuTarget;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(target.x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(target.y, window.innerHeight - rect.height - 8))}px`;
    menu.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          target.trigger.focus();
        }
        onClose();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keydown, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keydown, true);
      window.removeEventListener("resize", onClose);
    };
  }, [target, onClose]);

  const items =
    target.kind === "file"
      ? [
          {
            key: "copy-path",
            label: t("messageLink.copyPath"),
            icon: <CopyIcon />,
            onClick: () =>
              copyText(target.path, t("messageLink.pathCopied"), t("messageLink.copyFailed")),
          },
          ...(target.workspaceId
            ? [
                {
                  key: "reveal",
                  label: t("messageLink.showInExplorer"),
                  icon: <FolderIcon />,
                  onClick: () => {
                    const api = window.piApp;
                    if (!api?.revealWorkspaceFile) {
                      showActionFeedback(t("messageLink.revealFailed"), "error");
                      return;
                    }
                    void api
                      .revealWorkspaceFile(target.workspaceId!, target.path)
                      .catch((error: unknown) => {
                        console.error(
                          "[message-link-menu] reveal failed:",
                          error instanceof Error ? error.message : String(error),
                        );
                        showActionFeedback(t("messageLink.revealFailed"), "error");
                      });
                  },
                },
              ]
            : []),
        ]
      : [
          {
            key: "copy-link",
            label: t("messageLink.copyLink"),
            icon: <CopyIcon />,
            onClick: () =>
              copyText(target.url, t("messageLink.linkCopied"), t("messageLink.copyFailed")),
          },
          ...(/^https?:/i.test(target.url)
            ? [
                {
                  key: "open-link",
                  label: t("messageLink.openLink"),
                  icon: <FolderIcon />,
                  onClick: () => {
                    const api = window.piApp;
                    if (!api?.openExternal) {
                      showActionFeedback(t("messageLink.openFailed"), "error");
                      return;
                    }
                    void api.openExternal(target.url).catch((error: unknown) => {
                      console.error(
                        "[message-link-menu] openExternal failed:",
                        error instanceof Error ? error.message : String(error),
                      );
                      showActionFeedback(t("messageLink.openFailed"), "error");
                    });
                  },
                },
              ]
            : []),
        ];

  return createPortal(
    <div
      ref={ref}
      className="workspace-menu file-context-menu"
      role="menu"
      aria-label={t("messageLink.actions")}
      data-testid="message-link-menu"
      style={{ left: target.x, top: target.y }}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className="workspace-menu__item"
          onClick={() => {
            item.onClick();
            onClose();
          }}
        >
          <span className="workspace-menu__label">
            <span className="workspace-menu__icon">{item.icon}</span>
            <span>{item.label}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
