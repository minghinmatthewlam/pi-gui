import { useEffect, useState, type CSSProperties } from "react";
import {
  backgroundImageLayerClassName,
  backgroundImageStyle,
  resolveBackgroundImageSourceState,
  type BackgroundImageSettings,
  type CachedBackgroundImageSource,
} from "./background-image";
import type { PiDesktopApi } from "./ipc";

/**
 * Resolve the image the shell should paint.
 *
 * Remote links resolve synchronously from settings; a local image has to be
 * read out of the profile copy because the renderer is sandboxed, so the first
 * paint after a change is "loading". The read is keyed on the stored name, so
 * picking a new file always re-reads while an unrelated state push reuses the
 * cached bytes.
 */
export function useBackgroundImageSource(
  api: PiDesktopApi | undefined,
  settings: BackgroundImageSettings,
) {
  const storedName = settings.sourceKind === "file" ? settings.file?.storedName : undefined;
  const [cached, setCached] = useState<CachedBackgroundImageSource>();

  useEffect(() => {
    if (!api || !storedName) {
      return undefined;
    }
    let cancelled = false;
    void api
      .readBackgroundImageSource()
      .then((payload) => {
        if (!cancelled) {
          setCached({ storedName, payload });
        }
      })
      .catch((error: unknown) => {
        console.error("[renderer] readBackgroundImageSource failed", error);
        if (!cancelled) {
          setCached({ storedName, payload: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, storedName]);

  return resolveBackgroundImageSourceState(settings, cached);
}

interface BackgroundImageLayerProps {
  readonly settings: BackgroundImageSettings;
  readonly source: string | undefined;
}

/**
 * The fixed layer the whole window reads through. It sits behind every shell
 * surface (negative z-index inside `#root`) so the sidebar, main column, and the
 * secondary surfaces stay on top while their translucent fills let the image
 * through (see `.has-background-image` in base.css). With `frontLayer` on it
 * flips above every surface instead, menus included.
 */
export function BackgroundImageLayer({ settings, source }: BackgroundImageLayerProps) {
  const style = backgroundImageStyle(settings, source);
  if (!style) {
    return null;
  }
  return (
    <div
      aria-hidden="true"
      className={backgroundImageLayerClassName(settings)}
      data-testid="background-image-layer"
      style={style as CSSProperties}
    />
  );
}
