import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../i18n";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { CloseIcon, CropIcon, PencilIcon } from "../../ui/icons";
import { ImageAnnotateDialog } from "./image-annotate-dialog";
import { imageDisplayName } from "./image-display-name";
import { ImageCropDialog, type CroppedImage } from "./image-crop-dialog";

interface ImageAttachmentThumbProps {
  readonly src: string;
  readonly name: string;
  readonly className: string;
  /** Present only for pending attachments: crop the image before sending it. */
  readonly onCrop?: (image: CroppedImage) => void;
  /** Present only for pending attachments: draw over the image before sending it. */
  readonly onAnnotate?: (result: { image: CroppedImage; summary: string }) => void;
}

/** Image attachment thumbnail that opens the full image in a focused viewer when clicked. */
export function ImageAttachmentThumb({
  src,
  name,
  className,
  onCrop,
  onAnnotate,
}: ImageAttachmentThumbProps) {
  const [open, setOpen] = useState(false);
  const [cropping, setCropping] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <button
        aria-label={`View ${name}`}
        className={`image-attachment-thumb ${className}`}
        ref={triggerRef}
        title={name}
        type="button"
        onClick={() => setOpen(true)}
      >
        <img alt={name} src={src} />
      </button>
      {open && cropping ? (
        <ImageCropDialog
          name={name}
          src={src}
          onApply={(image) => {
            onCrop?.(image);
            setCropping(false);
            setOpen(false);
          }}
          onClose={() => setCropping(false)}
        />
      ) : open && annotating ? (
        <ImageAnnotateDialog
          name={name}
          src={src}
          onApply={(result) => {
            onAnnotate?.(result);
            setAnnotating(false);
            setOpen(false);
          }}
          onClose={() => setAnnotating(false)}
        />
      ) : open ? (
        <ImageViewer
          name={name}
          src={src}
          onCrop={onCrop ? () => setCropping(true) : undefined}
          onDraw={onAnnotate ? () => setAnnotating(true) : undefined}
          onClose={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

export function ImageViewer({
  src,
  name,
  onCrop,
  onDraw,
  onClose,
}: {
  readonly src: string;
  readonly name: string;
  readonly onCrop?: () => void;
  readonly onDraw?: () => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [copyNotice, setCopyNotice] = useState<"idle" | "copied" | "failed">("idle");

  const applyZoom = (next: number) => {
    setZoom(Math.min(4, Math.max(0.25, Math.round(next * 100) / 100)));
  };

  const copyImage = async () => {
    setMenu(null);
    const result = await window.piApp?.copyImageToClipboard?.(src);
    setCopyNotice(result?.ok ? "copied" : "failed");
    if (result?.ok) window.setTimeout(() => setCopyNotice("idle"), 1500);
  };

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>(".image-viewer__close")?.focus();
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      trapDialogFocus(event, dialogRef.current);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (menu) {
        setMenu(null);
        return;
      }
      onClose();
    }
  };

  return createPortal(
    <div
      aria-label={`Image: ${imageDisplayName(name)}`}
      aria-modal="true"
      className="image-viewer"
      data-testid="image-viewer"
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onMouseDown={(event) => {
        const target = event.target as HTMLElement;
        if (
          target.closest("button") ||
          target.closest(".image-viewer__image") ||
          target.closest(".image-viewer__menu")
        )
          return;
        onClose();
      }}
    >
      <div className="image-viewer__bar">
        <span className="image-viewer__name" title={name}>
          {imageDisplayName(name)}
        </span>
        <div className="image-viewer__actions">
          {onDraw ? (
            <button
              className="image-viewer__action"
              data-testid="image-draw-open"
              type="button"
              onClick={onDraw}
            >
              <PencilIcon />
              Draw
            </button>
          ) : null}
          {onCrop ? (
            <button
              className="image-viewer__action"
              data-testid="image-crop-open"
              type="button"
              onClick={onCrop}
            >
              <CropIcon />
              Crop
            </button>
          ) : null}
          <span aria-hidden="true" className="image-viewer__divider" />
          <div className="image-viewer__zoom" role="group" aria-label="Zoom">
            <button
              aria-label="Zoom out"
              className="image-viewer__action image-viewer__zoom-button"
              data-testid="image-zoom-out"
              disabled={zoom <= 0.25}
              type="button"
              onClick={() => applyZoom(zoom - 0.25)}
            >
              −
            </button>
            <button
              aria-label="Reset zoom"
              className="image-viewer__action image-viewer__zoom-value"
              data-testid="image-zoom-reset"
              type="button"
              onClick={() => applyZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              aria-label="Zoom in"
              className="image-viewer__action image-viewer__zoom-button"
              data-testid="image-zoom-in"
              disabled={zoom >= 4}
              type="button"
              onClick={() => applyZoom(zoom + 0.25)}
            >
              +
            </button>
          </div>
          <span aria-hidden="true" className="image-viewer__divider" />
          <button
            aria-label="Close image"
            className="image-viewer__close"
            title="Close"
            type="button"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>
      <div
        className="image-viewer__stage"
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        onWheel={(event) => {
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          applyZoom(zoom + (event.deltaY < 0 ? 0.25 : -0.25));
        }}
      >
        <img
          alt={name}
          className="image-viewer__image"
          src={src}
          style={{
            zoom,
            maxWidth: zoom > 1 ? "none" : "100%",
            maxHeight: zoom > 1 ? "none" : "100%",
          }}
        />
      </div>
      {menu ? (
        <div
          className="image-viewer__menu"
          role="menu"
          data-testid="image-viewer-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              copyImage().catch(() => setCopyNotice("failed"));
            }}
          >
            {t("imageViewer.copyImage")}
          </button>
          {copyNotice === "failed" ? (
            <span className="image-viewer__menu-note">Clipboard unavailable</span>
          ) : null}
        </div>
      ) : null}
      {copyNotice === "copied" ? (
        <span className="image-viewer__toast" data-testid="image-copy-toast" role="status">
          {t("imageViewer.copied")}
        </span>
      ) : null}
    </div>,
    document.body,
  );
}
