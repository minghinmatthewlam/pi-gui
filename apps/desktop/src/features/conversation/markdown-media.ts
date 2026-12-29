import { isWorkspaceAudioPath, isWorkspaceVideoPath } from "../../../contracts/workspace-media";
import { parseWorkspacePath } from "./workspace-file-line";

export type PreviewKind = "html" | "svg";
export type WorkspaceMediaKind = "image" | "video" | "audio";
export interface WorkspaceMediaReference {
  readonly kind: WorkspaceMediaKind;
  readonly path: string;
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);

export function isWorkspaceImagePath(filePath: string): boolean {
  const name = filePath.replace(/\\/g, "/").split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** Resolves a markdown image/media src to a safe workspace-relative image, video or audio path. */
export function parseWorkspaceMediaPath(
  src: string,
  workspacePath: string | null,
): WorkspaceMediaReference | null {
  // Path syntax is shared with workspace links; callers only get contained relative media paths.
  let value = src.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
  try {
    value = decodeURI(value);
  } catch {
    // Keep the original text; the path checks below decide if it is usable.
  }
  if (!value || value.includes("://") || /^(?:data|file|mailto):/i.test(value)) return null;
  const target = parseWorkspacePath(value, workspacePath, "explicit");
  if (!target || target.line !== undefined) return null;
  if (isWorkspaceImagePath(target.path)) return { kind: "image", path: target.path };
  if (isWorkspaceVideoPath(target.path)) return { kind: "video", path: target.path };
  if (isWorkspaceAudioPath(target.path)) return { kind: "audio", path: target.path };
  return null;
}

export function parseWorkspaceImagePath(src: string, workspacePath: string | null): string | null {
  const media = parseWorkspaceMediaPath(src, workspacePath);
  return media?.kind === "image" ? media.path : null;
}

const PREVIEW_CSP = [
  "default-src 'none'",
  "img-src data: blob:",
  "style-src 'unsafe-inline'",
  "font-src data:",
  "script-src 'unsafe-inline'",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const PREVIEW_BRIDGE = `<script>
(() => {
  const post = (href) => {
    try { parent.postMessage({ type: "pi-gui-preview-link", href: String(href || "") }, "*"); } catch {}
  };
  const intercept = (event) => {
    const target = event.target;
    const anchor = target && target.closest ? target.closest("a[href]") : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") || "";
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    event.stopPropagation();
    post(href);
  };
  document.addEventListener("click", intercept, true);
  document.addEventListener("auxclick", intercept, true);
  document.addEventListener("submit", (event) => event.preventDefault(), true);
})();
</script>`;

function previewInjection(): string {
  return `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">${PREVIEW_BRIDGE}`;
}

function stripSvgPrelude(source: string): string {
  return source
    .replace(/^\uFEFF/, "")
    .trimStart()
    .replace(/^(?:<\?xml[^>]*\?>\s*)?(?:<!doctype\s+svg[^>]*>\s*)?/i, "");
}

/**
 * Builds the sandbox document for an inline preview. It is loaded with iframe sandbox="allow-scripts"
 * (no same-origin), so scripts run in an opaque origin without app APIs, files or network access.
 */
export function buildPreviewDocument(kind: PreviewKind, source: string): string {
  const injection = previewInjection();
  if (kind === "svg") {
    return `<!doctype html><html><head>${injection}</head><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:transparent">${stripSvgPrelude(source)}</body></html>`;
  }
  if (/<head\b[^>]*>/i.test(source)) {
    return source.replace(/<head\b[^>]*>/i, (head) => `${head}${injection}`);
  }
  if (/<html\b[^>]*>/i.test(source)) {
    return source.replace(/<html\b[^>]*>/i, (html) => `${html}<head>${injection}</head>`);
  }
  return `<!doctype html><html><head>${injection}</head><body>${source}</body></html>`;
}
