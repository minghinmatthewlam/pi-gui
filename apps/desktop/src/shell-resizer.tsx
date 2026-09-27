import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { clampShellWidth } from "./shell-layout-store";

interface ShellResizerProps {
  /** Accessible name for the splitter, e.g. "Resize sidebar". */
  readonly label: string;
  /** Which edge of the window the handle rides on. */
  readonly edge: "left" | "right";
  readonly testId: string;
  readonly width: number;
  readonly min: number;
  readonly max: number;
  /** Live width while dragging. */
  readonly onResize: (width: number) => void;
  /** Settled width once the drag or key adjustment finishes. */
  readonly onCommit: (width: number) => void;
}

/**
 * Vertical splitter handle for the shell's side columns. It mirrors the
 * terminal panel's mouse-drag pattern (window listeners plus a cleanup ref) and
 * adds keyboard support, because the width is persisted chrome.
 */
export function ShellResizer(props: ShellResizerProps) {
  const { label, edge, testId, width, min, max, onResize, onCommit } = props;
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const clampWidth = useCallback(
    (value: number) => clampShellWidth(value, min, max),
    [max, min],
  );

  const startDrag = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    cleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = width;
    // The handle rides the divider: moving it right grows the left sidebar and
    // shrinks the right rail.
    const direction = edge === "left" ? 1 : -1;

    const handleMove = (moveEvent: MouseEvent) => {
      onResize(clampWidth(startWidth + (moveEvent.clientX - startX) * direction));
    };
    const handleUp = (upEvent: MouseEvent) => {
      const nextWidth = clampWidth(startWidth + (upEvent.clientX - startX) * direction);
      cleanup();
      onCommit(nextWidth);
    };
    const cleanup = () => {
      globalThis.window.removeEventListener("mousemove", handleMove);
      globalThis.window.removeEventListener("mouseup", handleUp);
      globalThis.document.body.classList.remove("shell-resizing");
      cleanupRef.current = null;
    };

    globalThis.document.body.classList.add("shell-resizing");
    cleanupRef.current = cleanup;
    globalThis.window.addEventListener("mousemove", handleMove);
    globalThis.window.addEventListener("mouseup", handleUp);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const direction = edge === "left" ? 1 : -1;
    const step = (event.shiftKey ? 32 : 8) * direction;
    let nextWidth: number | undefined;
    if (event.key === "ArrowLeft") {
      nextWidth = clampWidth(width - step);
    } else if (event.key === "ArrowRight") {
      nextWidth = clampWidth(width + step);
    } else if (event.key === "Home") {
      nextWidth = min;
    } else if (event.key === "End") {
      nextWidth = max;
    }
    if (nextWidth === undefined) {
      return;
    }
    event.preventDefault();
    if (nextWidth === width) {
      return;
    }
    onResize(nextWidth);
    onCommit(nextWidth);
  };

  return (
    <div
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={Math.round(width)}
      className={`shell-resizer shell-resizer--${edge}`}
      data-testid={testId}
      onKeyDown={handleKeyDown}
      onMouseDown={startDrag}
      role="separator"
      tabIndex={0}
    />
  );
}

interface RowResizerProps {
  /** Accessible name for the splitter, e.g. "Resize pi history". */
  readonly label: string;
  readonly testId: string;
  readonly height: number;
  readonly min: number;
  /** Upper bound for the current viewport; callers keep room above the section. */
  readonly max: number;
  /** Live height while dragging. */
  readonly onResize: (height: number) => void;
  /** Settled height once the drag or key adjustment finishes. */
  readonly onCommit: (height: number) => void;
}

/**
 * Horizontal splitter for a section pinned to the bottom of a column, such as
 * the sidebar's pi history list. It rides the section's divider, so dragging it
 * upward grows the section, and it mirrors the side-column splitter's keyboard
 * and ARIA behaviour so both handles feel the same.
 */
export function RowResizer(props: RowResizerProps) {
  const { label, testId, height, min, max, onResize, onCommit } = props;
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const clampHeight = useCallback(
    (value: number) => clampShellWidth(value, min, max),
    [max, min],
  );

  const startDrag = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    cleanupRef.current?.();
    const startY = event.clientY;
    const startHeight = height;

    const handleMove = (moveEvent: MouseEvent) => {
      onResize(clampHeight(startHeight + (startY - moveEvent.clientY)));
    };
    const handleUp = (upEvent: MouseEvent) => {
      const nextHeight = clampHeight(startHeight + (startY - upEvent.clientY));
      cleanup();
      onCommit(nextHeight);
    };
    const cleanup = () => {
      globalThis.window.removeEventListener("mousemove", handleMove);
      globalThis.window.removeEventListener("mouseup", handleUp);
      globalThis.document.body.classList.remove("shell-row-resizing");
      cleanupRef.current = null;
    };

    globalThis.document.body.classList.add("shell-row-resizing");
    cleanupRef.current = cleanup;
    globalThis.window.addEventListener("mousemove", handleMove);
    globalThis.window.addEventListener("mouseup", handleUp);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 8;
    let nextHeight: number | undefined;
    if (event.key === "ArrowUp") {
      nextHeight = clampHeight(height + step);
    } else if (event.key === "ArrowDown") {
      nextHeight = clampHeight(height - step);
    } else if (event.key === "Home") {
      nextHeight = min;
    } else if (event.key === "End") {
      nextHeight = max;
    }
    if (nextHeight === undefined) {
      return;
    }
    event.preventDefault();
    if (nextHeight === height) {
      return;
    }
    onResize(nextHeight);
    onCommit(nextHeight);
  };

  return (
    <div
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={Math.round(height)}
      className="row-resizer"
      data-testid={testId}
      onKeyDown={handleKeyDown}
      onMouseDown={startDrag}
      role="separator"
      tabIndex={0}
    />
  );
}
