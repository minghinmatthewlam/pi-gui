import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { CheckIcon, CropIcon } from "../../ui/icons";
import { imageDisplayName } from "./image-display-name";

export interface CroppedImage {
  readonly data: string;
  readonly mimeType: string;
  readonly name: string;
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const MIN_SIDE = 4;

/** Draw a region on an attached screenshot and replace it with the cropped PNG. */
export function ImageCropDialog({
  src,
  name,
  onApply,
  onClose,
}: {
  readonly src: string;
  readonly name: string;
  readonly onApply: (image: CroppedImage) => void;
  readonly onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>(".image-crop__cancel")?.focus();
  }, []);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
    };
  };

  const normalize = (start: { x: number; y: number }, end: { x: number; y: number }): Rect => ({
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y),
  });

  const apply = () => {
    const image = imageRef.current;
    const frame = frameRef.current;
    if (!image || !frame || !selection) return;
    if (selection.width < MIN_SIDE || selection.height < MIN_SIDE) return;
    const rect = frame.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scaleX = image.naturalWidth / rect.width;
    const scaleY = image.naturalHeight / rect.height;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(selection.width * scaleX));
    canvas.height = Math.max(1, Math.round(selection.height * scaleY));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(
      image,
      selection.x * scaleX,
      selection.y * scaleY,
      selection.width * scaleX,
      selection.height * scaleY,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (!data) return;
    const base = name.replace(/\.[^.]+$/, "") || "image";
    onApply({ data, mimeType: "image/png", name: `${base}-crop.png` });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      trapDialogFocus(event, dialogRef.current);
      return;
    }
    if (event.key === "Enter" && selection) {
      event.preventDefault();
      apply();
    }
  };

  return createPortal(
    <div
      aria-label="Crop image"
      aria-modal="true"
      className="image-crop"
      data-testid="image-crop"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
    >
      <div className="image-crop__panel">
        <div className="image-crop__toolbar">
          <span className="image-crop__title" title={name}>
            <CropIcon />
            <span>Crop {imageDisplayName(name)}</span>
          </span>
          <button
            className="image-crop__cancel"
            data-testid="image-crop-cancel"
            type="button"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="image-crop__apply"
            data-testid="image-crop-apply"
            disabled={!selection || selection.width < MIN_SIDE || selection.height < MIN_SIDE}
            type="button"
            onClick={apply}
          >
            <CheckIcon />
            Apply crop
          </button>
        </div>
        <div
          className="image-crop__frame"
          onPointerCancel={() => {
            dragRef.current = null;
          }}
          onPointerDown={(event) => {
            const start = point(event);
            if (!start) return;
            dragRef.current = start;
            setSelection({ x: start.x, y: start.y, width: 0, height: 0 });
            event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            const start = dragRef.current;
            if (!start) return;
            const end = point(event);
            if (end) setSelection(normalize(start, end));
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          ref={frameRef}
        >
          <img
            alt={name}
            className="image-crop__image"
            draggable={false}
            ref={imageRef}
            src={src}
          />
          {selection ? (
            <div
              className="image-crop__selection"
              data-testid="image-crop-selection"
              style={{
                left: selection.x,
                top: selection.y,
                width: selection.width,
                height: selection.height,
              }}
            />
          ) : null}
        </div>
        <p className="image-crop__hint">Drag over the area to keep, then apply.</p>
      </div>
    </div>,
    document.body,
  );
}
