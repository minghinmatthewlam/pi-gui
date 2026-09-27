import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

/** Space between the anchor and the menu, and the keep-out band at a window edge. */
const MENU_GAP = 8;
const VIEWPORT_MARGIN = 8;

interface AnchoredMenuProps {
  /** Element the menu hangs off: its rect decides where the menu lands. */
  readonly anchor: HTMLElement | null;
  /** Receives the portalled panel so outside-click checks can include it. */
  readonly panelRef: RefObject<HTMLDivElement | null>;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly children: ReactNode;
}

interface MenuPosition {
  readonly top: number;
  readonly left: number;
}

/**
 * Context menu rendered into `document.body` as a fixed-position popup.
 *
 * The sidebar sections scroll and clip, so a menu nested in a row gets cut off
 * at the section edge or hidden behind the pane next to it; portalling to the
 * body puts it on top of everything. Placement is computed against the whole
 * window: below the anchor by default, flipped above when the menu would not
 * fit, and clamped so it stays inside the viewport on both axes. A
 * `ResizeObserver` keeps it correct while the menu grows (detected editors
 * arrive after the menu opens) and on scroll/resize.
 */
export function AnchoredMenu({
  anchor,
  panelRef,
  className,
  ariaLabel,
  children,
}: AnchoredMenuProps) {
  const [position, setPosition] = useState<MenuPosition | null>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!anchor || !panel) {
      return undefined;
    }

    const update = () => {
      // A row can disappear while its menu is open (archiving, removing a
      // workspace); keep the menu hidden instead of parking it in a corner.
      if (!anchor.isConnected) {
        return;
      }
      const anchorRect = anchor.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const spaceBelow = window.innerHeight - anchorRect.bottom - MENU_GAP - VIEWPORT_MARGIN;
      const spaceAbove = anchorRect.top - MENU_GAP - VIEWPORT_MARGIN;
      // Flip up only when the menu does not fit below and the space up there is
      // genuinely roomier, so a tall menu does not jump for no reason.
      const flip = panelRect.height > spaceBelow && spaceAbove > spaceBelow;
      const preferredTop = flip
        ? anchorRect.top - MENU_GAP - panelRect.height
        : anchorRect.bottom + MENU_GAP;
      const maxTop = Math.max(
        VIEWPORT_MARGIN,
        window.innerHeight - VIEWPORT_MARGIN - panelRect.height,
      );
      const top = Math.min(Math.max(preferredTop, VIEWPORT_MARGIN), maxTop);
      // Right-aligned with the anchor, then pulled back inside the window.
      const left = Math.min(
        Math.max(anchorRect.right - panelRect.width, VIEWPORT_MARGIN),
        Math.max(VIEWPORT_MARGIN, window.innerWidth - VIEWPORT_MARGIN - panelRect.width),
      );

      setPosition((current) =>
        current && current.top === top && current.left === left ? current : { top, left },
      );
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    window.addEventListener("resize", update);
    // Scroll events do not bubble, so capture them to stay glued to the row.
    window.addEventListener("scroll", update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchor, panelRef]);

  // Hidden until the first measurement lands, so it never flashes at 0,0.
  const style: CSSProperties = position
    ? { top: `${position.top}px`, left: `${position.left}px` }
    : { top: 0, left: 0, visibility: "hidden" };

  return createPortal(
    <div aria-label={ariaLabel} className={className} ref={panelRef} role="menu" style={style}>
      {children}
    </div>,
    document.body,
  );
}
