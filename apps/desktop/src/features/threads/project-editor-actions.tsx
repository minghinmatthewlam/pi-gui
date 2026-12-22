import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DesktopEditorDescriptor } from "../../../contracts/editors";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { useTranslation, type MessageKey } from "../../i18n";
import { RefreshIcon } from "../../ui/icons";

/** Shared, anchored editor actions for an existing workspace or pi-history row. */
export function ProjectEditorActions({
  api,
  open,
  onOpenFolder,
  label,
  menuItemPrefix,
  openFolderLabel,
  refreshLabel,
  refreshingLabel,
  trigger,
  children,
  extraItems,
}: {
  readonly api: PiDesktopApi;
  readonly open: (editorId: string) => Promise<unknown>;
  readonly onOpenFolder: () => Promise<unknown>;
  readonly label: string;
  readonly menuItemPrefix: MessageKey;
  readonly openFolderLabel: MessageKey;
  readonly refreshLabel: MessageKey;
  readonly refreshingLabel: MessageKey;
  readonly trigger?: ReactNode;
  readonly children?: ReactNode;
  readonly extraItems?: ReactNode;
}) {
  const { t } = useTranslation();
  const [editors, setEditors] = useState<readonly DesktopEditorDescriptor[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [anchor, setAnchor] = useState<{ readonly x: number; readonly y: number }>();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    restoreFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const place = () => {
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(anchor.x, window.innerWidth - rect.width - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(anchor.y, window.innerHeight - rect.height - 4))}px`;
    };
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener("resize", place);
    place();
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor]);

  useEffect(() => {
    let cancelled = false;
    void api
      .listEditors()
      .then((list) => {
        if (!cancelled) setEditors(list.editors);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          console.error("[renderer] listEditors failed", cause);
          setError(t("sidebar.workspace.editorListFailed"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, t]);

  useEffect(() => {
    if (!anchor) return undefined;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target))
        setAnchor(undefined);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setAnchor(undefined);
      restoreFocus.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [anchor]);

  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    void action()
      .then(() => setAnchor(undefined))
      .catch((cause: unknown) => {
        console.error("[renderer] project editor action failed", cause);
        setError(t("sidebar.history.actionFailed"));
      })
      .finally(() => setBusy(false));
  };

  return (
    <>
      {trigger ? (
        <span
          className="project-actions-trigger"
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setAnchor({ x: event.clientX, y: event.clientY });
          }}
        >
          <button
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={Boolean(anchor)}
            className="icon-button workspace-row__action-button"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setAnchor(
                anchor
                  ? undefined
                  : { x: event.clientX, y: event.currentTarget.getBoundingClientRect().bottom },
              );
            }}
          >
            {trigger}
          </button>
        </span>
      ) : null}
      {children ? (
        <div
          className="pi-history__row"
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setAnchor({ x: event.clientX, y: event.clientY });
          }}
        >
          {children}
        </div>
      ) : null}
      {anchor
        ? createPortal(
            <div
              aria-label={label}
              className="workspace-menu pi-history__context-menu"
              ref={menuRef}
              role="menu"
              onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                const buttons = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
                );
                if (!buttons.length) return;
                event.preventDefault();
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? buttons.length - 1
                      : (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) %
                        buttons.length;
                buttons[next]?.focus();
              }}
              style={{ left: anchor.x, top: anchor.y }}
            >
              {editors.map((editor) => (
                <button
                  className="workspace-menu__item"
                  type="button"
                  role="menuitem"
                  key={editor.id}
                  disabled={busy}
                  onClick={() => run(() => open(editor.id))}
                >
                  {t(menuItemPrefix, { name: editor.label })}
                </button>
              ))}
              <button
                className="workspace-menu__item"
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => run(onOpenFolder)}
              >
                {t(openFolderLabel)}
              </button>
              {extraItems ? (
                <div
                  onClickCapture={(event) => {
                    if (event.target instanceof Element && event.target.closest("button"))
                      setAnchor(undefined);
                  }}
                >
                  {extraItems}
                </div>
              ) : null}
              <div className="workspace-menu__divider" role="separator" />
              <button
                className="workspace-menu__item"
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void api
                    .listEditors(true)
                    .then((list) => {
                      setEditors(list.editors);
                      setAnchor(undefined);
                    })
                    .catch((cause: unknown) => {
                      console.error("[renderer] editor rescan failed", cause);
                      setError(t("sidebar.workspace.editorListFailed"));
                    })
                    .finally(() => setBusy(false));
                }}
              >
                <RefreshIcon />
                {busy ? t(refreshingLabel) : t(refreshLabel)}
              </button>
              {error ? (
                <p className="open-in-editor__error" role="status">
                  {error}
                </p>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
