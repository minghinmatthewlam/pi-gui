import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { trapDialogFocus } from "../../ui/dialog-focus";
import {
  backgroundImageTargetBox,
  currentScreenSize,
  formatByteSize,
} from "./background-image-compression";
import { useTranslation } from "../../i18n";
import type { OversizedBackgroundImage } from "../../../contracts/ipc";

interface BackgroundImageCompressionDialogProps {
  readonly image: OversizedBackgroundImage;
  /** True while the image is being re-encoded; both buttons stay disabled. */
  readonly busy: boolean;
  readonly error?: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Asks whether to cache a compressed copy of a background image that is over the
 * size limit, instead of failing the pick. The copy is WebP, sized to 1.5× the
 * screen and only lowered in quality when that is still too big.
 */
export function BackgroundImageCompressionDialog({
  image,
  busy,
  error,
  onConfirm,
  onCancel,
}: BackgroundImageCompressionDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    confirmButtonRef.current?.focus();
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      trapDialogFocus(event, dialogRef.current);
      return;
    }
    if (event.key === "Escape" && !busy) {
      event.preventDefault();
      onCancel();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !busy) {
      event.preventDefault();
      onConfirm();
    }
  };

  const box = backgroundImageTargetBox(currentScreenSize());

  return (
    <div className="extension-dialog-backdrop">
      <div
        aria-describedby={bodyId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="extension-dialog"
        data-testid="background-image-compression-dialog"
        onKeyDown={handleKeyDown}
        ref={dialogRef}
        role="dialog"
      >
        <div className="extension-dialog__title" id={titleId}>
          {t("appearance.compressTitle")}
        </div>
        <p className="extension-dialog__body" id={bodyId}>
          {t("appearance.compressBody", {
            name: image.name,
            size: formatByteSize(image.sizeBytes),
            limit: formatByteSize(image.limitBytes),
            width: box.width,
            height: box.height,
          })}
        </p>
        {error ? <p className="extension-dialog__body settings-warning">{error}</p> : null}
        <div className="extension-dialog__actions">
          <button
            className="button button--secondary"
            data-testid="background-image-compression-cancel"
            disabled={busy}
            type="button"
            onClick={onCancel}
          >
            {t("common.cancel")}
          </button>
          <button
            className="button button--primary"
            data-testid="background-image-compression-confirm"
            disabled={busy}
            ref={confirmButtonRef}
            type="button"
            onClick={onConfirm}
          >
            {busy ? t("appearance.compressBusy") : t("appearance.compressConfirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
