import { useEffect, useRef, useState } from "react";
import type { WorkspaceImagePreview } from "../../../contracts/ipc";
import { workspaceMediaUrl } from "../../../contracts/workspace-media";
import { ImageViewer } from "./image-attachment-thumb";
import { parseWorkspaceMediaPath, type WorkspaceMediaReference } from "./markdown-media";

const CACHE_TTL_MS = 3_000;
const CACHE_LIMIT = 16;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
interface CachedImage {
  at: number;
  bytes: number;
  promise: Promise<WorkspaceImagePreview>;
}
const imageCache = new Map<string, CachedImage>();

function evictImageCache(now: number): void {
  let total = 0;
  for (const [key, entry] of imageCache) {
    if (now - entry.at >= CACHE_TTL_MS) imageCache.delete(key);
    else total += entry.bytes;
  }
  while (imageCache.size > 0 && (imageCache.size > CACHE_LIMIT || total > CACHE_MAX_BYTES)) {
    const oldest = imageCache.keys().next().value;
    if (oldest === undefined) break;
    const removed = imageCache.get(oldest);
    imageCache.delete(oldest);
    total -= removed?.bytes ?? 0;
  }
}

export function loadWorkspaceImage(
  workspaceId: string,
  filePath: string,
): Promise<WorkspaceImagePreview> {
  const api = window.piApp;
  if (!api?.readWorkspaceImage) {
    return Promise.reject(new Error("Workspace images are unavailable."));
  }
  const key = `${workspaceId}\u0000${filePath}`;
  const now = Date.now();
  const cached = imageCache.get(key);
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.promise;
  if (cached) imageCache.delete(key);
  const entry: CachedImage = { at: now, bytes: 0, promise: Promise.resolve(null as never) };
  const promise = api.readWorkspaceImage(workspaceId, filePath).then(
    (preview) => {
      if (imageCache.get(key) === entry) {
        entry.at = Date.now();
        entry.bytes = preview.sizeBytes;
        evictImageCache(entry.at);
      }
      return preview;
    },
    (error: unknown) => {
      if (imageCache.get(key) === entry) imageCache.delete(key);
      throw error;
    },
  );
  entry.promise = promise;
  imageCache.set(key, entry);
  evictImageCache(now);
  return promise;
}

type ImageState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly preview: WorkspaceImagePreview }
  | { readonly status: "error"; readonly message: string };

/** Workspace video/audio player served over the main process's Range-enabled media protocol. */
export function MarkdownMediaPlayer({
  kind,
  path,
  label,
  workspaceId,
}: {
  readonly kind: "video" | "audio";
  readonly path: string;
  readonly label?: string;
  readonly workspaceId?: string;
}) {
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const name = label?.trim() || path.split("/").at(-1) || path;
  if (!workspaceId) {
    return (
      <span className="message__image-unavailable" data-testid="markdown-media-error" role="status">
        No workspace is selected.
      </span>
    );
  }
  const src = workspaceMediaUrl(workspaceId, path);
  const mediaKey = `${kind}\u0000${workspaceId}\u0000${path}`;
  const activeError = error?.key === mediaKey ? error.message : null;
  if (activeError) {
    return (
      <span
        className="message__image-unavailable"
        data-testid="markdown-media-error"
        role="status"
        title={activeError}
      >
        {name} — media unavailable: {path}
      </span>
    );
  }
  return (
    <figure
      className={`message__playable message__playable--${kind}`}
      data-testid="markdown-playable"
    >
      {kind === "video" ? (
        <video
          aria-label={name}
          controls
          data-media-path={path}
          data-testid="markdown-video"
          preload="metadata"
          src={src}
          onError={() =>
            setError({ key: mediaKey, message: "The browser could not load this video." })
          }
        />
      ) : (
        <audio
          aria-label={name}
          controls
          data-media-path={path}
          data-testid="markdown-audio"
          preload="metadata"
          src={src}
          onError={() =>
            setError({ key: mediaKey, message: "The browser could not load this audio." })
          }
        />
      )}
      {label?.trim() ? <figcaption>{label.trim()}</figcaption> : null}
    </figure>
  );
}

function MarkdownInlineImage({
  src,
  alt = "",
  title,
  workspaceId,
  workspacePath,
  imagePath,
}: {
  readonly src: string;
  readonly alt?: string;
  readonly title?: string;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly imagePath: string | null;
}) {
  const [state, setState] = useState<ImageState>({ status: "loading" });
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!imagePath || !workspaceId) {
      setState({
        status: "error",
        message: imagePath ? "No workspace is selected." : "Only workspace files load in chat.",
      });
      return undefined;
    }
    let cancelled = false;
    setState({ status: "loading" });
    void loadWorkspaceImage(workspaceId, imagePath).then(
      (preview) => {
        if (!cancelled) setState({ status: "ready", preview });
      },
      (error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [imagePath, workspaceId]);

  if (!imagePath) {
    return (
      <span
        className="message__image-blocked"
        data-testid="markdown-image-blocked"
        role="status"
        title={src}
      >
        {alt.trim()
          ? `${alt.trim()} — only workspace images are shown`
          : "Only workspace images are shown"}
      </span>
    );
  }
  if (state.status === "loading") {
    return (
      <span className="message__image-loading" data-testid="markdown-image-loading" role="status">
        Loading image{alt.trim() ? `: ${alt.trim()}` : "…"}
      </span>
    );
  }
  if (state.status === "error") {
    return (
      <span
        className="message__image-unavailable"
        data-testid="markdown-image-unavailable"
        role="status"
        title={state.message}
      >
        {alt.trim() ? `${alt.trim()} — image unavailable` : "Image unavailable"}: {imagePath}
      </span>
    );
  }

  const name = title?.trim() || alt.trim() || imagePath.split("/").at(-1) || "Image";
  return (
    <figure className="message__image" data-testid="markdown-image-figure">
      <button
        aria-label={`View image: ${name}`}
        className="message__image-button"
        data-image-path={imagePath}
        data-testid="markdown-image"
        ref={triggerRef}
        title={title || `Open ${name}`}
        type="button"
        onClick={() => setOpen(true)}
      >
        <img alt={alt} src={state.preview.dataUrl} />
      </button>
      {title || alt ? <figcaption>{title || alt}</figcaption> : null}
      {open ? (
        <ImageViewer
          name={name}
          src={state.preview.dataUrl}
          onClose={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
        />
      ) : null}
    </figure>
  );
}

/**
 * Inline media from a markdown reply: workspace images use the contained image IPC and open
 * in the full-size viewer; workspace video/audio stream through pi-gui-media://.
 */
export function MarkdownImage({
  src,
  alt = "",
  title,
  workspaceId,
  workspacePath,
}: {
  readonly src: string;
  readonly alt?: string;
  readonly title?: string;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
}) {
  const media: WorkspaceMediaReference | null = parseWorkspaceMediaPath(src, workspacePath ?? null);
  if (media && media.kind !== "image") {
    return (
      <MarkdownMediaPlayer
        kind={media.kind}
        label={title || alt}
        path={media.path}
        workspaceId={workspaceId}
      />
    );
  }
  return (
    <MarkdownInlineImage
      alt={alt}
      imagePath={media?.kind === "image" ? media.path : null}
      src={src}
      title={title}
      workspaceId={workspaceId}
      workspacePath={workspacePath}
    />
  );
}
