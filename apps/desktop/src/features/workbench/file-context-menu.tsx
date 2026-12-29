import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { FolderIcon } from "../../ui/icons";

export interface FileMenuTarget {
  readonly path: string;
  readonly x: number;
  readonly y: number;
  readonly trigger: HTMLElement;
}

export function FileContextMenu({
  target,
  onClose,
  onReveal,
}: {
  readonly target: FileMenuTarget;
  readonly onClose: () => void;
  readonly onReveal: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(target.x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(target.y, window.innerHeight - rect.height - 8))}px`;
    menu.querySelector("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          target.trigger.querySelector<HTMLElement>("button")?.focus();
          if (target.trigger instanceof HTMLButtonElement) target.trigger.focus();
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
  return createPortal(
    <div
      ref={ref}
      className="workspace-menu file-context-menu"
      role="menu"
      aria-label="File actions"
      style={{ left: target.x, top: target.y }}
    >
      <button
        type="button"
        role="menuitem"
        className="workspace-menu__item"
        onClick={() => {
          onReveal();
          onClose();
        }}
      >
        <span className="workspace-menu__label">
          <span className="workspace-menu__icon">
            <FolderIcon />
          </span>
          <span>Show in Explorer</span>
        </span>
      </button>
    </div>,
    document.body,
  );
}
