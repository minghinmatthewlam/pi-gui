import { useEffect, useRef, useState } from "react";

export interface PaneWidthBounds {
  readonly min: number;
  readonly max: number;
}

/** Apply live layout without rerendering its owner; onResize commits when the drag ends. */
export type PaneResizePreview = (width: number, pane: HTMLElement, container: HTMLElement) => void;

/**
 * Drag and keyboard handle on one vertical edge of a pane. The handle must be a
 * direct child of the pane; `bounds` receives the pane and the pane's parent.
 * `edge` is the pane edge the handle sits on, so dragging away from the pane widens it.
 */
export function PaneResizeHandle({
  className,
  label,
  controls,
  edge,
  bounds,
  onResize,
  onPreviewResize,
  onReset,
}: {
  readonly className: string;
  readonly label: string;
  readonly controls: string;
  readonly edge: "left" | "right";
  readonly bounds: (pane: HTMLElement, container: HTMLElement) => PaneWidthBounds;
  readonly onResize: (width: number) => void;
  readonly onPreviewResize?: PaneResizePreview;
  readonly onReset?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const [size, setSize] = useState({ width: 0, min: 0, max: 0 });
  const [resizing, setResizing] = useState(false);
  const pendingWidth = useRef<number | null>(null);
  const resizeFrame = useRef(0);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const previewRef = useRef(onPreviewResize);
  previewRef.current = onPreviewResize;
  const previewedWidth = useRef<number | null>(null);
  const flushResize = () => {
    if (resizeFrame.current) cancelAnimationFrame(resizeFrame.current);
    resizeFrame.current = 0;
    const width = pendingWidth.current;
    pendingWidth.current = null;
    if (width === null) return;
    const pane = ref.current?.parentElement;
    const container = pane?.parentElement;
    if (previewRef.current && pane && container) {
      previewRef.current(width, pane, container);
      previewedWidth.current = width;
    } else onResizeRef.current(width);
  };
  const commitResize = () => {
    flushResize();
    const width = previewedWidth.current;
    previewedWidth.current = null;
    if (width !== null) onResizeRef.current(width);
  };

  useEffect(
    () => () => {
      if (resizeFrame.current) cancelAnimationFrame(resizeFrame.current);
      const width = pendingWidth.current ?? previewedWidth.current;
      if (width !== null) onResizeRef.current(width);
    },
    [],
  );

  useEffect(() => {
    const pane = ref.current?.parentElement;
    const container = pane?.parentElement;
    if (!pane || !container) return;
    const measure = () => {
      const { min, max } = boundsRef.current(pane, container);
      const next = {
        width: Math.round(pane.getBoundingClientRect().width),
        min: Math.min(min, max),
        max,
      };
      setSize((current) =>
        current.width === next.width && current.min === next.min && current.max === next.max
          ? current
          : next,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(container);
    measure();
    return () => observer.disconnect();
  }, []);

  const widen = edge === "right" ? 1 : -1;
  const resize = (width: number) => onResize(Math.max(size.min, Math.min(size.max, width)));
  // `size.width` follows the pane through a ResizeObserver, so it can lag a resize that has just
  // been applied; steps and drags start from the width on screen now.
  const currentWidth = () =>
    Math.round(ref.current?.parentElement?.getBoundingClientRect().width ?? size.width);
  return (
    <div
      ref={ref}
      className={className}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-controls={controls}
      aria-valuemin={size.min}
      aria-valuemax={size.max}
      aria-valuenow={size.width}
      tabIndex={0}
      data-resizing={resizing}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, width: currentWidth() };
        previewedWidth.current = null;
        setResizing(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start && start.pointerId === event.pointerId) {
          pendingWidth.current = Math.max(
            size.min,
            Math.min(size.max, start.width + widen * (event.clientX - start.x)),
          );
          if (!resizeFrame.current) resizeFrame.current = requestAnimationFrame(flushResize);
        }
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        commitResize();
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => {
        commitResize();
        drag.current = null;
        setResizing(false);
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const next =
          event.key === "ArrowRight"
            ? currentWidth() + widen * 20
            : event.key === "ArrowLeft"
              ? currentWidth() - widen * 20
              : event.key === "Home"
                ? size.min
                : event.key === "End"
                  ? size.max
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        resize(next);
      }}
    />
  );
}
