import { useRef, useState } from "react";

export function RowResizeHandle({
  label,
  height,
  min,
  max,
  onResize,
  onReset,
}: {
  readonly label: string;
  readonly height: number;
  readonly min: number;
  readonly max: number;
  readonly onResize: (height: number) => void;
  readonly onReset?: () => void;
}) {
  const drag = useRef<{ y: number; height: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  return (
    <div
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={height}
      className="row-resize-handle"
      data-resizing={resizing}
      role="separator"
      tabIndex={0}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const delta = event.key === "ArrowUp" ? -20 : event.key === "ArrowDown" ? 20 : undefined;
        if (delta === undefined && event.key !== "Home" && event.key !== "End") return;
        event.preventDefault();
        const next = event.key === "Home" ? min : event.key === "End" ? max : height + delta!;
        onResize(Math.max(min, Math.min(max, next)));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, height };
        setResizing(true);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const next = drag.current.height - (event.clientY - drag.current.y);
        onResize(Math.max(min, Math.min(max, next)));
      }}
      onPointerUp={(event) => {
        if (!drag.current) return;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setResizing(false);
      }}
    />
  );
}
