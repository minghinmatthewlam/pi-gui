/// <reference lib="dom" />

/**
 * WebP compression for an oversized background image.
 *
 * Electron's `nativeImage` cannot encode WebP, so the pixels are decoded and
 * re-encoded in the renderer (Chromium's `OffscreenCanvas`) and only the final
 * bytes go back to the main process to be written next to the other app data.
 *
 * The ladder is deliberately two-phase: shrink to the display budget first,
 * then trade quality for size, and only start dropping pixels once quality has
 * reached its floor — a small sharp image reads far better than a large mushy
 * one squeezed to the same number of bytes.
 */

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** Headroom over the screen: a wallpaper never needs more pixels than this. */
export const BACKGROUND_IMAGE_TARGET_SCALE = 1.5;
export const BACKGROUND_IMAGE_QUALITY_START = 90;
/** Below this the artifacts are obvious, so the ladder shrinks pixels instead. */
export const BACKGROUND_IMAGE_QUALITY_FLOOR = 75;
export const BACKGROUND_IMAGE_QUALITY_STEP = 5;
export const BACKGROUND_IMAGE_DIMENSION_STEP = 0.85;
/** Floor for the long edge while shrinking; blurrier than this is not worth it. */
export const BACKGROUND_IMAGE_MIN_LONG_EDGE = 640;
/** Hard stop so a pathological image cannot spin the encoder forever. */
export const BACKGROUND_IMAGE_MAX_ATTEMPTS = 12;

export interface CompressionAttempt {
  readonly width: number;
  readonly height: number;
  /** WebP quality in percent. */
  readonly quality: number;
}

export interface CompressionOutcome extends CompressionAttempt {
  readonly blob: Blob;
  readonly bytes: number;
}

/** The largest size worth caching: the screen the image will be shown on, ×1.5. */
export function backgroundImageTargetBox(
  screen: ImageSize,
  scale = BACKGROUND_IMAGE_TARGET_SCALE,
): ImageSize {
  return {
    width: Math.max(1, Math.round(screen.width * scale)),
    height: Math.max(1, Math.round(screen.height * scale)),
  };
}

/** Fits the image into the target box, preserving aspect ratio; never upscales. */
export function backgroundImageTargetSize(
  image: ImageSize,
  screen: ImageSize,
  scale = BACKGROUND_IMAGE_TARGET_SCALE,
): ImageSize {
  if (image.width <= 0 || image.height <= 0) {
    return { width: Math.max(1, image.width), height: Math.max(1, image.height) };
  }
  const box = backgroundImageTargetBox(screen, scale);
  const factor = Math.min(1, box.width / image.width, box.height / image.height);
  return {
    width: Math.max(1, Math.round(image.width * factor)),
    height: Math.max(1, Math.round(image.height * factor)),
  };
}

export function firstCompressionAttempt(image: ImageSize, screen: ImageSize): CompressionAttempt {
  const target = backgroundImageTargetSize(image, screen);
  return { width: target.width, height: target.height, quality: BACKGROUND_IMAGE_QUALITY_START };
}

/**
 * The next rung: lower quality until the floor, then shrink the dimensions at the
 * floor. `null` means there is nothing left to try — the caller keeps the last
 * result rather than failing the pick.
 */
export function nextCompressionAttempt(
  current: CompressionAttempt,
  attemptIndex: number,
): CompressionAttempt | null {
  if (attemptIndex + 1 >= BACKGROUND_IMAGE_MAX_ATTEMPTS) {
    return null;
  }
  if (current.quality > BACKGROUND_IMAGE_QUALITY_FLOOR) {
    return {
      ...current,
      quality: Math.max(
        BACKGROUND_IMAGE_QUALITY_FLOOR,
        current.quality - BACKGROUND_IMAGE_QUALITY_STEP,
      ),
    };
  }
  const width = Math.max(1, Math.round(current.width * BACKGROUND_IMAGE_DIMENSION_STEP));
  const height = Math.max(1, Math.round(current.height * BACKGROUND_IMAGE_DIMENSION_STEP));
  if (Math.max(width, height) < BACKGROUND_IMAGE_MIN_LONG_EDGE) {
    return null;
  }
  return { width, height, quality: BACKGROUND_IMAGE_QUALITY_FLOOR };
}

/** Physical pixels of the display the window is on. */
export function currentScreenSize(): ImageSize {
  const ratio = window.devicePixelRatio || 1;
  return {
    width: Math.round(window.screen.width * ratio),
    height: Math.round(window.screen.height * ratio),
  };
}

/** Human-readable size for the dialog copy; both locales read "12.3 MB". */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 KB";
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** `data:image/png;base64,…` → Blob, without a round trip through the network. */
export function base64ToBlob(data: string, mimeType: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeType });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  // Chunked so a multi-megabyte image cannot blow the argument limit.
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    binary += String.fromCharCode(...buffer.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decodes `source`, then walks the ladder until the WebP fits `maxBytes`.
 *
 * The smallest attempt wins when even the floor dimensions are over budget:
 * caching a slightly-too-large WebP still beats failing the pick.
 */
export async function compressBackgroundImage(
  source: Blob,
  screen: ImageSize,
  maxBytes: number,
): Promise<CompressionOutcome> {
  const bitmap = await createImageBitmap(source).catch(() => undefined);
  if (!bitmap) {
    throw new Error("That image could not be read.");
  }

  try {
    let attempt = firstCompressionAttempt(
      { width: bitmap.width, height: bitmap.height },
      screen,
    );
    let best: Blob | null = null;

    for (let index = 0; ; index += 1) {
      const blob = await encodeAttempt(bitmap, attempt);
      best = blob;
      if (blob.size <= maxBytes) {
        return { ...attempt, blob, bytes: blob.size };
      }
      const next = nextCompressionAttempt(attempt, index);
      if (!next) {
        break;
      }
      attempt = next;
    }

    if (!best) {
      throw new Error("That image could not be compressed.");
    }
    return { ...attempt, blob: best, bytes: best.size };
  } finally {
    bitmap.close();
  }
}

async function encodeAttempt(bitmap: ImageBitmap, attempt: CompressionAttempt): Promise<Blob> {
  const canvas = new OffscreenCanvas(attempt.width, attempt.height);
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("That image could not be prepared for compression.");
  }
  // Resizing the canvas resets its state, so both are set on every attempt.
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.clearRect(0, 0, attempt.width, attempt.height);
  context.drawImage(bitmap, 0, 0, attempt.width, attempt.height);

  const blob = await canvas.convertToBlob({
    type: "image/webp",
    quality: attempt.quality / 100,
  });
  if (blob.type !== "image/webp") {
    throw new Error("WebP compression is unavailable.");
  }
  return blob;
}
