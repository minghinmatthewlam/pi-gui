import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { CheckIcon, PencilIcon, TrashIcon, UndoIcon } from "../../ui/icons";
import type { CroppedImage } from "./image-crop-dialog";
import { imageDisplayName } from "./image-display-name";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Stroke {
  readonly color: string;
  readonly label: string;
  readonly points: readonly Point[];
}

const COLORS = [
  { id: "red", value: "#e53935", label: "red" },
  { id: "blue", value: "#1e88e5", label: "blue" },
  { id: "green", value: "#43a047", label: "green" },
  { id: "yellow", value: "#fdd835", label: "yellow" },
] as const;

const MAX_REPORTED_STROKES = 10;

function percent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 100)));
}

function summarize(strokes: readonly Stroke[]): string {
  const parts = strokes.slice(0, MAX_REPORTED_STROKES).map((stroke) => {
    const xs = stroke.points.map((point) => point.x);
    const ys = stroke.points.map((point) => point.y);
    return `${stroke.label} x${percent(Math.min(...xs))}–${percent(Math.max(...xs))} y${percent(
      Math.min(...ys),
    )}–${percent(Math.max(...ys))}`;
  });
  return `Screenshot annotations (x/y in % of the image): ${parts.join("; ")}${
    strokes.length > MAX_REPORTED_STROKES ? "; …" : ""
  }.`;
}

/** Freehand pen over a pending screenshot; the result is burned into the image. */
export function ImageAnnotateDialog({
  src,
  name,
  onApply,
  onClose,
}: {
  readonly src: string;
  readonly name: string;
  readonly onApply: (result: { image: CroppedImage; summary: string }) => void;
  readonly onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [colorId, setColorId] = useState<(typeof COLORS)[number]["id"]>("red");
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const strokesRef = useRef<Stroke[]>(strokes);
  strokesRef.current = strokes;

  const color = COLORS.find((entry) => entry.id === colorId) ?? COLORS[0];

  const redraw = () => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const rect = frame.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = 4 * dpr;
    for (const stroke of strokesRef.current) {
      if (stroke.points.length < 2) {
        const point = stroke.points[0];
        if (!point) continue;
        context.fillStyle = stroke.color;
        context.beginPath();
        context.arc(
          point.x * rect.width * dpr,
          point.y * rect.height * dpr,
          2 * dpr,
          0,
          Math.PI * 2,
        );
        context.fill();
        continue;
      }
      context.strokeStyle = stroke.color;
      context.beginPath();
      stroke.points.forEach((point, index) => {
        const x = point.x * rect.width * dpr;
        const y = point.y * rect.height * dpr;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
    }
  };

  useEffect(() => {
    redraw();
  }, [strokes]);

  useEffect(() => {
    // A resize changes the canvas backing store, so repaint the existing strokes.
    const observer = new ResizeObserver(() => redraw());
    if (frameRef.current) observer.observe(frameRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>(".image-annotate__cancel")?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setStrokes((current) => current.slice(0, -1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const point = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  };

  const apply = () => {
    const image = imageRef.current;
    const frame = frameRef.current;
    if (!image || !frame || strokes.length === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, 0, 0);
    context.lineCap = "round";
    context.lineJoin = "round";
    const scale = image.naturalWidth / frame.getBoundingClientRect().width;
    context.lineWidth = Math.max(2, 4 * scale);
    for (const stroke of strokes) {
      context.strokeStyle = stroke.color;
      context.fillStyle = stroke.color;
      if (stroke.points.length < 2) {
        const only = stroke.points[0];
        if (!only) continue;
        context.beginPath();
        context.arc(only.x * canvas.width, only.y * canvas.height, 2 * scale, 0, Math.PI * 2);
        context.fill();
        continue;
      }
      context.beginPath();
      stroke.points.forEach((entry, index) => {
        if (index === 0) context.moveTo(entry.x * canvas.width, entry.y * canvas.height);
        else context.lineTo(entry.x * canvas.width, entry.y * canvas.height);
      });
      context.stroke();
    }
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (!data) return;
    const base = name.replace(/\.[^.]+$/, "") || "image";
    onApply({
      image: { data, mimeType: "image/png", name: `${base}-annotated.png` },
      summary: summarize(strokes),
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") trapDialogFocus(event, dialogRef.current);
  };

  return createPortal(
    <div
      aria-label="Draw on image"
      aria-modal="true"
      className="image-annotate"
      data-testid="image-annotate"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
    >
      <div className="image-annotate__panel">
        <div className="image-annotate__toolbar">
          <span className="image-annotate__title" title={name}>
            <PencilIcon />
            <span>Draw on {imageDisplayName(name)}</span>
          </span>
          <span className="image-annotate__palette" role="group" aria-label="Pen color">
            {COLORS.map((entry) => (
              <button
                aria-label={entry.label}
                aria-pressed={entry.id === colorId}
                className={`image-annotate__color${entry.id === colorId ? " image-annotate__color--active" : ""}`}
                data-testid={`annotate-color-${entry.id}`}
                key={entry.id}
                style={{ background: entry.value }}
                title={entry.label}
                type="button"
                onClick={() => setColorId(entry.id)}
              />
            ))}
          </span>
          <span aria-hidden="true" className="image-annotate__divider" />
          <button
            className="image-annotate__cancel"
            data-testid="image-annotate-undo"
            disabled={strokes.length === 0}
            title="Undo (Ctrl+Z)"
            type="button"
            onClick={() => setStrokes((current) => current.slice(0, -1))}
          >
            <UndoIcon />
            Undo
          </button>
          <button
            className="image-annotate__cancel"
            data-testid="image-annotate-clear"
            disabled={strokes.length === 0}
            type="button"
            onClick={() => setStrokes([])}
          >
            <TrashIcon />
            Clear
          </button>
          <button
            className="image-annotate__cancel"
            data-testid="image-annotate-cancel"
            type="button"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="image-annotate__apply"
            data-testid="image-annotate-apply"
            disabled={strokes.length === 0}
            type="button"
            onClick={apply}
          >
            <CheckIcon />
            Apply
          </button>
        </div>
        <div className="image-annotate__frame" ref={frameRef}>
          <img
            alt={name}
            className="image-annotate__image"
            draggable={false}
            ref={imageRef}
            src={src}
          />
          <canvas
            className="image-annotate__canvas"
            data-testid="image-annotate-canvas"
            onPointerCancel={() => {
              drawingRef.current = false;
            }}
            onPointerDown={(event) => {
              const start = point(event);
              if (!start) return;
              drawingRef.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
              setStrokes((current) => [
                ...current,
                { color: color.value, label: color.label, points: [start] },
              ]);
            }}
            onPointerMove={(event) => {
              if (!drawingRef.current) return;
              const next = point(event);
              if (!next) return;
              setStrokes((current) => {
                const last = current.at(-1);
                if (!last) return current;
                return [...current.slice(0, -1), { ...last, points: [...last.points, next] }];
              });
            }}
            onPointerUp={() => {
              drawingRef.current = false;
            }}
            ref={canvasRef}
          />
        </div>
        <p className="image-annotate__hint">
          Draw over the areas to change, apply, then explain the edits in chat (for example “red —
          fix this, blue — add here”).
        </p>
      </div>
    </div>,
    document.body,
  );
}
